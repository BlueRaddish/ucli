'use strict';
// Everything in this file, including speaker input and the device worker, is
// confined to in-memory fixtures. No listeners, native speech or live pairing.
const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const {fakeHost}=require('./voice-fixture');
const {createData,createEngine,voiceFingerprint}=require('../extension/devices-worker');
const {createRouting,reference}=require('../extension/devices-routing');
const {binding}=require('../extension/assistant-store');

const localWindows={skip:process.platform!=='win32'};
const pump=()=>new Promise(resolve=>setImmediate(resolve));
const item={projectId:'project-1',title:'One briefing',value:'Read exactly this.',policy:'One time only.'};
function setup(t){
  const h=fakeHost();t.after(h.end);
  let count=0;
  const read=overrides=>h.voice.speakResult({...item,claim:check=>{check();count++;},...overrides});
  return {h,read,claims:()=>count};
}

test('explicit result review shows the exact value and consumes nothing on cancellation, lock conflict or mute',localWindows,async t=>{
  const {h,read,claims}=setup(t);
  h.results.review=(title,options)=>{
    assert.equal(title,'Read this result aloud once?');assert.match(options.detail,/Read exactly this/);
  };
  await read();assert.equal(h.children.length,0);
  h.results.review=()=> 'Read once';
  await h.send('mute');await assert.rejects(read(),/Unmute/);await h.send('mute');
  h.state.set('ucli.assistant.v1',{quiet:{start:'00:00',end:'00:00'}});
  await assert.rejects(read(),/Quiet/);h.state.clear();
  await read();const busy=h.children.at(-1);busy.line('BUSY');
  await pump();assert.equal(claims(),0);assert(busy.killed);assert.equal(busy.stdin.read(),null);
  await read();const child=h.children.at(-1);assert.equal(child.stdin.read(),null);
  child.line('READY');child.line('READY');await pump();
  assert.equal(claims(),1);assert.equal(child.stdin.read().toString(),item.value);
  await h.send('mute');assert(child.killed);
});

test('late readiness and late claims cannot override cancellation, project changes or quiet hours',localWindows,async t=>{
  const {h,read,claims}=setup(t);h.results.consent='Read once';
  await read();const ended=h.children.at(-1);h.voice.stop();ended.line('READY');
  assert.equal(claims(),0);
  let unlock;
  await read({claim:()=>new Promise(resolve=>{unlock=resolve;})});
  const waiting=h.children.at(-1);waiting.line('READY');h.voice.stop();unlock();await pump();
  assert.equal(waiting.stdin.read(),null);
  await read({claim:()=>h.state.set('ucli.assistant.v1',{quiet:{start:'00:00',end:'00:00'}})});
  const quiet=h.children.at(-1);quiet.line('READY');await pump();assert(quiet.killed);
  assert.equal(quiet.stdin.read(),null);h.state.clear();
  h.results.review=()=>{h.switchProject();return 'Read once';};
  await assert.rejects(read(),/project changed/);assert.equal(h.children.length,3);
});

