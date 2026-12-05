'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createWorkflows}=require('../extension/workflows');
const {createHandoff,artifact,textFile}=require('../extension/workflowHandoff');
const {patchTemplate,reconcile,key}=require('../extension/workflowCore');

async function fixture(t){
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-handoff-'));
  t.after(async()=>{
    assert.equal(path.dirname(base),path.resolve(os.tmpdir()));
    assert.match(path.basename(base),/^ucli-handoff-[a-zA-Z0-9]+$/);
    await fs.rm(base,{recursive:true,force:true,maxRetries:4});
  });
  const p={id:'folder',name:'Example',path:path.join(base,'work')};
  await fs.mkdir(p.path);
  const uri=name=>({scheme:'file',fsPath:path.join(p.path,name)});
  const ensure=q=>assert.equal(q,p);
  await fs.writeFile(uri('note.txt').fsPath,'hello');
  return {p,uri,ensure};
}
test('file evidence fingerprints saved bytes and rejects empty files, outside paths and metadata',async t=>{
  const {p,uri,ensure}=await fixture(t);
  assert.equal(await artifact(p,uri('note.txt'),ensure),
    'note.txt · 5 bytes · SHA-256 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  for(const [name,bytes,expected] of [['empty','',/empty/],['outside','text',/inside/],
    ['binary',Buffer.from([0xff,0xff]),/UTF-8/],['control','a\0b',/Control/],['large','x'.repeat(33000),/32 KiB/]]){
    const file=uri(name==='outside'?'../outside':name);
    await fs.writeFile(file.fsPath,bytes);
    await assert.rejects((name==='empty'?artifact:textFile)(p,file,ensure),expected);
  }
  await assert.rejects(textFile(p,uri('.git/config'),ensure),/inside/);
  await assert.rejects(textFile(p,{...uri('note.txt'),scheme:'https'},ensure),/local project/);
  const outside=path.dirname(p.path);
  await fs.symlink(outside,uri('link').fsPath,process.platform==='win32'?'junction':'dir');
  await assert.rejects(textFile(p,uri('link/outside'),ensure),/symbolic links/);
  await fs.unlink(uri('link').fsPath);
});
test('only approved text goes to the unchanged local conversation',async t=>{
  const {p,uri,ensure}=await fixture(t);
  let conversation='first',draft='existing',confirm;
  const appended=[];
  const ui={async showQuickPick(rows){return rows.filter(row=>['files','note'].includes(row.id));},
    async showOpenDialog(){return [uri('note.txt')];},
    async showInformationMessage(title,{detail},button){
      assert.ok(detail.includes('File · note.txt\nhello'));
      assert.ok(detail.includes('Note · Follow up'));
      return confirm(button);
    }};
  const h=createHandoff({ensure,vscode:{window:ui,env:{},Uri:{file:uri}},
    appendDraft:async(text,id)=>appended.push({text,id}),draft:()=>draft,conversation:()=>conversation,ask:async()=> 'Follow up'});
  confirm=()=>undefined;
  assert.equal(await h.prepare(p),false);
  confirm=button=>{conversation='second';return button;};
  await assert.rejects(h.prepare(p),/Destination changed/);
  confirm=button=>{draft='edited';return button;};
  await assert.rejects(h.prepare(p),/Destination changed/);
  assert.deepEqual(appended,[]);
  confirm=button=>button;
  assert.equal(await h.prepare(p),true);
  assert.deepEqual(appended,[{id:p.id,text:'Project · Example\n\nFollow up\n\nFile · note.txt\nhello\n\nNote · Follow up'}]);
});
test('a delivery receipt after an interruption returns to review without verifying or replaying',()=>{
  const steps=patchTemplate(),data={project:'p',plans:[{steps}]};
  const a={state:'starting',delivery:'receipt',owner:'old'};
  steps[3].attempts.push(a);
  assert.ok(reconcile(data,[],undefined,()=>false));
  assert.equal(a.state,'unknown');
  assert.ok(reconcile(data,[],undefined,id=>id==='receipt'));
  assert.equal(a.state,'review');
  assert.equal(a.appended,true);
  assert.equal(reconcile(data,[],undefined,()=>true),false);
});
test('real workflow message handler preserves skipped and failed attempts, budget and pause across restart',async t=>{
  const {p,uri}=await fixture(t);
  const storage=new Map();
  let view,receive,close,nextInput,approved=true;
  const panel={visible:true,onDidDispose(fn){close=fn;},onDidChangeViewState(){},dispose(){close();},
    webview:{asWebviewUri:()=>'',onDidReceiveMessage(fn){receive=fn;},postMessage(msg){view=msg;}}};
  const ui={createWebviewPanel:()=>panel,onDidCloseTerminal(){return {dispose(){}};},
    async showWarningMessage(title,opts,button){return approved?button:undefined;},
    async showInputBox({value}){return nextInput||value;},async showOpenDialog(){return [uri('note.txt')];}};
  const vscode={window:ui,env:{},workspace:{isTrusted:true},Uri:{joinPath:()=>'',file:uri},ViewColumn:{}};
  const context={subscriptions:[],workspaceState:{get:(k,d)=>storage.get(k)??d,async update(k,v){storage.set(k,structuredClone(v));}}};
  const boot=()=>createWorkflows(context,{vscode,project:()=>p,projects:{onChange(){}},activity:{list:()=>[]}}).home();
  boot();
  t.after(()=>close());
  const send=(action,index=0,revision=view.revision)=>receive({action,revision,projectId:p.id,planId:view.plan?.id,id:view.plan?.steps[index].id});
  await send('patches');
  assert.equal(view.plan.steps.length,6);
  assert.equal(view.plan.steps[0].name,'Define the change');
  await send('run',1);
  assert.match(view.notice,/blocked/);
  await send('run');
  nextInput='Waiting for a fixture';
  await send('skip');
  assert.equal(view.plan.steps[0].status,'skipped');
  assert.equal(view.plan.steps[1].status,'blocked');
  await send('pause');
  close();boot();
  assert.ok(view.plan.paused);
  assert.equal(view.plan.steps[0].attempts[0].proof,nextInput);
  await send('run');
  assert.match(view.notice,/blocked/);
  await send('pause');
  approved=false;await send('run');
  assert.equal(view.plan.steps[0].attempts.length,1);
  approved=true;await send('run');
  await send('artifact');
  assert.equal(view.plan.steps[0].status,'verified');
  assert.match(view.plan.steps[0].attempts[1].proof,/SHA-256/);
  assert.deepEqual(view.plan.steps.slice(1,3).map(s=>s.status),['ready','ready']);
  await send('pause',0,0);
  assert.match(view.notice,/changed/);
  nextInput='Separate run';await send('copy');
  assert.equal(view.plan.steps[0].attempts.length,0);
  for(let i=0;i<5;i++){
    await send('run');
    nextInput='Failed attempt '+i;await send('fail');
  }
  await send('run');
  assert.match(view.notice,/out of attempts/);
  assert.equal(view.plan.steps[0].retry,false);
  assert.equal(storage.get(key(p)).plans[1].steps[0].attempts.at(-1).state,'verified');
});
