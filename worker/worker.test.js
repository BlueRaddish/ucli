'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {run,status}=require('./run');
const {init,load}=require('./plan');
const s=require('./store');
const cli=path.join(__dirname,'cli.js');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(systemroot|windir|tmp|temp|path)$/i.test(k)));
const options={env,windowsHide:true,shell:false};
const model='fixture:local',digest='a'.repeat(64);
const ollama={mode:'ollama',model,digest,maxTokens:16,maxTotalTokens:16};
function exec(args,code=0){
  const result=spawnSync(process.execPath,[cli,...args],{...options,timeout:8000,encoding:'utf8'});
  assert.equal(result.status,code,result.stderr||result.stdout);
  return code===1?result.stderr:JSON.parse(result.stdout);
}
async function until(fn,timeout=6000){
  const end=Date.now()+timeout;
  while(Date.now()<end){
    if(fn())return;
    await delay(20);
  }
  assert.fail('Timed out waiting for fixture process.');
}
function fixture(t){
  const temp=fs.realpathSync(os.tmpdir());
  const root=fs.mkdtempSync(path.join(temp,'ucli-worker-test-'));
  const file=path.join(root,'text.txt'),dir=path.join(root,'work');
  fs.writeFileSync(file,'Synthetic private input\nline two ☕\n');
  const children=new Set();
  function child(args){
    const p=spawn(process.execPath,args,options);
    children.add(p);
    let out='',err='';
    p.stdout.on('data',data=>{out+=data;});
    p.stderr.on('data',data=>{err+=data;});
    p.closed=new Promise((resolve,reject)=>{
      p.once('error',reject);
      p.once('close',(code,signal)=>{children.delete(p);resolve({code,signal,out,err});});
    });
    return p;
  }
  t.after(async()=>{
    for(const p of children)p.kill('SIGKILL');
    await Promise.all([...children].map(p=>p.closed));
    assert.equal(path.dirname(root),temp);
    assert(path.basename(root).startsWith('ucli-worker-test-'));
    fs.rmSync(root,{force:true,recursive:true,maxRetries:4});
  });
  const read=file=>JSON.parse(fs.readFileSync(path.join(dir,file),'utf8'));
  return {root,file,dir,child,read};
}

test('CLI requires host review, uses immutable input, produces a receipt and never repeats a completed claim',t=>{
  const {dir,file,read}=fixture(t);
  exec(['init',dir,'--input',file,'--mode','local']);
  assert.equal(exec(['status',dir]).state,'ready');
  const {text,approval}=exec(['review',dir]);
  assert.equal(text,fs.readFileSync(file,'utf8'));
  fs.writeFileSync(file,'other input');
  assert.match(exec(['run',dir,'--approve','bad'],1),/Approval/);
  assert(!fs.existsSync(path.join(dir,'run-0001')));
  const invoke=['run',dir,'--approve',approval];
  const done=exec(invoke);
  assert.equal(done.state,'finished');
  const receipt=read(done.receipt);
  const output=fs.readFileSync(path.join(dir,done.result),'utf8');
  assert.match(output,/Lines: 2/);
  assert.equal(s.digest(text),receipt.inputSha256);
  assert.equal(s.digest(output),receipt.resultSha256);
  assert.equal(exec(invoke).state,'finished');
  assert.equal(read('events.json').filter(e=>e.state==='claimed').length,1);
  assert.equal(JSON.stringify([done,receipt,read('events.json')]).includes('Synthetic private'),false);
  fs.writeFileSync(path.join(dir,done.result),'changed');
  assert.equal(exec(['status',dir]).health,'receipt mismatch');
  assert.match(exec(invoke,1),/differs/);
});

test('rejects broad instructions, unknown fields, over-budget schedules, linked files and input drift',t=>{
  const {dir,file,root,read}=fixture(t);
  assert.match(exec(['init',dir,'--input',file,'--mode','local','--command','never'],1),/Unexpected/);
  const recurring={input:file,...ollama,startAt:new Date().toISOString(),everySeconds:60,count:2};
  assert.throws(()=>init(dir,recurring),/limits/);
  assert.throws(()=>init(dir,{...recurring,maxTotalTokens:32,everySeconds:1}),/interval/);
  assert.throws(()=>init(dir,{...recurring,maxTotalTokens:32,model:'unsafe:cloud'}),/local model/);
  const linked=path.join(root,'linked.txt');
  fs.linkSync(file,linked);
  assert.throws(()=>init(dir,{mode:'local',input:linked}),/without links/);
  fs.unlinkSync(linked);
  const {approval}=init(dir,{input:file,mode:'local'});
  const job=read('job.json');
  s.write(path.join(dir,'job.json'),{...job,endpoint:'untrusted'});
  assert.throws(()=>load(dir),/Invalid worker plan/);
  s.write(path.join(dir,'job.json'),job);
  fs.writeFileSync(path.join(dir,'input.txt'),'changed');
  assert.match(exec(['run',dir,'--approve',approval],1),/snapshot/);
  assert(!fs.existsSync(path.join(dir,'run-0001')));
});

test('a foreground scheduler claims two actual occurrences while a second local process cannot take its lease',async t=>{
  const {dir,file,read,child}=fixture(t);
  const at=new Date(Date.now()+1800).toISOString();
  exec(['init',dir,'--input',file,'--mode','local','--start',at,'--count','2','--every','2']);
  const {approval}=exec(['review',dir]);
  const command=['run',dir,'--approve',approval,'--watch'];
  const owner=child([cli,...command]);
  await until(()=>read('status.json').state==='waiting');
  assert.equal(exec(['status',dir]).health,'recent');
  assert.match(exec(command,1),/holds this workspace/);
  const done=await owner.closed;
  assert.equal(done.code,0,done.err);
  assert.equal(JSON.parse(done.out).occurrence,2);
  assert.equal(read('run-0001/receipt.json').state,'finished');
  assert.equal(read('run-0002/receipt.json').state,'finished');
  assert.equal(read('events.json').filter(e=>e.state==='claimed').length,2);
  assert.equal(exec(command).state,'finished');
  assert.equal(read('events.json').filter(e=>e.state==='claimed').length,2);
});

