'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createStore,advance,makeRun}=require('../extension/assistant-store');
const {canonicalZone,nextRun,zoneTime,claimStore,missed,skipMissed,summarize,summaryAttempt}=require('../extension/assistant-schedule');
const {deliver}=require('../extension/assistant-delivery');
const {offlineDigest}=require('../extension/assistant-digest');

const project={id:'fixture',name:'Demo',path:'/fixture'};
const due=Date.parse('2026-12-21T09:00:00Z');
const job=()=>({projectId:project.id,id:'demo-job',time:'09:00',zone:'UTC',next:due,recovery:'review',
  history:[],sources:['notes'],instructions:'Summarize our example'});
const data=()=>({jobs:[job()],items:[{id:'note',projectId:project.id,text:'Example note',kind:'note',updated:due-1}],
  quiet:null,held:[],notify:['digest'],delivered:[],snoozes:[]});
const tick=(store,now=due)=>store.tick(()=>[project],()=>[],now);
async function diskFixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-schedule-test-'));
  t.after(async()=>{await fs.rm(root,{recursive:true,force:true});});
  const file=path.join(root,'state.json');
  await fs.writeFile(file,JSON.stringify(data()));
  let fail=false;
  async function open(snapshot){
    const initial=snapshot||JSON.parse(await fs.readFile(file,'utf8'));
    return createStore({get:()=>structuredClone(initial),update:async(_key,draft)=>{
      if(fail){fail=false;throw new Error('State commit rejected');}
      await fs.writeFile(file,JSON.stringify(draft));
    }},()=>{},claimStore(root));
  }
  return {open,root,fail:()=>{fail=true;}};
}

test('wall-clock zone scheduling handles gaps, repeated hours and fractional offsets',()=>{
  const a={time:'02:30',zone:'America/Los_Angeles'};
  assert.equal(nextRun(a,Date.parse('2026-03-08T07:00Z')),Date.parse('2026-03-09T09:30Z'));
  const repeated={...a,time:'01:30'};
  const first=nextRun(repeated,Date.parse('2026-11-01T06:00Z'));
  assert.equal(first,Date.parse('2026-11-01T08:30Z'));
  assert.equal(nextRun(repeated,first),Date.parse('2026-11-02T09:30Z'));
  const nepal={time:'09:00',zone:'Asia/Kathmandu',weekdays:true};
  assert.equal(nextRun(nepal,Date.parse('2026-12-18T13:00Z')),Date.parse('2026-12-21T03:15Z'));
  assert.equal(zoneTime(due,nepal.zone),'2026-12-21 14:45');
  assert(canonicalZone(nepal.zone));assert.equal(canonicalZone('Not/A_Zone'),undefined);
});

