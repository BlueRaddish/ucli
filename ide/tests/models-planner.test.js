'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rank,tasks,advicePrompt,readVote}=require('../extension/models-planner');
const {resetTime,createWaits}=require('../extension/models-wait');
const now=1800000000000;
const local={name:'local',digest:'fixture',effort:'low',efforts:['low','high'],limit:2048};
const native={...local,name:'native',provider:'codex',digest:'account-A',checkedAt:now,
  quota:{blocked:false,windows:[{usedPercent:15,resetsAt:now/1000+900}]}};
const project=(...routes)=>({route:routes.shift(),presets:routes.map((route,i)=>({title:'private-preset-'+i,route}))});
const policy={task:tasks[2],limit:512,keep:false};

test('a strict budget excludes unbounded and paid routes, preserves lower caps and respects a forced effort',()=>{
  const other={...local,name:'unavailable',effort:null,digest:'B',efforts:['medium'],limit:512};
  const state=project(local,native,{...native,provider:'anthropic'},{...native,provider:'claude'},other);
  const copy=structuredClone(state);
  const rows=rank(state,policy,undefined,now);
  assert.equal(rows[0].proposal.name,'local');
  assert.equal(rows[0].proposal.limit,512);
  assert.equal(rows[0].proposal.effort,'high');
  assert.match(rows.find(r=>r.route===native).reject,/cap/);
  assert.match(rows.find(r=>r.route.provider==='anthropic').reject,/Paid/);
  assert.match(rows.find(r=>r.route.provider==='claude').reject,/Unverified/);
  const locked=rank(state,{...policy,keep:true,limit:4096},undefined,now);
  assert.equal(locked[0].proposal.effort,'low');
  assert.equal(locked[0].proposal.limit,2048);
  assert.match(locked.find(r=>r.route===other).reject,/Incompatible/);
  assert.deepEqual(state,copy);
});

test('uncapped plans exclude stale, paused and duplicate subscription routes and never combine quota percentages',()=>{
  const stale={...native,digest:'stale',checkedAt:now-400000};
  const paused={...native,digest:'paused'};
  const newer={...native,checkedAt:now-10,quota:{blocked:false,windows:[{usedPercent:1,resetsAt:now/1000+200}]}};
  const state=project(local,native,stale,paused,newer);
  const rows=rank(state,{...policy,limit:null},r=>r===paused,now);
  assert.equal(rows.filter(row=>!row.reject).length,2);
  assert.equal(rows.find(r=>r.route===native).remaining,85);
  assert.match(rows.find(r=>r.route===stale).reject,/Stale/);
  assert.match(rows.find(r=>r.route===paused).reject,/paused/);
  assert.match(rows.find(r=>r.route===newer).reject,/Same model/);
  const prompt=advicePrompt(rows,tasks[2],'synthetic');
  assert(!prompt.includes('private-preset'));
  assert(!prompt.includes(native.digest));
  assert.throws(()=>readVote('C',rows),/outside/);
  assert.throws(()=>readVote('A and B',rows),/Invalid/);
});

test('wait uses the latest exhausted window, handles missing or stale resets and expires without launching work',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const blocked={...native,profile:{label:'Synthetic'},quota:{blocked:true,windows:[
    {usedPercent:100,resetsAt:now/1000+1},{usedPercent:100,resetsAt:now/1000+4}]}};
  assert.equal(resetTime(blocked,now),now+4000);
  assert.equal(resetTime({...blocked,checkedAt:now-500000},now),undefined);
  assert.equal(resetTime({...blocked,quota:{blocked:true,windows:[{usedPercent:100}]}},now),undefined);
  const data=new Map(),seen=[];
  const context={subscriptions:[],workspaceState:{get:key=>data.get(key),update:async(k,v)=>data.set(k,v)}};
  const waits=createWaits(context,{ensure(){},refresh(){},project:()=>({id:'p'}),ui:{
    showWarningMessage:async(_,options,action)=>action,showInformationMessage:message=>seen.push(message)}});
  await waits.change('p',blocked);
  assert.equal(waits.until('p',blocked),now+4000);
  assert.equal(waits.until('other',blocked),undefined);
  t.mock.timers.tick(3999);
  assert.equal(seen.length,0);
  t.mock.timers.tick(1);
  assert.equal(waits.until('p',blocked),undefined);
  assert.equal(seen.length,1);
  assert.match(seen[0],/Nothing was queued/);
  context.subscriptions[0].dispose();
});

test('one-plan quality preference breaks effort ties without bypassing tool, project or effort restrictions',()=>{
  const other={...local,name:'other',digest:'B'};
  const saved=project(local,other,native);
  const custom={...policy,preferred:other};
  assert.equal(rank(saved,custom,undefined,now)[0].route,other);
  assert.equal(rank(saved,policy,undefined,now)[0].route,local);
  const limited={...other,efforts:['low']};
  assert.equal(rank(project(local,limited),custom,undefined,now)[0].route,local);
  assert(rank(saved,{...custom,tools:true},undefined,now).every(row=>row.reject.includes('Tool execution unavailable')));
  const blocked=rank({...saved,policy:'local'},{...policy,limit:null,preferred:native},undefined,now);
  assert.match(blocked.find(row=>row.route===native).reject,/project permissions/);
  assert.equal(blocked[0].route,local);
});
