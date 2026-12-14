'use strict';
// Real Devices menu, Voice state machine and WAV framing. The last check
// uses Windows named pipe IPC. No HTTP, microphone, speaker or accounts.
const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const {createHash,randomUUID}=require('node:crypto');
const {fakeHost,destination}=require('./voice-fixture');
const {encodePCM}=require('../extension/voice-core');

const windows={skip:process.platform!=='win32'};
const p={id:'project-'+'a'.repeat(24),name:'Local',path:'C:/fixture'};
const digest=wave=>createHash('sha256').update(wave).digest('hex');
const pcm=()=>encodePCM(Buffer.alloc(32000));
const text=line=>'TEXT '+Buffer.from(line).toString('base64');
const menu='Receive one WAV…',review='Review in Voice…',transcribe='Transcribe locally';
function fixture(t,localPipe=false){
  const manager=localPipe?require('../extension/devices-take').createTakes():undefined;
  if(manager)t.after(manager.stop);
  const h=fakeHost({project:p});t.after(h.end);
  const a={id:randomUUID(),name:'Phone',at:Date.now()},b={...a,id:randomUUID()};
  const state={wav:1,devices:[a,b],entries:[],jobs:[],requests:[]};
  const steps=[],calls=[],prompts=[],notices=[],hooks={};
  const lease=randomUUID(),wave=pcm();
  const worker={
    heartbeat:async()=>({online:true,lease,until:Date.now()+86400000}),
    async owner(_folder,project,token,m){
      assert.equal(project,p.id);assert.equal(token,lease);calls.push(m);
      if(manager){
        if(m.action==='offerTake')return manager.offer(m.deviceId);
        if(m.action==='collectTake')return manager.collect(m);
        if(m.action==='status')state.take=manager.view();
      }
      switch(m.action){
        case 'status':return structuredClone(state);
        case 'offerTake':
          assert.equal(m.deviceId,b.id);
          state.take={id:randomUUID(),deviceId:b.id,state:'open',until:Date.now()+120000};
          return structuredClone(state.take);
        case 'cancelTake':
          assert.equal(m.id,state.take.id);delete state.take;return {ok:true};
        case 'collectTake':{
          const {id,deviceId,digest,bytes}=state.take;
          assert.deepEqual(m,{action:'collectTake',id,deviceId,digest});
          delete state.take;
          await hooks.collect?.();
          return {pipeId:'synthetic',nonce:'fixture',bytes};
        }
        default:throw new Error('Unexpected worker action '+m.action);
      }
    },
    async receiveTake(receipt,take){
      assert.equal(receipt.pipeId,'synthetic');assert.equal(receipt.bytes,wave.length);
      assert.equal(take.digest,digest(wave));calls.push({action:'receive'});
      await hooks.receive?.();return wave;
    }
  };
  if(manager)worker.receiveTake=require('../extension/devices-worker').receiveTake;
  const choose=async input=>{
    assert(steps.length,'Unexpected UI '+input.title);
    const step=steps.shift();
    return typeof step==='function'?step(input):step;
  };
  h.editor.window.showQuickPick=async(items,options)=>{
    const result=await choose({...options,items});
    if(!result||items.includes(result))return result;
    const picked=items.find(i=>i.label===result);
    assert(picked,options.title+' missing '+result);
    return picked;
  };
  h.editor.window.showInformationMessage=h.editor.window.showWarningMessage=async(title,options,...buttons)=>{
    if(!options?.modal){notices.push(title);return;}
    const input={title,...options,buttons};prompts.push(input);
    const result=await choose(input);
    assert(!result||buttons.includes(result),'Unknown answer '+result);return result;
  };
  const key=require.resolve('../extension/devices'),load=Module._load;
  let createDevices;
  try{
    delete require.cache[key];
    Module._load=function(name,parent,...args){
      if(name==='vscode')return h.editor;
      if(name==='./devices-worker'&&parent.filename===key)return worker;
      return load.call(this,name,parent,...args);
    };
    ({createDevices}=require(key));
  }finally{Module._load=load;delete require.cache[key];}
  const devices=createDevices({subscriptions:[],workspaceState:{get(){}},globalState:{get:(_,d)=>d},
    storageUri:{scheme:'file',fsPath:'C:/fictional'}},{project:()=>p,importTake:request=>h.voice.importTake(request)});
  const open=async(...choices)=>{
    steps.push(menu,...choices);
    await devices.home();assert.equal(steps.length,0);
  };
  function ready(){
    state.take={id:randomUUID(),deviceId:b.id,state:'ready',bytes:wave.length,digest:digest(wave),until:Date.now()+120000};
  }
  const count=action=>calls.filter(c=>c.action===action).length;
  return {h,state,ready,open,count,hooks,prompts,notices,wave,a,b,manager};
}

test('one approved grant receives one explicit invitation and can discard without collection',windows,async t=>{
  const {h,state,open,count,prompts,b,notices}=fixture(t);
  const second=o=>o.items.find(i=>i.description===b.id);
  await open(second,undefined);assert.equal(count('offerTake'),0);
  await open(second,'Allow for 2 minutes');
  assert(prompts.at(-1).detail.includes(p.path)&&prompts.at(-1).detail.includes(b.id));
  assert.equal(state.take.deviceId,b.id);assert.match(notices.at(-1),/Waiting for Phone/);
  await open(o=>{
    assert(!o.items.some(i=>i.label===review));state.take.state='receiving';return 'Refresh status';
  },o=>{assert.match(o.title,/Receiving/);return 'Discard transfer';},'Discard');
  assert(!state.take);assert.equal(count('collectTake'),0);
  assert.equal(h.children.length,0);
});