test('expired runs get terminal missed receipts, never catch-up tasks',t=>{
  const {dir,file,read}=fixture(t);
  const {approval}=init(dir,{input:file,mode:'local',startAt:'2020-01-01T00:00:00Z',count:3,everySeconds:60});
  for(let i=0;i<2;i++){
    const result=exec(['run',dir,'--approve',approval],3);
    assert.equal(result.missed,3);
    assert.equal(result.state,'missed');
    assert.equal(result.result,null);
  }
  assert.equal(read('events.json').filter(e=>e.state==='missed').length,3);
});

test('a missing claim directory cannot make a completed run eligible again',async t=>{
  const {dir,file}=fixture(t);
  const {approval}=init(dir,{input:file,mode:'local'});
  await run(dir,{approval});
  const original=path.join(dir,'run-0001');
  fs.renameSync(original,path.join(dir,'displaced'));
  await assert.rejects(run(dir,{approval}),/claim is missing/);
  assert(!fs.existsSync(original));
});

function fake(stream){
  return {catalog:async()=>({version:'1.2.3',items:[{name:model,digest}]}),inspect:async()=>({}),stream};
}
test('a synthetic model receives exactly the approved snapshot and output cap',async t=>{
  const {dir,file,read}=fixture(t);
  const {approval,text}=init(dir,{input:file,...ollama});
  let calls=0;
  const provider=fake(async(route,messages,signal,onContent)=>{
    calls++;
    assert.deepEqual(messages,[{role:'user',content:text}]);
    assert.equal(route.limit,16);
    assert(!signal.aborted);
    onContent('synthetic ');onContent('answer');
    return {input:5,output:4,reason:'stop'};
  });
  const result=await run(dir,{approval,provider});
  assert.equal(result.state,'finished');
  assert.equal(read(result.receipt).usage.output,4);
  assert.equal(fs.readFileSync(path.join(dir,result.result),'utf8'),'synthetic answer');
  await run(dir,{approval,provider});
  assert.equal(calls,1);
});

for(const scenario of ['missing weights','stream error','over budget'])test('model guard · '+scenario,async t=>{
  const {dir,file,read}=fixture(t);
  const {approval}=init(dir,{input:file,...ollama});
  let calls=0;
  const provider=fake(async(route,messages,signal,onContent)=>{
    calls++;
    onContent('partial');
    if(scenario==='stream error')throw new Error('untrusted raw diagnostics');
    return {input:1,output:17,reason:'stop'};
  });
  const missing=scenario==='missing weights';
  if(missing)provider.catalog=async()=>({items:[{name:model,digest:'b'.repeat(64)}]});
  for(let i=0;i<2;i++){
    const result=await run(dir,{approval,provider});
    assert.equal(result.state,missing?'failed':'unknown');
    assert.equal(JSON.stringify(read(result.receipt)).includes('raw diagnostics'),false);
    if(!missing)assert.equal(fs.readFileSync(path.join(dir,result.result),'utf8'),'partial');
  }
  assert.equal(calls,missing?0:1);
});

test('a killed process leaves a partial result, reports worker loss and restarts without redispatch',async t=>{
  const {dir,file,child,read}=fixture(t);
  const {approval}=init(dir,{input:file,...ollama});
  const runtime=path.join(__dirname,'run.js');
  const program=String.raw`
    const {run}=require(process.argv[1]);
    const provider={
      catalog:async()=>({version:'1.0.0',items:[{name:'fixture:local',digest:'a'.repeat(64)}]}),
      inspect:async()=>({}),stream:async(route,messages,signal,write)=>{
        write('saved partial');
        await new Promise(resolve=>setTimeout(resolve,60000));
      }};
    run(process.argv[2],{approval:process.argv[3],provider}).catch(()=>process.exitCode=1);
  `;
  const worker=child(['-e',program,runtime,dir,approval]);
  await until(()=>fs.existsSync(path.join(dir,'run-0001','result.txt')));
  const before=read('status.json').heartbeatAt;
  await until(()=>read('status.json').heartbeatAt!==before,8000);
  worker.kill('SIGKILL');
  await worker.closed;
  const lost=exec(['status',dir]);
  assert.equal(lost.health,'worker lost');
  assert(lost.outcomeUnconfirmed);
  // The restarted process receives a synthetic provider that would fail on
  // any call, even a catalog lookup. No real model may run in this suite.
  const restart=String.raw`
    const {run}=require(process.argv[1]);
    const provider={catalog(){process.exitCode=7;throw new Error('unexpected retry');}};
    run(process.argv[2],{approval:process.argv[3],provider}).then(value=>console.log(JSON.stringify(value)));
  `;
  const replay=await child(['-e',restart,runtime,dir,approval]).closed;
  assert.equal(replay.code,0,replay.err);
  const recovered=JSON.parse(replay.out);
  assert.equal(recovered.state,'unknown');
  assert.equal(read(recovered.receipt).state,'unknown');
  assert.equal(fs.readFileSync(path.join(dir,recovered.result),'utf8'),'saved partial');
  assert.equal(read('events.json').filter(e=>e.state==='dispatching').length,1);
  assert(status(dir).outcomeUnconfirmed);
});
