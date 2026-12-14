'use strict';
// Separate Node entrypoint. The mobile HTTP surface has no owner operations,
// source tree, shell runner, credential access, or ability to read arbitrary files.
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {randomUUID,randomInt,createHash}=require('node:crypto');
const {quietAt}=require('./assistant-store');
const {html,script,style}=require('./devices-page');
const {createTakes,receiveTake}=require('./devices-take');

const HOUR=3600000,DAY=24*HOUR;
const isId=id=>typeof id==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const projectId=id=>typeof id==='string'&&/^project-[0-9a-f]{24}$/.test(id);
const validSecret=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const digest=value=>createHash('sha256').update(value).digest('hex');
const voiceFingerprint=row=>digest(JSON.stringify([row.id,row.at,row.title,row.body,row.source,row.occurrence,
  row.delivery,row.linkRead,row.sourceKey]));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const readable=(text,max)=>typeof text==='string'&&!!text.trim()&&text.length<=max&&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text);
function requireValue(test,message='Invalid request.'){
  if(!test)throw new Error(message);
}
async function read(file,limit=4*1024*1024){
  let stat;
  try{stat=await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return;throw e;}
  requireValue(stat.isFile()&&stat.size<=limit,'Unexpected device storage file.');
  return JSON.parse(await fs.readFile(file,'utf8'));
}
async function write(file,value){
  const tmp=file+'.'+randomUUID()+'.tmp',bytes=JSON.stringify(value);
  requireValue(Buffer.byteLength(bytes)<=4*1024*1024,'Device storage full.');
  try{
    await fs.writeFile(tmp,bytes,{flag:'wx',mode:0o600,flush:true});
    for(let i=0;;i++){
      try{await fs.rename(tmp,file);break;}
      catch(error){if(!['EBUSY','EPERM','EACCES'].includes(error.code)||i>=5)throw error;await delay(20);}
    }
  }finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
}
async function configure(root,id,project) {
  requireValue(path.isAbsolute(root)&&projectId(id)&&readable(project,512));
  await fs.mkdir(root,{recursive:true,mode:0o700});
  const dir=await fs.lstat(root);
  requireValue(dir.isDirectory()&&!dir.isSymbolicLink(),'Choose local private editor storage.');
  const file=path.join(root,'profile.json');
  try{
    await fs.writeFile(file,JSON.stringify({id,project,port:randomInt(24000,47000)}),{flag:'wx',mode:0o600});
  }catch(error){if(error.code!=='EEXIST')throw error;}
  return profile(root,id);
}
async function profile(root,id){
  const cfg=await read(path.join(root,'profile.json'),8192);
  requireValue(cfg&&projectId(id)&&cfg.id===id&&readable(cfg.project,512)&&
    Number.isInteger(cfg.port)&&cfg.port>=24000&&cfg.port<47000,'Device profile unavailable.');
  return cfg;
}
async function heartbeat(root,id){
  const info=await read(path.join(root,'worker.json'),8192);
  if(!info)return;
  requireValue(info.id===id&&isId(info.lease)&&Number.isSafeInteger(info.at)&&Number.isSafeInteger(info.until)&&
    Number.isInteger(info.pid)&&Number.isInteger(info.port),'Invalid service identity.');
  const age=Date.now()-info.at;
  return {...info,online:info.running&&age>=-2000&&age<=10000&&info.until>Date.now()};
}

// Only the editor's private workspace directory carries management requests.
// Every request is fenced to one process lease and one project.
async function owner(root,id,lease,command){
  const current=await heartbeat(root,id);
  requireValue(current?.online&&lease===current.lease&&isId(lease),'Worker unavailable or changed. Reopen Devices.');
  const token=randomUUID(),file=path.join(root,token+'.request'),reply=path.join(root,token+'.reply');
  await write(file,{token,id,lease,command,deadline:Date.now()+7500});
  try{
    for(let i=0;i<100;i++){
      await delay(100);
      const result=await read(reply);
      if(!result)continue;
      requireValue(result.lease===lease&&result.token===token,'Service response changed.');
      if(result.error)throw new Error(result.error);
      return result.value;
    }
    throw new Error('No receipt. Inspect Devices before retrying. The operation may already have completed.');
  }finally{
    for(const f of [file,reply])await fs.rm(f,{force:true}).catch(()=>{});
  }
}

