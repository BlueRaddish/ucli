'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {execution,reviewTemplate,template,copySteps,layers,status,validate,available,recordEvidence,reconcile}=require('../extension/workflowCore');
const {reviews}=require('../extension/workflowReview');
const p={id:'p',name:'Main',path:'/main'};
function fixture(steps=reviewTemplate()){
  const plan={id:'run',limit:2,name:'Release',steps};
  return {data:{plans:[plan],project:p.id},plan,steps};
}
test('layers survive copying with fresh IDs and without attempts',()=>{
  const {plan,steps}=fixture(template());
  steps[0].attempts.push({state:'verified',proof:'Goal agreed'});
  const copy=copySteps(plan);
  assert.deepEqual([...layers({steps:copy}).values()],[0,1,1,2]);
  assert.deepEqual(copy[3].after,[copy[1].id,copy[2].id]);
  assert.ok(copy.every(s=>!s.attempts.length&&!steps.some(old=>s.id===old.id)));
});
test('invalid ownership, identities, cycles and missing inputs are rejected',()=>{
  const {data,steps:[a,b,c]}=fixture();
  assert.throws(()=>validate(data,{id:'foreign'}),/project/);
  a.after=[c.id];assert.throws(()=>validate(data,p),/non-circular/);
  a.after=['missing'];assert.throws(()=>validate(data,p),/existing/);
  a.after=[];b.id=a.id;assert.throws(()=>validate(data,p),/Ambiguous/);
});
test('failed evidence blocks decisions until verified retry and both independent results',()=>{
  const {plan,data,steps:[a,b,c]}=fixture();
  for(const step of [a,b,c])step.attempts.push({state:'review'});
  assert.throws(()=>recordEvidence(plan,c,true,'premature'),/prerequisite/);
  c.attempts=[];
  for(const invalid of [' ', 'a\nb','x'.repeat(801)])assert.throws(()=>recordEvidence(plan,a,true,invalid),/visible/);
  recordEvidence(plan,a,true,' commit 2 ');
  recordEvidence(plan,b,false,'one failure');
  assert.equal(status(plan,b),'failed');
  assert.equal(status(plan,c),'blocked');
  b.attempts.push({state:'review'});
  recordEvidence(plan,b,true,'rerun passed');
  assert.equal(b.attempts[0].proof,'one failure');
  assert.equal(status(plan,c),'ready');
  assert.equal(validate(data,p),data);
  a.attempts[0].proof='';assert.throws(()=>validate(data,p),/evidence/);
});
test('command results require project, source, pane and turn and never verify automatically',()=>{
  for(const [state,outcome] of Object.entries({result:'review',failed:'failed',ended:'unknown'})){
    const {data,steps:[a]}=fixture();
    a.kind='command';a.commandId='a'.repeat(64);
    a.attempts=[{owner:execution,state:'running',turnId:'t',paneId:'r'}];
    const event={id:'event',projectId:p.id,source:'Project command',turnId:'t',paneId:'r',state};
    for(const key of ['projectId','source','turnId','paneId'])assert.equal(reconcile(data,[{...event,[key]:'other'}]),false);
    assert.equal(reconcile(data,[event]),true);
    assert.equal(a.attempts[0].state,outcome);
    assert.equal(reconcile(data,[event]),false);
  }
});
test('lost terminal and interrupted starts reserve capacity pending inspection',()=>{
  const {plan,data,steps:[a,b]}=fixture();
  a.attempts=[{state:'running',owner:execution}];b.attempts=[{state:'starting',owner:'previous'}];
  assert.ok(reconcile(data,[],()=>false));
  assert.equal(available(plan),0);
  for(const step of [a,b])assert.equal(status(plan,step),'unknown');
});
function harness(){
  const linked={id:'w',path:'/linked',name:'Worktree'};
  const foreign={id:'u',path:'/other',name:'Other'};
  const state={head:'a'.repeat(40),approved:true,workspace:{isTrusted:true},binary:'original',opened:[],saved:[]};
  const ui={terminals:[],
    onDidCloseTerminal(fn){state.close=fn;return {dispose(){}};},
    async showQuickPick(rows){
      if(rows[0].folder){assert.deepEqual(rows.map(r=>r.owner.id),['p','w']);return rows[1];}
      return rows.find(r=>r.id==='codex');
    },
    async showOpenDialog(){return [{scheme:'file',fsPath:'/installed/codex'}];},
    async showWarningMessage(title,options,action){
      assert.equal(options.modal,true);
      for(const value of ['/installed/codex','/linked','/main',state.head])assert.ok(options.detail.includes(value));
      return state.approved?action:undefined;
    },
    createTerminal(options){
      state.opened.push(options);
      const terminal={show(){state.shown=terminal;}};
      this.terminals.push(terminal);return terminal;
    }
  };
  const native=reviews({ui,workspace:state.workspace,env:{},context:{subscriptions:[]},
    projects:{list:()=>[p,linked,foreign]},ensure:q=>assert.equal(q,p),
    inspect:async q=>({...q,identity:q.id,real:q.path,repo:q===foreign?'/other.git':'/common',head:state.head}),
    binary:async path=>({path,identity:state.binary}),recordTerminal(...args){state.saved.push(args);}
  });
  return {...fixture(),state,native};
}
test('approval is per terminal, bound to checkout, executable and trust',async()=>{
  const {state,native,plan,steps:[a]}=harness();
  state.approved=false;assert.equal(await native.prepare(p,plan,a),undefined);
  state.approved=true;
  let review=await native.prepare(p,plan,a);
  state.head='b'.repeat(40);await assert.rejects(review.launch(),/Checkout changed/);
  review=await native.prepare(p,plan,a);
  state.binary='new';await assert.rejects(review.launch(),/executable changed/);
  review=await native.prepare(p,plan,a);
  state.workspace.isTrusted=false;await assert.rejects(review.launch(),/trusted/);
  assert.equal(state.opened.length,0);
});
test('parallel terminals have distinct names, exact handles and linked workspace attribution',async()=>{
  const {state,native,plan,steps:[a,b]}=harness();
  const left=await native.prepare(p,plan,a),right=await native.prepare(p,plan,b);
  await left.launch();await right.launch();
  await assert.rejects(left.launch(),/used/);
  assert.notEqual(state.opened[0].name,state.opened[1].name);
  for(const options of state.opened){
    assert.equal(options.cwd,'/linked');assert.equal(options.shellPath,'/installed/codex');assert.deepEqual(options.shellArgs,[]);
  }
  assert.equal(state.saved[0][4].id,'w');
  assert.equal(native.live({id:'other'},left.description),false);
  native.focus(p,left.description);assert.equal(state.shown,state.saved[0][0]);
  state.close(state.shown);assert.throws(()=>native.focus(p,left.description),/unavailable/);
  assert.ok(native.live(p,right.description));
});
test('copied launcher limits reject incompatible providers and unknown tools',async()=>{
  const {plan,native,data,state,steps:[a]}=harness();
  a.launcher='unrecognized';
  assert.throws(()=>validate(data,p),/Unsupported/);
  a.launcher='claude';
  const copied=copySteps(plan)[0];
  assert.equal(copied.launcher,'claude');
  assert.equal(await native.prepare(p,plan,copied),undefined);
  assert.equal(state.opened.length,0);
});