test('local collection is reviewed once, appends to Transcript and replaces retry audio only on success',windows,async t=>{
  const {h,state,ready,open,count,prompts,wave,b}=fixture(t);
  ready();
  await open(review,undefined);
  assert.equal(count('collectTake'),0);
  const prompt=prompts.at(-1);
  assert.equal(prompt.title,'Transcribe this WAV on this computer?');
  assert(prompt.detail.includes(p.path)&&prompt.detail.includes(b.id));
  assert.match(prompt.detail,/32044 bytes · 1.00 seconds/);
  await open(review,transcribe);
  const first=h.children.at(-1);assert.equal(first.kind,'transcribe');
  assert.deepEqual(first.stdin.read(),wave);first.line(text('Earlier words'));first.close();
  await destination(h,'assistant');
  ready();
  await open(review,transcribe);
  const second=h.children.at(-1);
  assert.match(prompts.at(-1).detail,/Append recognized words[\s\S]*Replace the current Retry audio/);
  assert.equal(h.last().destination,'review');
  second.line(text('open notes'));second.close();
  assert.equal(h.last().value,'Earlier words open notes');
  await h.send('retry');
  const retry=h.children.at(-1);assert.deepEqual(retry.stdin.read(),wave);
  retry.line(text('new words'));retry.close();
  assert.equal(h.last().value,'Earlier words new words');
  assert.equal(count('collectTake'),2);assert.equal(count('receive'),2);assert(!state.take);
  assert(h.children.every(c=>c.kind==='transcribe'));assert.equal(h.calls.length+h.drafts.length,0);
  await h.send('clear');assert(!h.last().hasAudio);
});

test('a stale offer, replaced digest, expired approval or altered transcript cannot be consumed',windows,async t=>{
  const {h,state,ready,open,count,a}=fixture(t);
  for(const mutate of [
    ()=>{state.take.id=randomUUID();},()=>{state.take.deviceId=a.id;},
    ()=>{state.take.digest='f'.repeat(64);},()=>{state.take.until=0;},
    ()=>h.send('edit',{text:'Typed while reviewing'}),()=>h.voice.stop()
  ]){
    ready();
    await assert.rejects(open(review,async()=>{await mutate();return transcribe;}),/changed|expired/);
  }
  ready();await assert.rejects(open(review,()=>{h.switchProject();return transcribe;}),/original trusted/);
  assert.equal(count('collectTake'),0);assert.equal(h.children.length,0);
});

test('post-claim cancellation and changes while receiving never start recognition',windows,async t=>{
  const {h,ready,open,count,hooks}=fixture(t);
  ready();hooks.collect=()=>h.voice.stop();
  await assert.rejects(open(review,transcribe),/changed or stopped/);
  assert.equal(count('collectTake'),1);assert.equal(count('receive'),0);
  delete hooks.collect;ready();hooks.receive=()=>h.switchProject();
  await assert.rejects(open(review,transcribe),/original trusted/);
  assert.equal(count('collectTake'),2);assert.equal(count('receive'),1);
  assert.equal(h.children.length,0);assert.equal(h.drafts.length+h.calls.length,0);
});

test('a busy recognizer, malformed PCM and a changed byte stream leave earlier audio available',windows,async t=>{
  const {h,ready,open,count,wave}=fixture(t);
  ready();await open(review,transcribe);
  ready();await assert.rejects(open(review),/Finish the current Voice action/);
  assert.equal(count('collectTake'),1);
  h.children[0].line(text('Existing transcript'));h.children[0].close();
  const wrong=Buffer.from(wave);wrong.writeUInt16LE(2,22);
  const request={projectId:p.id,projectPath:p.path,deviceId:'device',deviceName:'One tab',bytes:wave.length,
    digest:digest(wave),until:Date.now()+60000,claim:async()=>wrong};
  h.editor.window.showInformationMessage=async()=>transcribe;
  await assert.rejects(h.voice.importTake(request),/does not match/);
  await assert.rejects(h.voice.importTake({...request,digest:digest(wrong)}),/does not match/);
  assert.equal(h.children.length,1);await h.send('retry');assert.deepEqual(h.children[1].stdin.read(),wave);
  h.children[1].line(text('Retried'));h.children[1].close();assert.equal(h.last().value,'Retried');
});

test('Windows named pipe carries a reviewed WAV into a newly opened Voice transcript once',windows,async t=>{
  const {Readable}=require('node:stream');
  const {h,open,b,wave,manager,count}=fixture(t,true);
  h.end(); // No existing Voice tab when the transfer starts.
  await open(o=>o.items.find(i=>i.description===b.id),'Allow for 2 minutes');
  const offer=manager.view(b.id);
  const req=Readable.from([wave.subarray(0,31),wave.subarray(31)]);
  req.headers={'content-length':String(wave.length)};req.complete=true;
  const send=manager.reserve(b.id,offer.id,req);
  await send();assert.equal(manager.view().state,'ready');
  assert.equal(h.children.length,0);
  await open(review,()=>{h.hooks.project();return transcribe;}); // Same-project metadata refresh.
  assert.equal(h.children.length,1);
  const recognizer=h.children[0];
  assert.equal(recognizer.kind,'transcribe');assert.deepEqual(recognizer.stdin.read(),wave);
  recognizer.line(text('Offline review'));recognizer.close();
  assert.equal(h.last().value,'Offline review');assert.equal(h.last().destination,'review');
  assert.equal(manager.view(),undefined);
  assert.equal(count('collectTake'),1);
  assert.equal(h.calls.length+h.drafts.length,0);
});
