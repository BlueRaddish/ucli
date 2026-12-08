'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes,randomUUID}=require('node:crypto');
const {createData,createEngine,HOUR,DAY,configure,heartbeat,owner}=require('../extension/devices-worker');
const {setTimeout:wait}=require('node:timers/promises');
const cfg={id:'project-'+randomBytes(12).toString('hex'),project:'Synthetic'};
const secret=()=>randomBytes(32).toString('hex');
function setup(){
  let now=Date.now(),snapshot=createData(cfg),fault=false;
  const launch=()=>createEngine(cfg,structuredClone(snapshot),async value=>{
    if(fault)throw new Error('Storage failed');
    snapshot=structuredClone(value);
  },()=>now);
  return {engine:launch(),launch,now:()=>now,advance:ms=>now+=ms,fault:on=>fault=on};
}
async function paired(engine,key){
  const {pin}=await engine.admin({action:'invite'});
  const pending=await engine.phone(key,{action:'pair',name:'QA device',pin});
  assert.equal(pending.pending,true);
  const view=await engine.admin({action:'status'});
  assert.equal(pending.check,view.waiting.check);
  await engine.admin({action:'approve',id:view.waiting.id});
  return view.waiting.id;
}

test('pairing needs a single-use code, exact approval and current live grant',async()=>{
  const s=setup(),{engine:e}=s,first=secret(),second=secret();
  const sync={action:'sync'};
  const invite=await e.admin({action:'invite'});
  const request={action:'pair',name:'Synthetic',pin:invite.pin};
  s.advance(121000);
  await assert.rejects(e.phone(first,request));
  request.pin=(await e.admin({action:'invite'})).pin;
  for(let i=0;i<5;i++)await assert.rejects(e.phone(first,{...request,pin:'0000000000'}));
  await assert.rejects(e.phone(first,request));
  request.pin=(await e.admin({action:'invite'})).pin;
  await e.phone(first,request);
  const wait=await e.phone(first,sync);
  assert.equal(wait.pending,true);assert.equal(wait.entries,undefined);
  await assert.rejects(e.phone(second,request));
  await assert.rejects(e.admin({action:'approve',id:randomUUID()}));
  const id=(await e.admin({action:'status'})).waiting.id;
  s.advance(121000);
  await assert.rejects(e.admin({action:'approve',id}));
  const live=await paired(e,first);
  await assert.rejects(e.phone(first,{action:'stop'}));
  await assert.rejects(e.phone(first,{action:'publish',body:'Not allowed'}));
  await e.admin({action:'revoke',id:live});
  await assert.rejects(e.phone(first,sync));
  await assert.rejects(s.launch().phone(first,sync));
});
test('one immutable reply targets the original update and survives lost receipts and restart',async()=>{
  const s=setup(),e=s.engine,a=secret(),b=secret();
  await paired(e,a);await paired(e,b);
  const share=title=>e.admin({action:'publish',title,body:'Review'});
  const first=await share('First'),later=await share('Newer');
  const msg={action:'reply',id:randomUUID(),target:first.id,text:'Ready'};
  s.fault(true);
  await assert.rejects(e.phone(a,msg));
  assert.equal((await e.admin({action:'status'})).requests.length,0);
  s.fault(false);
  const [r1,r2]=await Promise.all([e.phone(a,msg),e.phone(a,msg)]);
  assert.deepEqual(r1,r2);
  await assert.rejects(e.phone(a,{...msg,target:later.id}));
  await assert.rejects(e.phone(b,msg));
  assert.equal((await e.phone(b,{action:'sync'})).requests.length,0);
  await e.phone(a,{action:'read',target:first.id});
  assert.equal((await e.phone(b,{action:'sync'})).entries.find(row=>row.id===first.id).read,true);
  const claim={action:'claim',id:msg.id};
  const results=await Promise.allSettled([e.admin(claim),e.admin(claim)]);
  assert.deepEqual(results.map(x=>x.status),['fulfilled','rejected']);
  const recovered=s.launch();
  await assert.rejects(recovered.admin(claim));
  await assert.rejects(recovered.admin({action:'finish',id:msg.id,claim:randomUUID()}));
  await recovered.admin({action:'finish',id:msg.id,claim:results[0].value.claim});
  const view=await recovered.admin({action:'status'});
  assert.deepEqual(view.requests.map(x=>[x.target,x.state]),[[first.id,'applied']]);
  await assert.rejects(recovered.phone(a,{action:'sync'}));
});
test('only locally reviewed reminders run, missed intervals coalesce and pause survives restart',async()=>{
  const s=setup(),e=s.engine,key=secret();
  await paired(e,key);
  const req={action:'reminder',id:randomUUID(),due:s.now()+2000,text:'Check docs'};
  await e.phone(key,req);
  assert.equal((await e.admin({action:'status'})).jobs.length,0);
  await e.admin({action:'accept',id:req.id});
  await assert.rejects(e.admin({action:'accept',id:req.id}));
  const job=await e.admin({action:'create',kind:'digest',text:'Daily summary',due:s.now()+10000,every:DAY});
  await e.admin({action:'pause',id:job.id});
  s.advance(2*DAY+HOUR);
  const next=s.launch();
  assert.equal(await next.tick(),1);
  assert.equal(await next.tick(),0);
  await next.admin({action:'resume',id:job.id});
  s.fault(true);await assert.rejects(next.tick());
  s.fault(false);assert.equal(await next.tick(),1);
  const after=s.launch();
  assert.equal(await after.tick(),0);
  const data=await after.admin({action:'status'});
  assert.equal(data.entries[0].occurrence.skipped,2);
  assert.equal(data.entries[0].occurrence.jobId,job.id);
  assert.match(data.entries[0].body,/1 unread/);
  assert.equal(data.entries.length,2);
  await paired(after,key);
  await after.admin({action:'quiet',value:'mute'});
  assert.equal((await after.phone(key,{action:'sync'})).quiet,true);
});
test('real loopback process rejects foreign origins and keeps approvals off the device endpoint',{timeout:30000},async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-device-'));
  const children=[];
  t.after(async()=>{
    for(const child of children){
      if(child.exitCode===null&&child.signalCode===null){
        const exit=once(child,'exit');child.kill();await exit;
      }
    }
    await fs.rm(folder,{recursive:true,force:true});
  });
  const profile=await configure(folder,cfg.id,cfg.project);
  const start=async()=>{
    const lease=randomUUID();
    const child=spawn(process.execPath,[path.join(__dirname,'../extension/devices-worker.js'),folder,cfg.id,lease],
      {windowsHide:true,stdio:'ignore',cwd:folder});
    children.push(child);
    for(let i=0;i<100;i++){
      const info=await heartbeat(folder,cfg.id);
      if(info?.online&&info.lease===lease)return {lease,child};
      await wait(40);
    }
    throw new Error('Fixture failed to start.');
  };
  const url='http://127.0.0.1:'+profile.port,token=secret();
  const post=(msg,origin=url)=>fetch(url+'/device',{method:'POST',headers:{origin,'Content-Type':'application/json',
    Authorization:'Bearer '+token},body:JSON.stringify(msg)});
  const {lease,child}=await start(),admin=command=>owner(folder,cfg.id,lease,command);
  assert.equal((await post({action:'sync'},'http://other.invalid')).status,403);
  assert.equal((await post({action:'sync'})).status,401);
  const invite=await admin({action:'invite'});
  const html=await (await fetch(url+'/')).text();
  assert.match(html,/Connect a device/);assert(!html.includes(invite.pin));
  assert.equal((await post({action:'pair',pin:invite.pin,name:'QA'})).status,200);
  const {waiting}=await admin({action:'status'});
  assert(waiting);
  await admin({action:'approve',id:waiting.id});
  assert.equal((await post({action:'stop'})).status,400);
  const entry=await admin({action:'publish',title:'Offline task',body:'Check result'});
  const msg={action:'reply',text:'Review this',target:entry.id,id:randomUUID()};
  assert.equal((await post(msg)).status,200);
  assert.equal((await post(msg)).status,200);
  const exit=once(child,'exit');
  await admin({action:'stop'});await exit;
  const newer=await start();
  assert.equal((await post({action:'sync'})).status,401);
  await assert.rejects(admin({action:'stop'}));
  const status=await owner(folder,cfg.id,newer.lease,{action:'status'});
  assert.equal(status.requests.length,1);
  assert.equal(status.requests[0].text,msg.text);
  const end=once(newer.child,'exit');
  await owner(folder,cfg.id,newer.lease,{action:'stop'});await end;
});

