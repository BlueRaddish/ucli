'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile);
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createTrees,patchChoices}=require('../extension/workflowTrees');
const {createHandoff}=require('../extension/workflowHandoff');
const {patchTemplate,recordEvidence,status}=require('../extension/workflowCore');

async function setup(t){
  const sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-worktree-'));
  const base=await fs.realpath(sandbox);
  const root=path.join(base,'example project');
  const p={name:'Example',id:'example',path:root};
  const env={...process.env};
  t.after(async()=>{
    for(const key of Object.keys(process.env))if(!Object.hasOwn(env,key))delete process.env[key];
    Object.assign(process.env,env);
    assert.equal(path.dirname(sandbox),path.resolve(os.tmpdir()));
    assert.match(path.basename(sandbox),/^ucli-worktree-[a-zA-Z0-9]+$/);
    await fs.rm(sandbox,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  for(const key of Object.keys(process.env))if(/^GIT_/i.test(key))delete process.env[key];
  Object.assign(process.env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(base,'config'),GIT_TERMINAL_PROMPT:'0',HOME:base});
  const git=async(cwd,...args)=>(await run('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null',...args],{cwd,windowsHide:true,timeout:15000})).stdout.trimEnd();
  await fs.mkdir(root);
  await git(root,'init','-b','main');
  await git(root,'config','core.autocrlf','false');
  await fs.writeFile(path.join(root,'.gitignore'),'ignored.log\n');
  await fs.writeFile(path.join(root,'hello.txt'),'base\n');
  await git(root,'add','.');
  await git(root,'commit','-m','base');
  const ensure=q=>assert.equal(q,p);
  const storage=new Map();
  const state={allow:true,dialogs:[],workspaceFolders:[]};
  const context={workspaceState:{get:(key,fallback)=>structuredClone(storage.get(key)??fallback),
    async update(key,value){storage.set(key,structuredClone(value));}}};
  const ui={
    async showQuickPick(rows){
      if(rows[0]==='HEAD')return 'refs/heads/main';
      if(typeof rows[0]==='string'){
        assert.ok(rows[state.action]);return rows[state.action];
      }
      if(state.action===undefined)return rows[0];
      const tree=rows.find(row=>row.label==='ucli/'+state.name);
      assert.ok(tree);return tree;
    },
    async showInputBox(){return state.name;},
    async showWarningMessage(title,options,button){
      assert.equal(options.modal,true);state.dialogs.push({title,...options});
      if(state.onConfirm)await state.onConfirm();
      return state.allow?button:undefined;
    },
    async showInformationMessage(){},
    async showTextDocument(doc){state.preview=doc;}
  };
  const vscode={window:ui,Uri:{file:fsPath=>({scheme:'file',fsPath})},workspace:{
    workspaceFolders:state.workspaceFolders,openTextDocument:async doc=>doc,
    updateWorkspaceFolders(index,count,folder){state.workspaceFolders.splice(index,count,folder);return true;}
  }};
  const trees=createTrees(context,ensure,vscode);
  async function invoke(name,action){
    Object.assign(state,{name,action});
    await trees(p);
    return path.join(base,'example project-ucli-'+name);
  }
  async function change(folder,file,text){
    await fs.writeFile(path.join(folder,file),text);
    await git(folder,'add',file);
    await git(folder,'commit','-m','fixture change');
  }
  return {invoke,state,git,root,p,change,ensure};
}
test('worktree creation pins its base and protects uncommitted state, open roots and unmerged commits',async t=>{
  const {invoke,state,git,root,change}=await setup(t);
  const head=await git(root,'rev-parse','HEAD');
  await fs.writeFile(path.join(root,'hello.txt'),'unsaved local edit\n');
  state.allow=false;
  const dest=await invoke('review');
  await assert.rejects(fs.stat(dest),{code:'ENOENT'});
  assert.ok(state.dialogs.at(-1).detail.includes(head));
  state.allow=true;
  await invoke('review');
  assert.equal(await git(dest,'rev-parse','HEAD'),head);
  assert.equal(await git(dest,'branch','--show-current'),'ucli/review');
  assert.equal(await fs.readFile(path.join(dest,'hello.txt'),'utf8'),'base\n');
  await assert.rejects(invoke('review'),/already exists/);
  await invoke('review',3);
  assert.equal(state.workspaceFolders[0].uri.fsPath,dest);
  await assert.rejects(invoke('review',2),/is open/);
  state.workspaceFolders.length=0;
  for(const file of ['scratch.txt','ignored.log','hello.txt']){
    await fs.writeFile(path.join(dest,file),'keep\n');
    await assert.rejects(invoke('review',2),/local, ignored or untracked/);
    assert.equal(await fs.readFile(path.join(dest,file),'utf8'),'keep\n');
    if(file==='hello.txt')await git(dest,'restore','hello.txt');
    else await fs.unlink(path.join(dest,file));
  }
  await git(dest,'update-index','--assume-unchanged','hello.txt');
  await assert.rejects(invoke('review',2),/hide local edits/);
  await git(dest,'update-index','--no-assume-unchanged','hello.txt');
  await change(dest,'test.txt','new committed line\n');
  await invoke('review',0);
  assert.equal(state.preview.language,'diff');
  assert.match(state.preview.content,/\+new committed line/);
  await assert.rejects(invoke('review',2),/merge this branch/);
  await git(root,'merge','--ff-only','ucli/review');
  state.onConfirm=()=>fs.writeFile(path.join(dest,'late.txt'),'arrived after preview');
  await assert.rejects(invoke('review',2),/local, ignored or untracked/);
  state.onConfirm=undefined;
  await fs.unlink(path.join(dest,'late.txt'));
  await invoke('review',2);
  await assert.rejects(fs.stat(dest),{code:'ENOENT'});
  assert.equal(await git(root,'rev-parse','HEAD'),await git(root,'rev-parse','ucli/review'));
  assert.equal(await fs.readFile(path.join(root,'hello.txt'),'utf8'),'unsaved local edit\n');
});
test('two committed patches reach one reviewed draft, only after both outputs verify',async t=>{
  const {invoke,root,change,p,ensure}=await setup(t);
  const code=await invoke('code'),tests=await invoke('tests');
  await change(code,'calc.js','return 42\n');
  await change(tests,'check.js','assert.equal(value,42)\n');
  await fs.writeFile(path.join(code,'calc.js'),'uncommitted draft\n');
  const plan={name:'Patch review',steps:patchTemplate()};
  const [input,left,right,review]=plan.steps;
  const verify=(step,success,note)=>{
    step.attempts.push({state:'review'});
    recordEvidence(plan,step,success,note);
  };
  verify(input,true,'Shared base');
  verify(left,true,'Code passed');
  verify(right,false,'Test failed');
  assert.equal(status(plan,review),'blocked');
  verify(right,true,'Test fixed');
  assert.equal(status(plan,review),'ready');
  const sent=[],receipts=new Set();
  const ui={async showQuickPick(rows){
    return rows[0].id==='files'?rows.filter(x=>x.id==='patches'):rows;
  },async showInformationMessage(title,options,action){
    assert.match(options.detail,/return 42/);
    assert.match(options.detail,/assert.equal\(value,42\)/);
    assert.doesNotMatch(options.detail,/uncommitted draft/);
    return action;
  },async showWarningMessage(title,options,action){return action;}};
  const handoff=createHandoff({vscode:{window:ui,env:{}},ensure,draft:()=>'',conversation:()=>'chat',imported:id=>receipts.has(id),
    appendDraft:async(text,id,receipt)=>{assert.equal(id,p.id);receipts.add(receipt);sent.push(text);}});
  for(let i=0;i<2;i++){
    const a={state:'starting'};review.attempts.push(a);
    assert.ok(await handoff.prepare(p,plan,review,a,async()=>assert.ok(a.delivery)));
    a.state='review';
    recordEvidence(plan,review,i===1,i===0?'Need another look':'Verified');
  }
  assert.equal(sent.length,1);
  assert.match(sent[0],/Code passed/);
  assert.match(sent[0],/Test fixed/);
  assert.equal(left.attempts.length,1);
  assert.equal(review.attempts.at(-1).reused,true);
  const selected=await patchChoices(p,ensure);
  await change(root,'new.txt','base moved\n');
  await assert.rejects(selected[0].read(),/worktree changed/);
});