function createData(cfg){
  return {version:1,id:cfg.id,entries:[],jobs:[],requests:[],quiet:null};
}
function append(state,title,body,at,source,occurrence){
  requireValue(readable(title,180)&&readable(body,4096),'Shorten the title or update.');
  const row={id:randomUUID(),at,title,body,source,read:false,occurrence};
  state.entries.unshift(row);
  state.entries.length=Math.min(100,state.entries.length);
  return row;
}
function addJob(state,{kind,text,due,every},now){
  requireValue(['reminder','digest'].includes(kind)&&[0,HOUR,DAY].includes(every)&&
    Number.isSafeInteger(due)&&due>now&&due<=now+30*DAY&&readable(text,480),'Choose a label and a future date within 30 days.');
  requireValue(state.jobs.length<32,'Remove a schedule first.');
  const job={id:randomUUID(),text,kind,due,every,paused:false};
  state.jobs.push(job);
  return job;
}
// One transaction stores both the occurrence and its successor. If offline
// across multiple periods, coalesce the backlog into one visible catch-up.
function advance(state,now){
  let count=0;
  for(const job of state.jobs){
    if(job.paused||job.due===null||job.due>now)continue;
    const skipped=job.every?Math.floor((now-job.due)/job.every):0;
    const due=job.due+skipped*job.every;
    const reminders=state.entries.filter(x=>x.source!=='digest'&&!x.read);
    const body=job.kind==='digest'?
      [job.text,'',reminders.length+' unread updates',...reminders.slice(0,8).map(x=>'• '+x.title)].join('\n'):job.text;
    const event=append(state,job.kind==='digest'?'Scheduled summary':'Reminder',body,now,job.kind,{jobId:job.id,due,skipped});
    job.revision=(job.revision||0)+1;
    job.last={id:event.id,at:now,due,skipped};
    job.due=job.every?due+job.every:null;
    count++;
  }
  return count;
}