test('schedule changes require editor consent, bind one revision and recover a lost receipt',async()=>{
  const s=setup(),e=s.engine,key=secret(),other=secret();
  await paired(e,key);await paired(e,other);
  const sync=()=>e.phone(key,{action:'sync'});
  const job=await e.admin({action:'create',kind:'reminder',text:'Inbox review',due:s.now()+HOUR,every:HOUR});
  const request={action:'change',target:job.id,revision:0,operation:'pause',id:randomUUID(),due:job.due};
  await assert.rejects(e.phone(key,{...request,text:'another title'}));
  await assert.rejects(e.phone(key,{...request,operation:'remove'}));
  await assert.rejects(e.phone(key,{...request,due:job.due+1}));
  assert.equal((await e.phone(key,request)).state,'pending');
  assert.equal((await sync()).jobs[0].paused,false);
  await assert.rejects(e.phone(other,request));
  await assert.rejects(e.phone(key,{...request,operation:'resume'}));
  const accept=id=>e.admin({action:'accept',id});
  s.fault(true);
  await assert.rejects(accept(request.id));
  assert.equal((await sync()).jobs[0].paused,false);
  s.fault(false);
  await accept(request.id);
  assert.equal((await e.phone(key,request)).state,'paused');
  assert.equal((await sync()).jobs[0].paused,true);
  await assert.rejects(accept(request.id));
  const resume={...request,id:randomUUID(),revision:1,operation:'resume'};
  await e.phone(key,resume);
  await e.admin({action:'resume',id:job.id});
  await e.admin({action:'pause',id:job.id});
  await assert.rejects(accept(resume.id),/changed/);
  await e.admin({action:'dismiss',id:resume.id});
  const fresh={...resume,id:randomUUID(),revision:3};
  await e.phone(key,fresh);
  await accept(fresh.id);
  assert.equal((await sync()).jobs[0].paused,false);
  assert.equal((await e.phone(key,fresh)).state,'resumed');
  const late={...request,id:randomUUID(),revision:4};
  await e.phone(key,late);
  s.advance(HOUR);await e.tick();
  await assert.rejects(accept(late.id),/changed/);
  assert.equal((await sync()).entries.length,1);
});

test('paired recipients share a single alert claim, honor quiet mode and sync desktop read state',async()=>{
  const s=setup(),e=s.engine,a=secret(),b=secret();
  await paired(e,a);await paired(e,b);
  const send=()=>e.admin({action:'publish',title:'Result',body:'Available'});
  const {id}=await send();
  const claim={action:'claimAlerts',ids:[id]};
  await e.admin({action:'quiet',value:'mute'});
  assert.deepEqual(await e.phone(a,claim),{quiet:true,ids:[]});
  await e.admin({action:'quiet',value:null});
  const results=await Promise.all([e.phone(a,claim),e.phone(b,claim)]);
  assert.deepEqual(results.flatMap(result=>result.ids),[id]);
  assert.deepEqual((await e.phone(a,claim)).ids,[]);
  const second=await send();
  await e.admin({action:'markRead',id:second.id});
  assert.deepEqual((await e.phone(b,{...claim,ids:[second.id]})).ids,[]);
  assert.equal((await e.phone(a,{action:'sync'})).entries[0].read,true);
  const restarted=s.launch();
  await paired(restarted,b);
  assert.deepEqual((await restarted.phone(b,claim)).ids,[]);
});
