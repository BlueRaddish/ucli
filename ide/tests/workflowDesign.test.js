'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createWorkflows}=require('../extension/workflows');
const {newStep,recordEvidence,validate,key,copySteps}=require('../extension/workflowCore');
const {connect,disconnect,typed,spec,inputs,problems}=require('../extension/workflowPorts');
const {deliveryTemplate,design}=require('../extension/workflowDesign');
const p={id:'fixture',name:'Fixture',path:'local-project'};
function plan(){
  return {steps:deliveryTemplate(),id:'plan',limit:2,name:'Test'};
}

test('connections preserve explicit dependencies, reject cycles, and remap copied IDs without carrying over values',()=>{
  const original=plan(),[a,b,c]=original.steps;
  a.spec.inputs[0].value='private';
  a.attempts.push({state:'review'});
  recordEvidence(original,a,true,'visible scope');
  assert.equal(inputs(original,b)[0].value,'visible scope');
  assert.throws(()=>connect(original,a,c.id,'bad'),/cycle/);
  assert.throws(()=>connect(original,b,a.id,'APPROVEDScope'),/unique/);
  connect(original,b,a.id,'other');
  disconnect(b,'approvedScope');
  assert.deepEqual(b.after,[a.id]);
  const copied=copySteps(original);
  assert.equal(copied[1].spec.inputs[0].from,copied[0].id);
  assert.equal(copied[0].attempts.length,0);
  assert.equal(copied[0].spec.inputs[0].value,undefined);
  assert(!JSON.stringify(copied).includes('private'));
  assert.equal(a.spec.inputs[0].value,'private');
  disconnect(b,'other');
  assert.deepEqual(b.after,[]);
  b.after.push(a.id);
  connect(original,b,a.id,'reconnect');
  disconnect(b,'reconnect');
  assert.deepEqual(b.after,[a.id]);
});

test('evidence types reject unsafe numbers, fabricated artifact text, and invalid stored bindings',()=>{
  const original=plan(),[a,b]=original.steps;
  const data={plans:[original],project:p.id};
  for(const text of ['1.5',' 2','abc','-0.1','9007199254740992'])assert(!typed('integer',text));
  assert(typed('integer','-7'));assert(typed('revision','a'.repeat(40)));
  assert(!typed('revision','HEAD'));
  a.spec.output.type='artifact';
  assert.match(problems(original,b)[0],/Incompatible/);
  a.attempts.push({state:'review'});
  const receipt='artifact.txt · 9 bytes · SHA-256 '+'a'.repeat(64);
  assert.throws(()=>recordEvidence(original,a,true,receipt),/Expected/);
  recordEvidence(original,a,true,receipt,true);
  assert.equal(validate(data,p),data);
  b.spec.inputs[0].from='other';
  assert.throws(()=>validate(data,p),/ports/);
  b.spec.inputs[0].from=a.id;b.spec.tools=['unexpected'];
  assert.throws(()=>validate(data,p),/ports/);
});

test('whole-plan checks catch tool mismatches, command revision changes, missing values and unsupported accounts',async()=>{
  const original=plan(),[a,b]=original.steps;
  const command=newStep('Build','command',[],'tests');
  command.commandId='a'.repeat(64);
  original.steps.push(command);
  let list=0;
  const designer=design({ensure(){},launchers:{list:async()=>{list++;return {items:[]};}}});
  await assert.rejects(designer.preflight(p,original),/Missing input/);
  a.spec.inputs[0].value='scope';
  command.spec={...spec(command),account:'local'};
  await assert.rejects(designer.preflight(p,original),/Local-only/);
  command.spec.account='owner';
  b.spec.tools=['native'];
  await assert.rejects(designer.preflight(p,original),/Incompatible tools/);
  assert.equal(list,0);
  b.spec.tools=['manual'];
  await assert.rejects(designer.preflight(p,original),/Command changed/);
  assert.equal(list,1);
});

function fixture(t){
  const data=new Map(),picks=[],answers=[],writes=[],previews=[],messages=[],launches=[],approvals=[];
  let receive,close,view;
  const current={conversation:'first',approve:true,changed:false};
  const panel={visible:true,onDidDispose(fn){close=fn;},onDidChangeViewState(){},dispose(){close();},
    webview:{asWebviewUri:()=>'',onDidReceiveMessage(fn){receive=fn;},postMessage(msg){view=msg;}}};
  const ui={createWebviewPanel:()=>panel,onDidCloseTerminal(){return {dispose(){}};},
    showInputBox:async({value})=>answers.shift()||value,
    showQuickPick:async(rows,options)=>{
      messages.push({rows,options});
      const pick=picks.shift();
      assert(pick,'Unexpected picker '+options.title);
      return pick(rows);
    },
    showWarningMessage:async(title,opts,button)=>{
      approvals.push({title,opts,button});
      return current.approve?button:undefined;
    },
    showInformationMessage:async(_,opts,button)=>{
      previews.push(opts.detail);
      if(current.changed)current.conversation='other';
      return current.approve?button:undefined;
    }};
  const vscode={window:ui,env:{},workspace:{isTrusted:true},Uri:{joinPath:()=>''},ViewColumn:{}};
  const context={subscriptions:[],workspaceState:{get:(k,d)=>data.get(k)??d,update:async(k,v)=>data.set(k,structuredClone(v))}};
  const boot=()=>createWorkflows(context,{vscode,project:()=>p,projects:{onChange(){}},activity:{list:()=>[]},
    launchers:{list:async()=>({items:[{id:'a'.repeat(64)}]}),
      launch:async(...args)=>{launches.push(args);return {paneId:'pane',turnId:'turn'};}},
    appendDraft:async(...args)=>writes.push(args),conversation:()=>current.conversation,draft:()=>'',imported:()=>false}).home();
  boot();
  t.after(()=>close());
  const send=async(action,index=0,extra={})=>{
    await receive({action,projectId:p.id,revision:view.revision,planId:view.plan?.id,id:view.plan?.steps[index].id,...extra});
    return view;
  };
  return {send,data,picks,answers,writes,previews,current,messages,launches,approvals,ui,read:()=>view,boot(){close();boot();}};
}