function createEngine(cfg,initial,save,clock=Date.now){
  let data=initial,code,waiting,chain=Promise.resolve(),closed=false;
  const devices=new Map();
  const takes=createTakes(clock);
  const visibleTake=deviceId=>{
    const take=takes.view(deviceId);
    return take?{take}:{};
  };
  requireValue(data?.version===1&&data.id===cfg.id&&Array.isArray(data.entries)&&Array.isArray(data.jobs)&&
    Array.isArray(data.requests)&&data.entries.length<=100&&data.jobs.length<=32&&data.requests.length<=200,
    'Unsupported device storage.');
  function serialize(task){
    const op=chain.then(async()=>{
      requireValue(!closed,'Service stopped.');
      const now=clock();
      takes.expire();
      if(code&&now>=code.until)code=undefined;
      if(waiting&&now>=waiting.until)waiting=undefined;
      return task(now);
    });
    chain=op.catch(()=>{});
    return op;
  }
  async function mutate(fn){
    const next=structuredClone(data);
    const value=fn(next);
    await save(next);
    data=next;
    return value;
  }
  const publicEntry=({id,title,body,at,read,source,occurrence})=>({id,title,body,at,read,source,occurrence});
  const tick=()=>serialize(now=>{
    if(data.jobs.some(j=>!j.paused&&j.due!==null&&j.due<=now))return mutate(next=>advance(next,now));
    return 0;
  });
  function admin(m){
    return serialize(now=>{
      if(m.action==='status')return {
        routing:1,voice:1,wav:1,...visibleTake(),project:cfg.project,entries:data.entries,jobs:data.jobs,requests:data.requests,quiet:data.quiet,
        devices:[...devices.values()].map(d=>({id:d.id,name:d.name,at:d.at,last:d.last})),
        waiting:waiting&&{name:waiting.name,id:waiting.id,check:waiting.check,until:waiting.until}
      };
      if(m.action==='cancelTake')return takes.cancel(m.id);
      if(m.action==='offerTake'||m.action==='collectTake'){
        requireValue(isId(m.deviceId)&&[...devices.values()].some(d=>d.id===m.deviceId),'Device not connected.');
        return m.action==='offerTake'?takes.offer(m.deviceId):takes.collect(m);
      }
      if(m.action==='voiceStatus'||m.action==='claimVoice'){
        const entry=data.entries.find(row=>row.id===m.id);
        requireValue(entry&&isId(m.id)&&voiceFingerprint(entry)===m.fingerprint,'The shared result changed or expired.');
        requireValue(data.quiet!=='mute'&&!quietAt(data.quiet,now),'Device quiet hours or mute block speech.');
        if(m.action==='voiceStatus'){
          requireValue(isId(m.claim)&&entry.voiceReceipt===m.claim&&entry.read,'Voice receipt changed.');
          return {ok:true};
        }
        requireValue(!entry.read&&entry.alertAt===undefined&&!entry.voiceReceipt&&
          (!entry.delivery||entry.delivery==='paired'),'This item was already read, reserved or silenced.');
        return mutate(next=>{
          const row=next.entries.find(row=>row.id===m.id);
          row.alertAt=now;row.read=true;row.voiceReceipt=randomUUID();
          return {claim:row.voiceReceipt};
        });
      }
      if(m.action==='invite'){
        requireValue(devices.size<6,'Revoke a device before pairing another.');
        const pin=String(randomInt(1000000000,10000000000));
        waiting=undefined;
        code={hash:digest(pin),attempts:0,until:now+120000};
        return {pin,until:code.until};
      }
      if(m.action==='approve'||m.action==='decline'){
        requireValue(waiting&&waiting.id===m.id,'Pairing request expired. Request a new code.');
        if(m.action==='approve'){
          const {name,id,hash}=waiting;
          devices.set(hash,{id,name,at:now,last:null});
        }
        waiting=undefined;
        return {ok:true};
      }
      if(m.action==='revoke'){
        const key=[...devices].find(([,d])=>d.id===m.id)?.[0];
        requireValue(key,'Device not connected.');
        takes.revoke(m.id);
        devices.delete(key);
        return {ok:true};
      }
      if(m.action==='stop'){
        closed=true;
        takes.stop();
        devices.clear();code=undefined;waiting=undefined;
        return {stopping:true};
      }
      return mutate(next=>{
        if(m.action==='publish')return append(next,m.title,m.body,now,'editor');
        if(m.action==='route'){
          requireValue(['paired','automatic','inbox','desktop'].includes(m.route)&&typeof m.linkRead==='boolean'&&
            typeof m.read==='boolean'&&typeof m.desktopQuiet==='boolean'&&
            (m.sourceKey===undefined||validSecret(m.sourceKey))&&(!m.linkRead||m.sourceKey)&&(!m.read||m.linkRead));
          const found=m.sourceKey&&next.entries.find(row=>row.sourceKey===m.sourceKey);
          if(found)return {id:found.id,delivery:found.delivery,duplicate:true};
          const entry=append(next,m.title,m.body,now,'editor');
          if(m.sourceKey)entry.sourceKey=m.sourceKey;
          entry.linkRead=m.linkRead;
          entry.read=m.read;
          const recent=[...devices.values()].some(d=>d.last!==null&&d.last<=now&&now-d.last<=45000);
          const muted=next.quiet==='mute'||quietAt(next.quiet,now);
          const desktop=m.route==='desktop'||(m.route==='automatic'&&!recent);
          entry.delivery=m.read||m.route==='inbox'||(desktop&&(muted||m.desktopQuiet))?'inbox':desktop?'desktop':'paired';
          if(entry.delivery!=='paired')entry.alertAt=now;
          return {id:entry.id,delivery:entry.delivery};
        }
        if(m.action==='markLinkedRead'){
          requireValue(Array.isArray(m.updates)&&m.updates.length<=100);
          for(const update of m.updates){
            requireValue(isId(update?.id)&&validSecret(update.sourceKey));
            const row=next.entries.find(e=>e.id===update.id);
            if(!row)continue;
            requireValue(row.linkRead===true&&row.sourceKey===update.sourceKey,'Different activity receipt.');
            row.read=true;
          }
          return {ok:true};
        }
        if(m.action==='markRead'){
          const row=next.entries.find(e=>e.id===m.id);
          requireValue(row,'Update expired.');
          row.read=true;
          return {read:true};
        }
        if(m.action==='withdraw'){
          const i=next.entries.findIndex(e=>e.id===m.id);
          requireValue(i!==-1,'Update expired.');
          next.entries.splice(i,1);
          return {ok:true};
        }
        if(m.action==='quiet'){
          const hour=t=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
          requireValue(m.value===null||m.value==='mute'||(hour(m.value?.start)&&hour(m.value?.end)&&m.value.start!==m.value.end));
          next.quiet=m.value;
          return {ok:true};
        }
        if(m.action==='create')return addJob(next,m,now);
        if(['pause','resume','remove'].includes(m.action)){
          const job=next.jobs.find(j=>j.id===m.id);
          requireValue(job,'Schedule unavailable.');
          if(m.action==='remove')next.jobs.splice(next.jobs.indexOf(job),1);
          else{
            requireValue(job.due!==null,'This one-time schedule has already run.');
            job.paused=m.action==='pause';
            job.revision=(job.revision||0)+1;
          }
          return {ok:true};
        }
        const row=next.requests.find(r=>r.id===m.id);
        requireValue(row,'Request unavailable.');
        if(m.action==='finish'){
          requireValue(row.state==='claimed'&&row.claim===m.claim,'Draft approval changed. Check the current draft.');
          row.state='applied';delete row.claim;
        }else if(m.action==='dismiss'&&row.state==='claimed'){
          row.state='closed';delete row.claim;
        }else{
          requireValue(row.state==='pending','Already reviewed or claimed. Check the draft before retrying.');
          if(m.action==='dismiss')row.state='dismissed';
          else if(m.action==='claim'&&row.kind==='reply'){
            requireValue(next.entries.some(e=>e.id===row.target),'Original update expired. Dismiss this request.');
            row.state='claimed';row.claim=randomUUID();
          }else if(m.action==='accept'&&row.kind==='reminder'){
            const job=addJob(next,{kind:'reminder',text:row.text,due:row.due,every:0},now);
            row.state='scheduled';row.jobId=job.id;
          }else if(m.action==='accept'&&row.kind==='change'){
            const job=next.jobs.find(j=>j.id===row.target);
            requireValue(job&&job.due!==null&&(job.revision||0)===row.revision&&job.due===row.due&&
              job.paused===(row.operation==='resume')&&['pause','resume'].includes(row.operation),
              'Schedule changed. Dismiss this request and sync again.');
            job.paused=row.operation==='pause';
            job.revision=row.revision+1;
            row.state=job.paused?'paused':'resumed';
          }else throw new Error('Unsupported device action.');
        }
        return {state:row.state,claim:row.claim};
      });
    });
  }

  async function upload(secret,id,req){
    const receive=await serialize(now=>{
      requireValue(validSecret(secret)&&isId(id));
      const device=devices.get(digest(secret));
      requireValue(device,'Pairing required.');
      const read=takes.reserve(device.id,id,req);
      device.last=now;
      return read;
    });
    return receive();
  }
  function phone(secret,m){
    return serialize(async now=>{
      requireValue(validSecret(secret)&&m&&typeof m.action==='string');
      const hash=digest(secret);
      if(m.action==='pair'){
        requireValue(readable(m.name,48)&&!/\p{C}/u.test(m.name)&&!devices.has(hash));
        requireValue(code&&typeof m.pin==='string'&&/^\d{10}$/.test(m.pin));
        if(digest(m.pin)!==code.hash){
          if(++code.attempts>=5)code=undefined;
          throw new Error('Invalid invite.');
        }
        code=undefined;
        waiting={id:randomUUID(),hash,name:m.name,until:now+120000,check:hash.slice(0,12)};
        return {pending:true,check:waiting.check};
      }
      if(waiting?.hash===hash&&m.action==='sync')return {pending:true,check:waiting.check};
      const device=devices.get(hash);
      requireValue(device,'Pairing required.');
      device.last=now;
      if(m.action==='forget'){takes.revoke(device.id);devices.delete(hash);return {ok:true};}
      if(m.action==='sync')return {
        project:cfg.project,name:device.name,at:now,quiet:data.quiet==='mute'||quietAt(data.quiet,now),
        ...visibleTake(device.id),
        entries:data.entries.map(publicEntry),
        jobs:data.jobs.map(({id,text,kind,due,every,paused,last,revision=0})=>({id,text,kind,due,every,paused,last,revision})),
        requests:data.requests.filter(r=>r.device===device.id).map(({id,state,kind,target,at,operation})=>({id,state,kind,target,at,operation}))
      };
      if(m.action==='claimAlerts'){
        requireValue(Array.isArray(m.ids)&&m.ids.length<=100&&m.ids.every(isId));
        if(data.quiet==='mute'||quietAt(data.quiet,now))return {quiet:true,ids:[]};
        // Record dispatch, never claim proof that an OS banner was displayed.
        const ids=new Set(m.ids);
        const available=row=>ids.has(row.id)&&!row.read&&row.alertAt===undefined;
        if(!data.entries.some(available))return {ids:[]};
        return mutate(next=>{
          const rows=next.entries.filter(available);
          for(const row of rows)row.alertAt=now;
          return {ids:rows.map(row=>row.id)};
        });
      }
      if(m.action==='read'){
        const found=data.entries.find(e=>e.id===m.target);
        requireValue(found,'Update unavailable.');
        if(!found.read)await mutate(next=>{next.entries.find(e=>e.id===m.target).read=true;});
        return {read:true};
      }
      const change=m.action==='change';
      requireValue(isId(m.id)&&(change?
        (['pause','resume'].includes(m.operation)&&Number.isSafeInteger(m.revision)&&m.revision>=0&&
          m.text===undefined&&Number.isSafeInteger(m.due)&&isId(m.target)):
        (['reply','reminder'].includes(m.action)&&readable(m.text,m.action==='reply'?2048:480))));
      const old=data.requests.find(r=>r.id===m.id);
      if(old){
        requireValue(old.device===device.id&&old.kind===m.action&&old.target===m.target&&old.due===m.due&&
          (change?old.operation===m.operation&&old.revision===m.revision:old.text===m.text),
          'Request differs from the existing receipt.');
        return {id:old.id,state:old.state};
      }
      const target=data.entries.find(e=>e.id===m.target);
      const job=change&&data.jobs.find(j=>j.id===m.target);
      if(change)requireValue(job&&job.due===m.due&&(job.revision||0)===m.revision&&
        job.paused===(m.operation==='resume'),'Schedule changed. Sync again.');
      else if(m.action==='reply')requireValue(target&&m.due===undefined,'Update unavailable.');
      else requireValue(m.target===undefined&&Number.isSafeInteger(m.due)&&m.due>now&&m.due<=now+30*DAY,'Invalid reminder time.');
      // Do not evict any idempotency key while its device may still retry it.
      return mutate(next=>{
        const live=new Set([...devices.values()].map(d=>d.id));
        if(next.requests.length>=200){
          const i=next.requests.findLastIndex(r=>!live.has(r.device)&&!['pending','claimed'].includes(r.state));
          requireValue(i>=0,'Device inbox full.');
          next.requests.splice(i,1);
        }
        const row={id:m.id,device:device.id,name:device.name,kind:m.action,at:now,text:m.text,state:'pending',
          target:m.target,title:target?.title,due:m.due};
        if(change)Object.assign(row,{text:job.text,title:m.operation==='pause'?'Pause schedule':'Resume schedule',
          operation:m.operation,revision:m.revision});
        next.requests.unshift(row);
        return {id:row.id,state:row.state};
      });
    });
  }
  return {admin,phone,upload,tick,closed:()=>closed};
}

