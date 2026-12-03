'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const {compare,observed} = require('../extension/models-routing');
const {limits} = require('../extension/models-codex');

const now = 1800000000000;
function pin(digest,usedPercent=20,checkedAt=now,extra={}) {
  const primary = {usedPercent,resetsAt:Math.floor(checkedAt/1000)+900};
  return observed({provider:'codex',profile:{provider:'codex',label:digest,home:'fixture',exe:'fixture'},
    plan:'fixture',digest,name:'fixture-model',effort:'low',limit:2048},
    {checkedAt,...limits({rateLimits:{primary,...extra}})});
}
function state(route,...pins) {
  return {route,presets:pins.map((item,index)=>({title:'preset '+index,route:item}))};
}

test('each Codex account counts once and its newest observation and strictest window govern every alias',()=>{
  const current = pin('active',95);
  const other = pin('two',2,now-300);
  const newer = {...pin('two',5,now,{secondary:{usedPercent:65,resetsAt:now/1000+70}}),name:'another'};
  const saved = state(current,pin('active',0,now-100),other,newer,pin('three',55),other);
  const copy = structuredClone(saved);
  const rows = compare(saved,now);
  assert.deepEqual(saved,copy);
  assert.deepEqual(rows.filter(r=>r.eligible).map(r=>[r.route.digest,r.remaining]),[['three',45],['two',35]]);
  assert.match(rows[0].detail,/5% left · reset/);
  assert.equal(rows.find(r=>r.title==='preset 0').remaining,5);
  assert.match(rows.find(r=>r.title==='preset 4').detail,/Shared/);
  assert.equal(compare(state(current,other,pin('two',100)),now).filter(r=>r.eligible).length,0);
});

test('missing, old, expired and invalid observations never imply free capacity',()=>{
  const saved = state(undefined,
    {...pin('legacy'),quota:undefined,usage:'100% left'},
    pin('stale',1,now-300000),pin('future',2,now+1000),pin('blocked',1,now,{spendControlReached:true}),
    pin('invalid',5,now,{secondary:{usedPercent:-1}}),pin('missing',5,now,{secondary:{usedPercent:12}}),
    pin('expired',90,now,{secondary:{usedPercent:5,resetsAt:now/1000}}));
  const rows = compare(saved,now);
  assert(!rows.some(r=>r.eligible));
  assert(rows.some(r=>r.detail.includes('Stale')));
  assert(rows.some(r=>r.detail.includes('Reset passed')));
  assert(rows.some(r=>r.detail.includes('Limit reached')));
  assert(limits({rateLimits:{primary:{usedPercent:120}}}).blocked);
});

test('an unknown subscription, local capacity, API billing and incompatible settings cannot win a recommendation',()=>{
  const rows = compare(state(pin('one'),{...pin('two'),effort:null},{...pin('three'),name:'different'},
    {...pin('paid'),provider:'anthropic'},{...pin('unreported'),provider:'claude'},
    {...pin('local'),provider:undefined}),now);
  assert(!rows.some(r=>r.eligible));
  assert.match(rows.find(r=>r.route.digest==='paid').detail,/Paid API/);
  assert.match(rows.find(r=>r.route.digest==='local').detail,/capacity unknown/);
});

test('offline comparison requires an explicit account change, protects the project and retains settings',async t=>{
  const ui = {};
  const original = Module._load;
  let createRoutes;
  try {
    Module._load = function(id,...args) {
      if (id==='vscode') return {window:ui};
      if (id==='./models-ollama') return {};
      return original.call(this,id,...args);
    };
    ({createRoutes}=require('../extension/models-routes'));
  } finally { Module._load=original; }
  const stamp = now;
  let clock=stamp;
  t.mock.method(Date,'now',()=>clock);
  const saved = state({...pin('active',95,stamp),limit:512},pin('other',3,stamp));
  let valid=true, approval, written;
  const workspaceState={get:()=>saved,update:async (key,data)=>{written={key,data};}};
  const routes = createRoutes({workspaceState,subscriptions:[]},{project:()=>({id:'p',name:'synthetic'}),
    refresh(){},ensure(id){assert.equal(id,'p');if (!valid) throw new Error('Switched project');}});
  const calls=[];
  for (const name of ['verify','choose','send','inspect']) routes.providers[name]=()=>{calls.push(name);assert.fail(name);};
  ui.showQuickPick=async rows=>rows.find(r=>r.action==='compare' || r.item?.eligible);
  ui.showWarningMessage=async (_,options,button)=>{
    assert(options.modal);
    assert.match(options.detail,/overages/);
    if (approval==='switch') valid=false;
    if (approval==='delay') clock+=300000;
    if (approval) return button;
  };
  await routes.pick();
  assert.equal(written,undefined);
  approval='switch';
  await assert.rejects(routes.pick(),/Switched project/);
  assert.equal(written,undefined);
  valid=true;
  approval='delay';
  await assert.rejects(routes.pick(),/quota changed/);
  assert.equal(written,undefined);
  clock=stamp;
  approval='accept';
  await routes.pick();
  assert.deepEqual(calls,[]);
  assert.equal(written.key,'ucli.ide.models.routes.v1.p');
  assert.equal(written.data.route.digest,'other');
  assert.equal(written.data.route.limit,512);
  assert.equal(written.data.route.effort,'low');
  assert.equal(written.data.route.name,'fixture-model');
  assert.deepEqual(written.data.presets,saved.presets);
});