test('two independent stores sharing a real workspace marker cannot both commit the same occurrence',async t=>{
  const {root,open}=await diskFixture(t);
  const first=await open(),other=await open();
  const result=await Promise.allSettled([tick(first),tick(other)]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  assert.match(result.find(r=>r.status==='rejected').reason.message,/already claimed/);
  const reopened=await open();
  assert.equal(await tick(reopened),undefined);
  const saved=reopened.read().jobs[0];
  assert.equal(saved.history.length,1);assert.equal(saved.receipts.length,1);
  assert.equal(saved.receipts[0].id,saved.history[0].id);
  await assert.rejects(tick(await open(data())),/already claimed/);
  const dir=path.join(root,'assistant-claims-v1');
  const markers=await fs.readdir(dir);
  assert.equal(markers.length,1);
  assert.match(markers[0],/^[a-f0-9]{64}\.claim$/);
  assert.equal((await fs.stat(path.join(dir,markers[0]))).size,0);
});

test('failed local storage releases uncommitted claims and permits a clean restart',async t=>{
  const {open,fail}=await diskFixture(t);
  const first=await open();fail();
  await assert.rejects(tick(first),/commit rejected/);
  assert.equal(first.read().jobs[0].history.length,0);
  await tick(await open());
  assert.equal((await open()).read().jobs[0].history.length,1);
});

test('review policy waits through restarts and recovers exactly one missed result or skips explicitly',async t=>{
  const {open}=await diskFixture(t);
  const now=due+4*86400000;
  const initial=await open();
  assert(!missed(job(),due+299999));assert(missed(job(),due+300000));
  assert.equal((await tick(initial,now)).count,1);
  assert.equal(initial.read().jobs[0].history.length,0);
  const recovered=await open(),stale=await open();
  assert.equal(await tick(recovered,now),undefined);
  const result=await recovered.update(s=>makeRun(s.jobs[0],project,s,[],now));
  assert.equal(result.status,'recovered');assert.equal(result.due,due);
  await assert.rejects(stale.update(s=>skipMissed(s.jobs[0],now)),/already claimed/);
  const later=await open();
  await later.update(s=>skipMissed(s.jobs[0],now+2*86400000));
  const saved=(await open()).read().jobs[0];
  assert.equal(saved.receipts[0].status,'skipped');
  assert.deepEqual(saved.history,[result]);assert(saved.next>now+2*86400000);
});

test('an unsupported input preserves the previous result and other jobs continue',()=>{
  const state=data(),existing=state.jobs[0];
  const good=makeRun(existing,project,state,[],due-1000,true);
  existing.sources=['unknown'];state.jobs.push({...job(),id:'second'});
  advance(state,[project],[],due);
  assert.equal(existing.receipts[0].status,'generation failed');
  assert.match(existing.failure.reason,/No supported inputs/);
  assert.deepEqual(existing.history,[good]);
  assert.equal(state.jobs[1].history.length,1);
  existing.sources=['notes'];delete existing.failure;
  advance(state,[project],[],due+1000);
  assert.equal(existing.history.length,2);assert.equal(existing.history[1].id,good.id);
  assert.deepEqual(existing.history[0].coverage,[{key:'notes',shown:1,count:1}]);
});

test('two stores racing draft delivery share a single intent marker',async t=>{
  const {open}=await diskFixture(t);
  const initial=await open();await tick(initial);
  const run=initial.read().jobs[0].history[0];
  const writes=[];
  const args={projectId:project.id,jobId:job().id,run,reviewed:{id:'c',draft:''},
    target:()=>({id:'c',draft:''}),appendDraft:async(...args)=>writes.push(args)};
  const rivals=await Promise.all([open(),open()]);
  const results=await Promise.allSettled(rivals.map(store=>deliver({...args,store})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.deepEqual(writes,[[run.text,project.id,'briefing/'+run.id]]);
  assert.equal((await open()).read().jobs[0].history[0].delivery.status,'delivered');
});

test('optional model request uses an immutable local snapshot and retries only a definite pre-dispatch cancellation',async t=>{
  const {open}=await diskFixture(t);
  const store=await open();await tick(store);
  const run=store.read().jobs[0].history[0],sent=[],attempts=[];
  await store.update(s=>{s.items[0].text='Later notes';});
  const models={
    status:()=>({label:'Fake route',enabled:true}),
    messages:id=>attempts.filter(a=>a.conversationId===id),
    send:async request=>{
      sent.push(request.text);
      if(sent.length===1)return request.onSettled({handedOff:false});
      attempts.push({id:'model-attempt',state:'finished',prompt:request.text,conversationId:request.conversationId,answer:'Synthetic summary'});
      request.onSettled({handedOff:true});
    }
  };
  const args={store,projectId:project.id,current:()=>project.id,jobId:job().id,run,models,label:'Fake route'};
  await summarize({...args,conversationId:'first'});
  assert.equal(store.read().jobs[0].history[0].modelReview.status,'not sent');
  await summarize({...args,conversationId:'second'});
  assert.equal(sent.length,2);assert.equal(sent[0],sent[1]);assert.match(sent[0],/Example note/);
  assert.doesNotMatch(sent[0],/Later notes/);
  const saved=(await open()).read().jobs[0].history[0];
  assert.equal(saved.modelReview.status,'saved');assert.equal(saved.text,run.text);
  assert.equal(summaryAttempt(models,saved).answer,'Synthetic summary');
  await assert.rejects(summarize({...args,conversationId:'third'}),/previous model attempt/);
});

test('an unknown model outcome cannot redispatch the saved input after restart',async t=>{
  const {open}=await diskFixture(t);
  const store=await open();await tick(store);
  const run=store.read().jobs[0].history[0];
  const models={status:()=>({enabled:true,label:'Test'}),messages:()=>[],send:async request=>request.onSettled()};
  const args={store,projectId:project.id,current:()=>project.id,jobId:job().id,run,models,label:'Test',conversationId:'one'};
  await summarize(args);
  const restarted=await open();
  assert.equal(restarted.read().jobs[0].history[0].modelReview.status,'unknown');
  await assert.rejects(summarize({...args,store:restarted}),/previous model attempt/);
});

test('competing model reviews dispatch only once across independent hosts',async t=>{
  const {open}=await diskFixture(t);
  const initial=await open();await tick(initial);
  const run=initial.read().jobs[0].history[0],sent=[];
  const models={status:()=>({label:'Fake route',enabled:true}),messages:()=>[],
    send:async request=>{sent.push(request.conversationId);request.onSettled({handedOff:true});}};
  const stores=await Promise.all([open(),open()]);
  const results=await Promise.allSettled(stores.map((store,index)=>summarize({
    store,models,projectId:project.id,current:()=>project.id,jobId:job().id,run,label:'Fake route',
    conversationId:'attempt-'+index
  })));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.match(results.find(r=>r.status==='rejected').reason.message,/already claimed/);
  assert.equal(sent.length,1);
  const saved=(await open()).read().jobs[0].history[0];
  assert.equal(saved.modelReview.conversationId,sent[0]);
  assert.equal(saved.modelReview.status,'unknown');
});

test('stale due pointers heal before presenting recovery, and manual runs preserve unread scheduled work',()=>{
  const state=data(),target=state.jobs[0];
  const scheduled=makeRun(target,project,state,[],due);
  target.next=due;
  advance(state,[project],[],due+3600000);
  assert(target.next>due);assert.equal(target.history.length,1);
  for(let i=0;i<30;i++)makeRun(target,project,state,[],due+60000*i,true);
  assert.equal(target.history.length,8);
  assert.equal(target.receipts.length,24);
  assert(target.history.some(r=>r.id===scheduled.id));
});

test('only one editor can reserve a saved run for Voice even with stale workspace state',async t=>{
  const {open}=await diskFixture(t);
  const initial=await open();await tick(initial);
  const rivals=await Promise.all([open(),open()]);
  const results=await Promise.allSettled(rivals.map(store=>store.update(s=>{
    s.jobs[0].history[0].speech={at:due};
  })));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.match(results.find(r=>r.status==='rejected').reason.message,/already claimed/);
  assert((await open()).read().jobs[0].history[0].speech);
});

test('a digest and a full briefing race for one durable draft handoff',async t=>{
  const {open}=await diskFixture(t);
  const initial=await open();await tick(initial);
  const run=initial.read().jobs[0].history[0],digestText=offlineDigest(run).text,writes=[];
  const args={projectId:project.id,jobId:job().id,run,reviewed:{id:'c',draft:''},
    target:()=>({id:'c',draft:''}),appendDraft:async(...args)=>writes.push(args)};
  const [a,b]=await Promise.all([open(),open()]);
  const results=await Promise.allSettled([deliver({...args,store:a,digestText}),deliver({...args,store:b})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.deepEqual(writes,[[results[0].status==='fulfilled'?digestText:run.text,project.id,'briefing/'+run.id]]);
  const restarted=await open();
  assert.equal(restarted.read().jobs[0].history[0].text,run.text);
  await assert.rejects(deliver({...args,store:restarted,digestText}),/previous draft delivery/);
  await assert.rejects(deliver({...args,store:restarted}),/previous draft delivery/);
});

test('digest writes reject altered text and freeze both variants on uncertain delivery',async t=>{
  const {open}=await diskFixture(t),store=await open();await tick(store);
  const run=store.read().jobs[0].history[0],digestText=offlineDigest(run).text;
  let attempts=0;
  const args={store,projectId:project.id,jobId:job().id,run,reviewed:{id:'c',draft:''},
    target:()=>({id:'c',draft:''}),appendDraft:async()=>{attempts++;throw new Error('Lost response');}};
  await assert.rejects(deliver({...args,digestText:digestText+' Altered'}),/review its offline digest/);
  assert.equal(store.read().jobs[0].history[0].delivery,undefined);
  assert.equal((await deliver({...args,digestText})).status,'uncertain');
  assert.equal(attempts,1);
  await assert.rejects(deliver({...args,store:await open()}),/previous draft delivery/);
  assert.equal(attempts,1);
});