function paired(){
  const p={id:'project-1',name:'Demo',path:'C:/test'},cfg={id:p.id,project:p.name},secret='f'.repeat(64);
  let disk=createData(cfg),engine;
  const restart=()=>{engine=createEngine(cfg,structuredClone(disk),async state=>{disk=structuredClone(state);});};
  restart();
  const phone=cmd=>engine.phone(secret,cmd);
  const admin=(action,args)=>engine.admin({action,...args});
  async function pair(){
    const {pin}=await admin('invite');
    await phone({action:'pair',pin,name:'Synthetic tab'});
    await admin('approve',{id:(await admin('status')).waiting.id});
  }
  async function publish(options={}){
    const {id}=await admin('route',{route:'paired',title:'First',body:'Reviewed text',linkRead:false,
      desktopQuiet:false,read:false,...options});
    return (await admin('status')).entries.find(r=>r.id===id);
  }
  return {p,pair,phone,restart,admin,publish};
}
const claimInput=row=>({id:row.id,fingerprint:voiceFingerprint(row)});
test('worker serializes competing phone and voice claims and retains the reservation after restart',async()=>{
  const d=paired();await d.pair();
  const row=await d.publish();
  const [claim,loss]=await Promise.all([
    d.admin('claimVoice',claimInput(row)),d.phone({action:'claimAlerts',ids:[row.id]})
  ]);
  assert.deepEqual(loss.ids,[]);assert(claim.claim);
  const visible=(await d.phone({action:'sync'})).entries[0];
  assert(visible.read);assert(!Object.hasOwn(visible,'voiceReceipt'));
  await assert.rejects(d.phone({action:'claimVoice',...claimInput(row)}));
  d.restart();
  await assert.rejects(d.admin('claimVoice',claimInput(row)),/reserved/);
  const args={...claimInput(row),claim:claim.claim};
  await d.admin('voiceStatus',args);
  await d.admin('quiet',{value:'mute'});
  await assert.rejects(d.admin('voiceStatus',args),/quiet/);
  await d.admin('quiet',{value:null});
  await d.admin('withdraw',{id:row.id});
  await assert.rejects(d.admin('voiceStatus',args),/expired/);
});

test('worker refuses silent, changed, muted and already alerted results',async()=>{
  const d=paired();await d.pair();
  for(const route of ['inbox','desktop']){
    const row=await d.publish({route});
    await assert.rejects(d.admin('claimVoice',claimInput(row)),/reserved/);
  }
  const row=await d.publish();
  await assert.rejects(d.admin('claimVoice',claimInput({...row,body:'Other text'})),/changed/);
  await d.admin('quiet',{value:'mute'});
  await assert.rejects(d.admin('claimVoice',claimInput(row)),/quiet/);
  await d.admin('quiet',{value:null});
  assert.deepEqual((await d.phone({action:'claimAlerts',ids:[row.id]})).ids,[row.id]);
  await assert.rejects(d.admin('claimVoice',claimInput(row)),/reserved/);
});
function deviceReview(){
  const load=Module._load;
  try{
    Module._load=function(name,...args){return name==='vscode'?{window:{}}:load.call(this,name,...args);};
    return require('../extension/devices').reviewUpdate;
  }finally{Module._load=load;delete require.cache[require.resolve('../extension/devices')];}
}
test('a reviewed paired result links exactly one read receipt, with no replay after interruption',localWindows,async t=>{
  const d=paired(),review=deviceReview(),{h}=setup(t);await d.pair();
  const event=h.events[0];
  const row=await d.publish({sourceKey:reference(event),linkRead:true});
  const activity={list:()=>h.events,markRead:async id=>{assert.equal(id,event.id);event.unread=false;}};
  const context={workspaceState:{get:key=>h.state.get(key)}};
  const call=(_p,_info,action,args)=>d.admin(action,args),ensure=()=>{};
  const routing=createRouting({ensure,call,activity,context});
  const request=()=>review({p:d.p,info:{},row,ensure,call,routing,activity,context,speakResult:h.voice.speakResult});
  h.results.consent='Read once';
  h.state.set('ucli.assistant.v1',{snoozes:[{ref:binding(event),until:Date.now()+30000}]});
  await assert.rejects(async()=>request(),/snoozed/);h.state.clear();
  await request();
  const other=await d.publish({title:'Second',body:'Do not speak'});
  const child=h.children[0];child.line('READY');await pump();
  assert.equal(child.stdin.read().toString(),'First\n\nReviewed text');
  assert(!event.unread);
  const rows=(await d.phone({action:'sync'})).entries;
  assert(rows.find(r=>r.id===row.id).read);assert(!rows.find(r=>r.id===other.id).read);
  h.voice.stop();assert(child.killed);
  d.restart();await assert.rejects(d.admin('claimVoice',claimInput(row)),/reserved/);
});
