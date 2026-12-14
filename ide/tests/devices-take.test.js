'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable,PassThrough}=require('node:stream');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {encodePCM}=require('../extension/voice-core');
const {canonical}=require('../extension/devices-take');
const {createEngine,createData,configure,heartbeat,owner,receiveTake}=require('../extension/devices-worker');
const cfg={id:'project-'+randomBytes(12).toString('hex'),project:'Synthetic audio'};
const secret=()=>randomBytes(32).toString('hex');
const digest=wav=>createHash('sha256').update(wav).digest('hex');
const sample=encodePCM(Buffer.alloc(32000,0x3a));
const stream=(wav=sample,bytes=wav.length,complete=true)=>Object.assign(
  Readable.from([wav.subarray(0,13),wav.subarray(13,43),wav.subarray(43)]),
  {headers:{'content-length':String(bytes)},complete});
const pipePlatform=['linux','win32'].includes(process.platform);
const pipeTest={skip:!pipePlatform,timeout:15000};
async function fixture(t){
  let now=Date.now();
  const e=createEngine(cfg,createData(cfg),()=>assert.fail('Recording metadata or bytes reached storage'),()=>now);
  const admin=(action,fields={})=>e.admin({...fields,action});
  t.after(async()=>{if(!e.closed())await admin('stop');});
  async function grant(){
    const token=secret();
    const {pin}=await admin('invite');
    await e.phone(token,{action:'pair',pin,name:'Synthetic'});
    const {id}= (await admin('status')).waiting;
    await admin('approve',{id});
    return {token,id};
  }
  const a=await grant(),b=await grant();
  return {e,admin,a,b,advance:ms=>now+=ms,offer:()=>admin('offerTake',{deviceId:a.id}),
    current:async()=>(await admin('status')).take,
    sync:d=>e.phone(d.token,{action:'sync'})};
}

test('only the invited grant can see or use one slot, including during partial upload',async t=>{
  const {e,admin,a,b,offer,current,sync}=await fixture(t);
  assert.equal((await admin('status')).wav,1);
  await assert.rejects(admin('offerTake',{deviceId:randomUUID()}));
  const open=await offer();
  assert.equal(open.state,'open');
  assert.equal(open.deviceId,a.id);
  assert.equal((await sync(b)).take,undefined);
  assert.deepEqual((await sync(a)).take,open);
  await assert.rejects(e.phone(a.token,{action:'collectTake',...open}));
  await assert.rejects(e.upload(b.token,open.id,stream()));
  await assert.rejects(e.upload(secret(),open.id,stream()));
  await assert.rejects(e.upload(a.token,randomUUID(),stream()));
  await assert.rejects(offer());
  await assert.rejects(admin('cancelTake',{id:randomUUID()}));
  assert.deepEqual(await current(),open);
  const partial=Object.assign(new PassThrough(),{headers:{'content-length':String(sample.length)}});
  partial.write(sample.subarray(0,50));
  const pending=assert.rejects(e.upload(a.token,open.id,partial));
  assert.equal((await current()).state,'receiving');
  await assert.rejects(e.upload(a.token,open.id,stream()));
  await assert.rejects(admin('collectTake',open));
  await admin('cancelTake',open);
  const next=await offer();
  await pending;
  assert(partial.destroyed);
  assert.deepEqual(await current(),next);
  await assert.rejects(e.upload(a.token,open.id,stream()));
  assert.deepEqual(await e.upload(a.token,next.id,stream()),{ok:true});
  const ready=await current();
  assert.deepEqual(ready,{...next,state:'ready',bytes:sample.length,digest:digest(sample)});
  assert.deepEqual((await sync(a)).take,ready);
  assert.equal((await sync(b)).take,undefined);
  await assert.rejects(e.upload(a.token,next.id,stream()));
  for(const wrong of [{id:randomUUID()},{deviceId:b.id},{digest:secret()}])
    await assert.rejects(admin('collectTake',{...ready,...wrong}));
  assert.deepEqual(await current(),ready);
  await admin('cancelTake',next);
  await assert.rejects(admin('collectTake',ready));
});

test('strict Recorder header and exact body framing fail closed with no second upload',async t=>{
  const {e,a,offer,current}=await fixture(t);
  assert(canonical(sample));
  for(let i=0;i<44;i++){
    const bytes=Buffer.from(sample);
    bytes[i]^=0x80;
    assert.equal(canonical(bytes),false,'changed header byte '+i);
  }
  const bad=Buffer.from(sample);
  bad.writeUInt16LE(2,22);
  for(const input of [stream(bad),stream(sample,44),stream(sample,45),stream(sample,9600046),
    stream(sample,sample.length+2),stream(sample,sample.length-2),stream(sample,sample.length,false),
    stream(sample.subarray(0,123),sample.length),stream(sample,'32e3')]){
    const take=await offer();
    await assert.rejects(e.upload(a.token,take.id,input));
    assert.equal(await current(),undefined);
    await assert.rejects(e.upload(a.token,take.id,stream()));
  }
});

