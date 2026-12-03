'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createStore,localTime,parseTime,quietAt,isDue,advance,binding,briefing,nextRun,makeRun,recipe}=require('../extension/assistant-store');
const {canDeliver,deliver}=require('../extension/assistant-delivery');

const at=s=>parseTime('2026-12-18 '+s);
const project={id:'project',name:'Local',path:'/local'};
const job=()=>({id:'job1',projectId:project.id,time:'08:00',weekdays:false,paused:false,next:at('08:00'),history:[]});
const task={projectId:project.id,id:'a',kind:'task',text:'Prepare release',due:at('07:55')};
const alert={id:'alert',projectId:project.id,paneId:'panel',turnId:'1',sessionId:'s1',
  source:'Review',title:'Waiting',at:new Date(at('08:00')).toISOString(),unread:true};
const state=()=>({items:[{...task}],jobs:[job()],snoozes:[],quiet:null,notify:['task','digest','waiting'],held:[],delivered:[]});
function storage(data=state()) {
  let writes=0,fail=false;
  return {
    get:()=>structuredClone(data),
    update:async(key,value)=>{
      assert.equal(key,'ucli.assistant.v1');
      if(fail){fail=false;throw new Error('Simulated write failure');}
      writes++;data=structuredClone(value);
    },
    nextFailure:()=>{fail=true;},writes:()=>writes
  };
}
const reopen=disk=>createStore(disk,()=>{});
const dueTick=(store,now)=>store.tick(()=>[project],()=>[],now);