function serve(engine,port){
  const authority='127.0.0.1:'+port;
  const assets=new Map([['/',[html,'text/html']],['/mobile.js',[script,'text/javascript']],['/mobile.css',[style,'text/css']]]);
  const server=http.createServer({maxHeaderSize:4096,requestTimeout:6000,headersTimeout:4000},async(req,res)=>{
    const reply=(status,text,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
        'Cross-Origin-Resource-Policy':'same-origin',
        'Content-Security-Policy':"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
      res.end(text);
    };
    if(req.headers.host!==authority||req.socket.remoteAddress!=='127.0.0.1')return reply(403,'{}');
    if(req.method==='GET'&&assets.has(req.url))return reply(200,...assets.get(req.url));
    if(req.method!=='POST'||req.url!=='/device'||req.headers.origin!=='http://'+authority||
       !/^Bearer [a-f0-9]{64}$/.test(req.headers.authorization||'')||
       ['host','origin','content-type','authorization'].some(key=>req.headersDistinct[key]?.length!==1))
      return reply(403,'{}');
    if(req.headers['content-type']==='audio/wav'){
      const id=req.headers['x-ucli-take'];
      if(!isId(id)||req.headers['content-encoding']!==undefined||req.headers['transfer-encoding']!==undefined)
        return reply(403,'{}');
      try{
        const ok=await engine.upload(req.headers.authorization.slice(7),id,req);
        if(!res.destroyed)reply(200,JSON.stringify(ok));
      }catch(error){
        if(!res.destroyed){
          res.setHeader('Connection','close');
          reply(error.message==='Pairing required.'?401:error.statusCode===413?413:400,'{}');
        }
      }
      return;
    }
    if(req.headers['content-type']!=='application/json'||req.headers['x-ucli-take']!==undefined)return reply(403,'{}');
    if(!(Number(req.headers['content-length'])>0&&Number(req.headers['content-length'])<=16384))return reply(413,'{}');
    try{
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const m=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const value=await engine.phone(req.headers.authorization.slice(7),m);
      reply(200,JSON.stringify(value));
    }catch(error){
      if(!res.destroyed)reply(error.message==='Pairing required.'?401:400,'{}');
    }
  });
  server.maxConnections=24;
  server.setTimeout(10000,socket=>socket.destroy());
  return server;
}