test('expired, revoked, forgotten, cancelled and stopped recordings cannot be collected',async t=>{
  const {e,a,b,offer,current,admin,advance}=await fixture(t);
  const expired=await offer();
  advance(120000);
  await assert.rejects(e.upload(a.token,expired.id,stream()));
  const take=await offer();
  await e.upload(a.token,take.id,stream());
  const ready=await current();
  advance(120000);
  await assert.rejects(admin('collectTake',ready));
  const next=await offer();
  await e.upload(a.token,next.id,stream());
  await admin('revoke',{id:a.id});
  assert.equal(await current(),undefined);
  await assert.rejects(offer());
  const last=await admin('offerTake',{deviceId:b.id});
  await e.upload(b.token,last.id,stream());
  await e.phone(b.token,{action:'forget'});
  assert.equal(await current(),undefined);
  await admin('stop');
  await assert.rejects(admin('collectTake',last));
});

test('one private pipe carries a maximum-size recording and rejects altered, repeated or expired receipts',pipeTest,async t=>{
  const {e,a,offer,current,admin}=await fixture(t);
  for(const wav of [encodePCM(Buffer.alloc(9600000,11)),encodePCM(Buffer.alloc(2,22))]){
    const take=await offer();
    await e.upload(a.token,take.id,stream(wav));
    const ready=await current();
    const results=await Promise.allSettled([admin('collectTake',ready),admin('collectTake',ready)]);
    assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
    const receipt=results[0].value;
    assert.deepEqual(Object.keys(receipt).sort(),['bytes','nonce','pipeId']);
    assert.equal(await current(),undefined);
    await assert.rejects(offer());
    await assert.rejects(receiveTake({...receipt,pipeId:'../../file'},ready));
    await assert.rejects(receiveTake({...receipt,nonce:secret()},ready));
    for(const wrong of [{deviceId:randomUUID()},{id:randomUUID()},{bytes:22},{digest:secret()},{until:Date.now()-1}])
      await assert.rejects(receiveTake(receipt,{...ready,...wrong}));
    const actual=await receiveTake(receipt,ready);
    assert.deepEqual(actual,wav);
    actual.fill(0);
    await assert.rejects(receiveTake(receipt,ready));
  }
});

test('a wrong nonce consumes the pipe without sharing audio or admitting retries',pipeTest,async t=>{
  const {e,a,admin,offer,current}=await fixture(t);
  await e.upload(a.token,(await offer()).id,stream());
  const ready=await current();
  const receipt=await admin('collectTake',ready);
  const prefix=process.platform==='win32'?'\\\\.\\pipe\\ucli-wav-':'\0ucli-wav-';
  const socket=net.createConnection(prefix+receipt.pipeId);
  const closed=new Promise(resolve=>socket.once('close',resolve));
  let bytes=0;
  socket.on('error',()=>{});
  socket.on('data',chunk=>bytes+=chunk.length);
  socket.write(randomBytes(32));
  await closed;
  assert.equal(bytes,0);
  await assert.rejects(receiveTake(receipt,ready));
  assert.equal((await offer()).state,'open');
});

test('the editor rejects short, oversized, altered and noncanonical bytes even on the expected local pipe',pipeTest,async()=>{
  const changed=Buffer.from(sample);
  changed[changed.length-1]^=1;
  const malformed=Buffer.from(sample);
  malformed.writeUInt32LE(48000,24);
  for(const payload of [sample.subarray(0,-2),Buffer.concat([sample,Buffer.alloc(2)]),changed,malformed]){
    const take={id:randomUUID(),deviceId:randomUUID(),state:'ready',until:Date.now()+30000,bytes:sample.length,
      digest:digest(payload===malformed?malformed:sample)};
    const nonce=secret();
    const pipeId=digest(JSON.stringify(['ucli-wav-v1',nonce,take.id,take.deviceId,take.until,take.bytes,take.digest]));
    const prefix=process.platform==='win32'?'\\\\.\\pipe\\ucli-wav-':'\0ucli-wav-';
    let connected=false;
    const server=net.createServer(socket=>{
      socket.on('error',()=>{});
      socket.once('data',()=>{
        connected=true;
        socket.end(payload);
      });
    });
    server.listen(prefix+pipeId);
    await once(server,'listening');
    try{
      await assert.rejects(receiveTake({nonce,pipeId,bytes:sample.length},take),/failed or expired/);
      assert(connected);
    }finally{await new Promise(resolve=>server.close(resolve));}
  }
});