test('snooze overrides the old deadline and completed items never become due',()=>{
  assert(!isDue(task,at('07:54')));
  assert(isDue(task,at('07:55')));
  const later={...task,snooze:at('09:00')};
  assert(!isDue(later,at('08:30')));
  assert(isDue(later,at('09:00')));
  assert(!isDue({...later,done:true},at('09:00')));
  assert(!isDue({...task,due:null},at('09:00')));
  assert(!parseTime('2026-02-30 22:00'));
});
test('overnight quiet hours collect pending activity once and drop resolved reminders',async()=>{
  const data=state();
  data.quiet={start:'21:00',end:'08:30'};
  assert(quietAt(data.quiet,at('21:00')));
  assert(!quietAt(data.quiet,at('08:30')));
  const disk=storage(data),before=reopen(disk);
  assert.equal(await dueTick(before,at('08:01')),undefined);
  assert.equal(before.read().held.length,2);
  await before.update(s=>{s.items[0].done=true;});
  const after=reopen(disk);
  assert.deepEqual(await dueTick(after,at('08:30')),{count:1,catchup:true});
  assert.equal(await dueTick(after,at('08:31')),undefined);
});
test('alert snooze cannot hide another session or a new turn',()=>{
  const data=state();data.jobs=[];data.items=[];
  data.snoozes=[{ref:binding(alert),until:at('08:30')}];
  assert.equal(advance(data,[project],[{...alert,state:'waiting'}],at('08:01')),undefined);
  assert.equal(advance(data,[project],[{...alert,turnId:'2',state:'waiting'}],at('08:01')).count,1);
  assert(!data.snoozes.length);
});
test('legacy schedules keep all sections and new schedules include only selected inputs',()=>{
  const data=state();
  data.items.push({...task,id:'b',due:at('08:55'),text:'Later'},
    {kind:'note',id:'c',projectId:'project',text:'Visible'},
    {kind:'note',id:'d',projectId:'project',text:'Secret',source:{paneId:'private'}},
    {kind:'note',id:'e',projectId:'other',text:'Other project'});
  const legacy=briefing(project,data,[alert],at('08:00'));
  assert.equal(legacy.refs.length,4);
  assert.doesNotMatch(legacy.text,/Secret|Other project/);
  const result=briefing(project,data,[alert],at('08:00'),{sources:['notes'],instructions:'Review this'});
  assert.deepEqual(result.refs,[{kind:'item',id:'c'}]);
  assert.match(result.text,/Review this/);
  assert.doesNotMatch(result.text,/Prepare release|Later|Secret|Other project|Waiting/);
  assert.deepEqual(recipe({sources:['unknown']}).sources,[]);
  assert.equal(legacy.at,at('08:00'));
});
test('closed projects and paused schedules do not run, missed weekdays coalesce',()=>{
  const data=state(),j=data.jobs[0];
  j.weekdays=true;
  assert.equal(localTime(nextRun(j,at('08:00'))),'2026-12-21 08:00');
  const monday=parseTime('2026-12-21 10:00');
  advance(data,[],[],monday);assert.equal(j.history.length,0);
  j.paused=true;advance(data,[project],[],monday);assert.equal(j.history.length,0);
  j.paused=false;advance(data,[project],[],monday);assert.equal(j.history.length,1);
  assert.equal(j.history[0].due,at('08:00'));
  assert.equal(localTime(j.next),'2026-12-22 08:00');
  assert.throws(()=>makeRun(j,{...project,id:'other'},data,[],monday,true),/another project/);
});
test('overlapping ticks persist exactly once and restart heals a stale next occurrence',async()=>{
  const disk=storage(),store=reopen(disk);
  const results=await Promise.all([dueTick(store,at('08:00')),dueTick(store,at('08:00'))]);
  assert.equal(results.filter(Boolean).length,1);
  assert.equal(disk.writes(),1);
  const restarted=reopen(disk);
  await restarted.update(s=>{s.jobs[0].next=at('08:00');});
  await dueTick(restarted,at('08:01'));
  const current=reopen(disk).read().jobs[0];
  assert.equal(current.history.length,1);
  assert(current.next>at('08:01'));
});
test('failure before commit leaves a recoverable occurrence, manual runs keep the next deadline',async()=>{
  const disk=storage(),store=reopen(disk);
  disk.nextFailure();
  await assert.rejects(dueTick(store,at('08:00')),/write failure/);
  assert.equal(store.read().jobs[0].history.length,0);
  await dueTick(store,at('08:01'));
  const due=store.read().jobs[0].next;
  await store.update(s=>makeRun(s.jobs[0],project,s,[],at('08:02'),true));
  assert.equal(store.read().jobs[0].next,due);
  assert.equal(await dueTick(store,at('08:03')),undefined);
  assert.equal(store.read().jobs[0].history.length,2);
  assert.equal(store.read().jobs[0].history[1].due,at('08:00'));
});
async function handoff(){
  const disk=storage(),store=reopen(disk);
  await dueTick(store,at('08:01'));
  const run=store.read().jobs[0].history[0];
  const reviewed={id:'chat',draft:'Existing'};
  const writes=[];
  const args={store,run,reviewed,projectId:project.id,jobId:'job1',target:()=>({...reviewed}),
    appendDraft:async(text,id)=>{writes.push({text,id});}};
  return {args,disk,writes,stored:()=>reopen(disk).read().jobs[0].history[0]};
}
test('a definite preflight failure can retry the saved result without regeneration',async()=>{
  const {args,disk,writes,stored}=await handoff();
  const first=await deliver({...args,target:()=>({id:'different',draft:''})});
  assert.equal(first.status,'failed');assert(canDeliver(stored()));assert.equal(writes.length,0);
  await args.store.update(s=>{s.items[0].text='Data changed after generation';});
  const result=await deliver({...args,store:reopen(disk)});
  assert.equal(result.status,'delivered');
  assert.deepEqual(writes,[{id:project.id,text:args.run.text}]);
  assert.equal(stored().delivery.attempts,2);
  assert.equal(stored().id,args.run.id);
  assert.equal(disk.get().jobs[0].history.length,1);
  await assert.rejects(deliver({...args,store:reopen(disk)}),/previous draft delivery/);
});
test('concurrent handoffs cannot append twice and a lost response blocks automatic resend',async()=>{
  const {args,writes}=await handoff();
  const results=await Promise.allSettled([deliver(args),deliver(args)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(writes.length,1);
  const second=await handoff();
  const outcome=await deliver({...second.args,appendDraft:async()=>{throw new Error('Unknown');}});
  assert.equal(outcome.status,'uncertain');
  assert(!canDeliver(second.stored()));
  await assert.rejects(deliver({...second.args,store:reopen(second.disk)}),/previous draft delivery/);
});
test('interruption after a successful append retains pending intent across restart',async()=>{
  const {args,disk,stored}=await handoff();
  await assert.rejects(deliver({...args,appendDraft:async()=>disk.nextFailure()}),/write failure/);
  assert.equal(stored().delivery.status,'pending');
  await assert.rejects(deliver({...args,store:reopen(disk)}),/previous draft delivery/);
});
test('source text already in the destination is not appended a second time',async()=>{
  const {args,writes}=await handoff();
  const target={id:'chat',draft:'Existing\n\n'+args.run.text};
  assert.equal((await deliver({...args,reviewed:target,target:()=>target})).status,'delivered');
  assert.equal(writes.length,0);
});