test('the editor binds named inputs, rejects cycles and requires all values before work can start',async t=>{
  const {send,answers,read,boot}=fixture(t);
  const first=(await send('delivery')).plan.steps[0];
  assert.match(first.issues[0],/Missing input · brief/);
  assert.match((await send('run')).notice,/Missing input/);
  assert.equal(read().plan.steps[0].attempts.length,0);
  answers.push('Synthetic release');
  await send('setInput',0,{input:'brief'});
  assert.match((await send('check')).notice,/Plan checked/);
  answers.push('extra');
  await send('connect',1,{source:first.id});
  assert.equal(read().plan.steps[1].inputs[1].output,'scope');
  const saved=read().revision;
  answers.push('loop');
  await send('connect',0,{source:read().plan.steps[2].id});
  assert.match(read().notice,/cycle/);
  assert.equal(read().revision,saved);
  boot();
  assert.equal(read().plan.steps[1].inputs[1].name,'extra');
  await send('run');
  assert.match((await send('dropInput',0,{input:'brief'})).notice,/started/);
  answers.push('Approved scope');
  await send('accept');
  assert.equal(read().plan.steps[1].inputs[1].value,'Approved scope');
  await send('copy');
  assert.match(read().plan.steps[0].issues[0],/Missing input/);
});

test('delivery binds the destination, honors no-additions policy and never appends after a declined or stale preview',async t=>{
  const {send,answers,picks,writes,previews,current,data,messages,read,ui}=fixture(t);
  ui.activeTextEditor={get selection(){assert.fail('Selection was excluded by the handoff policy');}};
  await send('delivery');
  picks.push(rows=>rows.find(r=>r.id==='local'),()=>[],rows=>rows.find(r=>r.value==='first'));
  await send('policy',2);
  answers.push('Synthetic','Agreed','Release notes checked');
  await send('setInput',0,{input:'brief'});
  await send('run');
  await send('accept');
  await send('run',1);
  await send('accept',1);
  current.conversation='other';
  assert.match((await send('run',2)).notice,/pinned/);
  assert.equal(previews.length,0);
  current.conversation='first';current.approve=false;
  await send('run',2);
  assert.equal(read().plan.steps[2].attempts.length,0);
  current.approve=true;current.changed=true;
  assert.match((await send('run',2)).notice,/Destination changed/);
  assert.equal(writes.length,0);
  current.conversation='first';current.changed=false;
  await send('run',2);
  assert.equal(writes.length,1);
  assert.equal(messages.length,3);
  assert.match(writes[0][0],/summary \(Text\) · Release notes checked/);
  assert(previews.at(-1).includes(writes[0][0]));
  const attempt=data.get(key(p)).plans[0].steps[2].attempts[0];
  assert.equal(attempt.state,'review');
  assert.equal(attempt.appended,true);
  assert.equal(attempt.delivery,writes[0][2]);
});

test('typed command input stays in the preview and only an explicitly approved revision reaches the launcher',async t=>{
  const {send,boot,current,approvals,launches,data,read}=fixture(t);
  const command=newStep('Build','command',[],'Check expected output');
  command.commandId='a'.repeat(64);command.commandName='Build';
  command.spec={...spec(command),inputs:[{name:'note',type:'text',value:'one & two'}]};
  const second=newStep('Confirm','manual',[],'Review');
  second.spec={...spec(second),inputs:[{name:'scope',type:'text'}]};
  data.set(key(p),{project:p.id,current:'plan',revision:1,plans:[{...plan(),steps:[command,second]}]});
  boot();
  assert.match((await send('run')).notice,/Missing input/);
  assert.deepEqual(approvals,[]);
  second.spec.inputs[0].value='scope';
  current.approve=false;
  await send('run');
  assert.match(approvals.at(-1).opts.detail,/one & two/);
  assert.equal(launches.length,0);
  current.approve=true;
  await send('run');
  assert.deepEqual(launches,[[command.commandId]]);
  assert.equal(read().plan.steps[0].status,'running');
});
