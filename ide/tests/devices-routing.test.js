'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createEngine,createData}=require('../extension/devices-worker');
const {createRouting,reference}=require('../extension/devices-routing');

function setup(){
  const p={id:'project-'+'a'.repeat(24),name:'Demo',path:'/synthetic'};
  const cfg={id:p.id,project:p.name};
  const state={now:Date.now(),notices:[],route:'automatic',approved:true,draft:'draft',p,link:false,
    event:{id:'source',projectId:p.id,paneId:'pane-a',source:'Example',sessionId:'session',turnId:'1',state:'result',
      title:'Test',detail:'Result',at:'2026-12-20T00:00:00Z',unread:true}};
  const activity={list:()=>[{...state.event}],markRead:async id=>{assert.equal(id,state.event.id);state.event.unread=false;}};
  const ui={
    async showQuickPick(options){return options.find(o=>o.id===state.route||o.link===state.link);},
    async showInformationMessage(message){state.notices.push(message);return state.answer;},
    setStatusBarMessage(message){state.status=message;}
  };
  let persisted=createData(cfg);
  state.restart=()=>{state.engine=createEngine(cfg,structuredClone(persisted),async next=>{
    if(state.fault)throw new Error('save failed');persisted=structuredClone(next);
  },()=>state.now);};
  state.restart();
  const call=async(q,info,action,args)=>state.engine.admin({action,...args});
  const routing=createRouting({ui,activity,call,now:()=>new Date(2026,11,20,10,15).getTime(),context:{workspaceState:{get:()=>({quiet:state.quiet})}},
    profile:{current:()=>({route:'paired'})},ensure:q=>assert.equal(q,p),draft:()=>state.draft,
    confirm:async()=>{state.onConfirm?.();return state.approved;}});
  state.data=()=>state.engine.admin({action:'status'});
  state.publish=async options=>routing.publish(p,{},await state.data(),{headline:'Test',body:'Result',...options});
  state.syncRead=async()=>routing.syncRead(p,{},await state.data());
  const secret='c'.repeat(64);
  state.phone=msg=>state.engine.phone(secret,msg);
  state.claim=id=>state.phone({action:'claimAlerts',ids:[id]});
  state.pair=async()=>{
    const {pin}=await state.engine.admin({action:'invite'});
    await state.phone({action:'pair',pin,name:'Fixture'});
    await state.engine.admin({action:'approve',id:(await state.data()).waiting.id});
    return state.phone({action:'sync'});
  };
  return state;
}
test('desktop fallback claims once across restart and never leaks local event references to paired clients',async()=>{
  const s=setup();s.link=true;
  const row=await s.publish({event:s.event});
  assert.equal(row.delivery,'desktop');
  assert.equal(s.notices.length,1);
  s.restart();
  const again=await s.publish({event:s.event});
  assert.equal(again.id,row.id);assert.equal(again.duplicate,true);
  assert.equal(s.notices.length,1);
  const synced=await s.pair();
  assert.deepEqual((await s.claim(row.id)).ids,[]);
  assert.equal(synced.entries.length,1);
  assert.ok(!JSON.stringify(synced).includes(reference(s.event)));
  assert.ok(!Object.hasOwn(synced.entries[0],'linkRead'));
  assert.ok(!Object.hasOwn(synced.entries[0],'delivery'));
});
test('recent tabs win until stale, inbox-only stays silent, and muted automatic delivery cannot interrupt',async()=>{
  const s=setup();await s.pair();
  const active=await s.publish();
  assert.equal(active.delivery,'paired');
  assert.deepEqual((await s.claim(active.id)).ids,[active.id]);
  assert.equal(s.notices.length,0);
  s.route='inbox';
  const silent=await s.publish();
  assert.deepEqual((await s.claim(silent.id)).ids,[]);
  s.route='automatic';s.now+=46000;
  const desktop=await s.publish();
  assert.equal(desktop.delivery,'desktop');assert.equal(s.notices.length,1);
  await s.engine.admin({action:'quiet',value:'mute'});
  const muted=await s.publish();
  assert.equal(muted.delivery,'inbox');assert.equal(s.notices.length,1);
  await s.engine.admin({action:'quiet',value:null});
  assert.deepEqual((await s.claim(muted.id)).ids,[]);
});
test('linked status propagates in both directions for the exact observation only',async()=>{
  const s=setup();await s.pair();s.link=true;
  const first=await s.publish({event:s.event});
  await s.phone({action:'read',target:first.id});
  s.event.turnId='2';await s.syncRead();assert.equal(s.event.unread,true);
  s.event.turnId='1';await s.syncRead();assert.equal(s.event.unread,false);
  s.event.turnId='3';s.event.unread=true;
  const next=await s.publish({event:s.event});
  s.event.unread=false;await s.syncRead();
  assert.equal((await s.phone({action:'sync'})).entries.find(e=>e.id===next.id).read,true);
  s.link=false;s.event.unread=true;s.event.turnId='4';
  const separate=await s.publish({event:s.event});
  await s.phone({action:'read',target:separate.id});
  await s.syncRead();assert.equal(s.event.unread,true);
  await assert.rejects(s.phone({action:'markLinkedRead',updates:[]}));
});
test('approval cancellation, changed source, changed draft and failed storage never notify',async()=>{
  const s=setup();
  s.approved=false;await s.publish();
  s.approved=true;s.onConfirm=()=>{s.event.turnId='new';};
  await assert.rejects(s.publish({event:{...s.event}}),/expired/);
  s.onConfirm=()=>{s.draft='other conversation';};
  await assert.rejects(s.publish({draftTarget:'draft'}),/Draft changed/);
  s.onConfirm=undefined;s.fault=true;
  await assert.rejects(s.publish(),/save failed/);
  assert.equal(s.notices.length,0);
  assert.equal((await s.data()).entries.length,0);
});
test('explicit desktop route reserves one alert while a paired tab is active and honors Assistant quiet hours',async()=>{
  const s=setup();await s.pair();
  s.route='desktop';
  s.answer='Mark read';
  const desktop=await s.publish();
  assert.equal(desktop.delivery,'desktop');
  assert.deepEqual((await s.claim(desktop.id)).ids,[]);
  assert.equal((await s.data()).entries[0].read,true);
  s.quiet={start:'10:00',end:'11:00'};
  const quiet=await s.publish();
  assert.equal(quiet.delivery,'inbox');
  assert.equal(s.notices.length,1);
  assert.deepEqual((await s.claim(quiet.id)).ids,[]);
});