async function run(root,id,lease){
  requireValue(path.isAbsolute(root)&&isId(lease));
  const cfg=await profile(root,id);
  const stateFile=path.join(root,'data.json');
  let engine;
  // A fixed, exclusive loopback listener fences concurrent starts for this
  // profile. Never advertise status before the process owns the port.
  const dispatch=method=>(...args)=>{
    requireValue(engine,'Service starting.');
    return engine[method](...args);
  };
  const server=serve({phone:dispatch('phone'),upload:dispatch('upload')},cfg.port);
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen({host:'127.0.0.1',port:cfg.port,exclusive:true},resolve);
  });
  try{
    const data=await read(stateFile);
    engine=createEngine(cfg,data===undefined?createData(cfg):data,next=>write(stateFile,next));
  }catch(error){server.close();server.closeAllConnections();throw error;}
  const started=Date.now(),until=started+DAY,boot=process.hrtime.bigint();
  const report=(running)=>write(path.join(root,'worker.json'),
    {id,lease,pid:process.pid,port:cfg.port,at:Date.now(),until,running});
  const stop=()=>{if(!engine.closed())void engine.admin({action:'stop'}).catch(()=>{});};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  let previous=0;
  try{
    while(!engine.closed()&&Date.now()<until&&process.hrtime.bigint()-boot<BigInt(DAY)*1000000n){
      if(Date.now()-previous>3000||!previous){
        await engine.tick();await report(true);previous=Date.now();
      }
      const files=await fs.readdir(root);
      for(const name of files){
        if(engine.closed())break;
        if(name.endsWith('.reply')&&isId(name.slice(0,-6))){
          const file=path.join(root,name);
          const expired=await fs.lstat(file).then(s=>s.mtimeMs<Date.now()-60000,()=>false);
          if(expired)await fs.rm(file,{force:true}).catch(()=>{});
        }
        if(!name.endsWith('.request')||!isId(name.slice(0,-8)))continue;
        const token=name.slice(0,-8),file=path.join(root,name);
        const message=await read(file,32768);
        if(!message)continue;
        const receipt={token,lease};
        try{
          requireValue(message.token===token&&message.id===id&&message.lease===lease&&message.deadline>=Date.now(),'Request expired.');
          receipt.value=await engine.admin(message.command);
        }catch(error){receipt.error=error.message;}
        await fs.rm(file,{force:true});
        await write(path.join(root,token+'.reply'),receipt);
      }
      if(!engine.closed())await delay(350);
    }
  }finally{
    process.off('SIGINT',stop);process.off('SIGTERM',stop);
    if(!engine.closed())await engine.admin({action:'stop'}).catch(()=>{});
    try{await report(false);}finally{server.close();server.closeAllConnections();}
  }
}

if(require.main===module)run(...process.argv.slice(2)).catch(()=>{process.exitCode=1;});
module.exports={createEngine,createData,voiceFingerprint,configure,heartbeat,owner,receiveTake,run,HOUR,DAY};