for(const action of ['stop','revoke','forget','timeout'])test('an unclaimed pipe is disabled by '+action,pipeTest,async t=>{
  const {e,a,admin,offer,current,advance}=await fixture(t);
  await e.upload(a.token,(await offer()).id,stream());
  const ready=await current();
  const receipt=await admin('collectTake',ready);
  if(action==='timeout'){advance(120000);await e.tick();}
  else if(action==='forget')await e.phone(a.token,{action:'forget'});
  else await admin(action,{id:a.id});
  await assert.rejects(receiveTake(receipt,ready));
});

test('separate worker fences HTTP uploads and owner receipts without writing WAV bytes',{...pipeTest,timeout:30000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-take-'));
  const lease=randomUUID(),token=secret();
  const {port}=await configure(root,cfg.id,cfg.project);
  const child=spawn(process.execPath,[path.resolve(__dirname,'../extension/devices-worker.js'),root,cfg.id,lease],
    {windowsHide:true,shell:false,stdio:'ignore',cwd:root});
  const exited=once(child,'exit');
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    await fs.rm(root,{recursive:true,force:true});
  });
  const alive=async()=>{
    const beat=await heartbeat(root,cfg.id);
    return beat?.online&&beat.lease===lease&&beat.pid===child.pid&&beat.port===port;
  };
  for(let i=0;i<100&&!await alive();i++)await wait(40);
  assert(await alive(),'Only the disposable worker may receive requests');
  const admin=(action,fields)=>owner(root,cfg.id,lease,{action,...fields});
  const authority='127.0.0.1:'+port;
  function post(value,options={}){
    const binary=Buffer.isBuffer(value);
    const body=binary?value:Buffer.from(JSON.stringify(value));
    const headers={Host:authority,Origin:'http://'+authority,Authorization:'Bearer '+token,
      'Content-Length':body.length,'Content-Type':binary?'audio/wav':'application/json',...options};
    return new Promise((resolve,reject)=>{
      const req=http.request({host:'127.0.0.1',port,path:'/device',method:'POST',agent:false,headers},res=>{
        let text='';
        res.on('error',reject);
        res.on('data',chunk=>text+=chunk);
        res.on('end',()=>resolve({status:res.statusCode,value:JSON.parse(text)}));
      });
      req.on('error',reject);
      req.end(body);
    });
  }
  const {pin}=await admin('invite');
  assert.equal((await post({action:'pair',pin,name:'Synthetic device'})).status,200);
  const {waiting}=await admin('status');
  await admin('approve',{id:waiting.id});
  const open=await admin('offerTake',{deviceId:waiting.id});
  const invited={'X-UCLI-Take':open.id};
  const sync=async()=>(await post({action:'sync'})).value;
  assert.deepEqual((await sync()).take,open);
  assert.equal((await post({action:'collectTake',...open})).status,400);
  assert.equal((await post({action:'sync',padding:'x'.repeat(16384)})).status,413);
  assert.equal((await post(sample)).status,403);
  for(const blocked of [{Origin:'http://other.invalid'},{Host:'other.invalid'},{'Content-Encoding':'gzip'},
    {'Content-Type':'audio/other'},{Authorization:'Basic denied'},{'X-UCLI-Take':'../file'}])
    assert.equal((await post(sample,{...invited,...blocked})).status,403);
  assert.equal((await post(sample,{...invited,Authorization:'Bearer '+secret()})).status,401);
  assert.equal((await post(sample,{'X-UCLI-Take':randomUUID()})).status,400);
  assert.equal((await sync()).take.state,'open');
  // Race two uploads and discard the winning HTTP receipt. Sync can inspect
  // the accepted bytes, but an upload with the same invitation cannot repeat.
  const replies=await Promise.all([post(sample,invited),post(sample,invited)]);
  assert.deepEqual(replies.map(x=>x.status).sort(),[200,400]);
  assert.deepEqual(replies.find(x=>x.status===200).value,{ok:true});
  const ready=(await sync()).take;
  assert.deepEqual(ready,{...open,state:'ready',bytes:sample.length,digest:digest(sample)});
  assert.equal((await post(sample,invited)).status,400);
  await assert.rejects(owner(root,cfg.id,randomUUID(),{action:'collectTake',...ready}),/changed/);
  const receipt=await admin('collectTake',ready);
  const actual=await receiveTake(receipt,ready);
  assert.deepEqual(actual,sample);
  actual.fill(0);
  await assert.rejects(admin('collectTake',ready));
  assert.equal((await sync()).take,undefined);
  const retry=await admin('offerTake',{deviceId:waiting.id});
  const malformed=Buffer.from(sample);
  malformed.writeUInt32LE(8000,24);
  assert.equal((await post(malformed,{'X-UCLI-Take':retry.id})).status,400);
  assert.equal((await sync()).take,undefined);
  await admin('stop');
  assert.equal((await exited)[0],0);
  assert.deepEqual((await fs.readdir(root)).sort(),['profile.json','worker.json']);
});
