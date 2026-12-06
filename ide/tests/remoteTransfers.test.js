'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const Module=require('node:module'),load=Module._load;
const ui={onDidCloseTerminal(){}};
const vscode={window:ui,workspace:{isTrusted:true},commands:{},Uri:{file:fsPath=>({scheme:'file',fsPath})}};
Module._load=function(id,...rest){return id==='vscode'?vscode:load.call(this,id,...rest);};
const {createRemote}=require('../extension/remote');
Module._load=load;

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-transfer-'));
  t.after(async()=>{
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert.match(path.basename(root),/^ucli-transfer-[a-zA-Z0-9]+$/);
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  const p={name:'Demo',id:'project',path:path.join(root,'project')};
  await fs.mkdir(p.path);
  const state={p,draft:'draft',target:'thread',yes:true,docs:[],added:[],open:[],storage:new Map()};
  const uri=name=>vscode.Uri.file(path.join(root,name));
  const out=uri('export.json'),incoming=uri('incoming.json'),file=uri('project/source.patch');
  Object.assign(state,{out,incoming,file,uri});
  ui.showQuickPick=async rows=>rows[typeof rows[0]==='string'?state.mode:state.answer];
  ui.showOpenDialog=async()=>[state.open.shift()];
  ui.showSaveDialog=async()=>out;
  ui.showWarningMessage=async(title,opts,button)=>{
    state.detail=opts.detail;
    if(state.duringReview)await state.duringReview();
    return state.yes?button:undefined;
  };
  ui.showInformationMessage=async()=>{};
  vscode.workspace.openTextDocument=async doc=>{
    state.docs.push(doc);return {uri:'snapshot-'+state.docs.length};
  };
  vscode.commands.executeCommand=async(...args)=>{state.command=args;};
  const remote=createRemote({subscriptions:[],workspaceState:{
    get:(key,def)=>state.storage.get(key)??def,update:async(key,value)=>state.storage.set(key,value)}},{
    project:()=>p,draft:()=>state.draft,conversation:()=>state.target,
    imported:id=>state.added.some(x=>x.id===id),
    appendDraft:async(text,pid,id)=>{state.added.push({text,pid,id});state.draft+='\n\n'+text;}
  });
  state.run=async(mode,...open)=>{state.mode=mode;state.open=open;return remote.transfer();};
  state.reply=async text=>{
    const original=JSON.parse(await fs.readFile(out.fsPath,'utf8'));
    const value={format:'ucli-handoff',version:1,id:randomUUID(),parentId:original.id,project:p.name,
      mode:'revise',created:new Date().toISOString(),text};
    await fs.writeFile(incoming.fsPath,JSON.stringify(value));
    return {original,value};
  };
  return state;
}
test('offline draft revisions detect simultaneous edits and permit separate comparison without appending',async t=>{
  const s=await fixture(t);
  await s.run(0);
  const {original,value}=await s.reply('changed elsewhere');
  assert.equal(original.text,'draft');
  assert.ok(!JSON.stringify([...s.storage.values()]).includes('"draft"'));
  s.draft='changed locally';
  await s.run(3,s.incoming);
  assert.match(s.detail,/Conflict/);
  assert.equal(s.command[0],'vscode.diff');
  assert.deepEqual(s.docs.map(d=>d.content),['changed locally','changed elsewhere']);
  assert.ok(s.docs.every(d=>d.language==='plaintext'));
  assert.equal(s.added.length,0);
  s.yes=false;
  await s.run(1,s.incoming);
  assert.equal(s.added.length,0);
  s.yes=true;
  await s.run(1,s.incoming);
  assert.equal(s.draft,'changed locally\n\nchanged elsewhere');
  assert.equal(s.added[0].id,value.id);
  await assert.rejects(s.run(1,s.incoming),/already/);
  await assert.rejects(s.run(0),{code:'EEXIST'});
  assert.deepEqual(JSON.parse(await fs.readFile(s.out.fsPath,'utf8')),original);
});
test('patch export, revised patch diff and cancellation keep local and incoming files untouched',async t=>{
  const s=await fixture(t);
  const initial='--- a/x\n+++ b/x\n@@\n+hello\n';
  await fs.writeFile(s.file.fsPath,initial);
  await s.run(2,s.file);
  const {original,value}=await s.reply(initial+'+world\n');
  assert.equal(original.artifact.name,'source.patch');
  assert.match(original.artifact.sha256,/^[a-f0-9]{64}$/);
  await s.run(3,s.incoming,s.file);
  assert.match(s.detail,/unchanged since export/);
  const local=initial+'+local\n';
  await fs.writeFile(s.file.fsPath,local);
  await s.run(3,s.incoming,s.file);
  assert.match(s.detail,/Conflict/);
  assert.deepEqual(s.docs.slice(-2).map(d=>d.content),[local,value.text]);
  assert.equal(await fs.readFile(s.file.fsPath,'utf8'),local);
  assert.deepEqual(JSON.parse(await fs.readFile(s.incoming.fsPath,'utf8')),value);
  assert.equal(s.added.length,0);
  const other=s.uri('project/other.txt');await fs.writeFile(other.fsPath,'wrong');
  await assert.rejects(s.run(3,s.incoming,other),/original exported/);
});
test('invalid sources and changes during export fail without creating a transfer',async t=>{
  const s=await fixture(t);
  const outside=s.uri('outside.txt');
  await fs.writeFile(outside.fsPath,'other');
  await assert.rejects(s.run(2,outside),/this project/);
  await fs.writeFile(s.file.fsPath,Buffer.from([0xff]));
  await assert.rejects(s.run(2,s.file),/UTF-8/);
  await fs.writeFile(s.file.fsPath,'change');
  s.duringReview=async()=>fs.writeFile(s.file.fsPath,'changed');
  await assert.rejects(s.run(2,s.file),/File changed/);
  s.duringReview=async()=>{s.target='other';};
  await assert.rejects(s.run(0),/Draft changed/);
  await assert.rejects(fs.stat(s.out.fsPath),{code:'ENOENT'});
  assert.equal(s.storage.size,0);
});
test('a second desktop can return a linked revision without sending or auto-applying it',async t=>{
  const origin=await fixture(t);
  await origin.run(0);
  const original=JSON.parse(await fs.readFile(origin.out.fsPath,'utf8'));
  const other=await fixture(t);
  other.answer=1;
  other.draft='Second desktop revision';
  await other.run(4,origin.out);
  const response=JSON.parse(await fs.readFile(other.out.fsPath,'utf8'));
  assert.equal(response.mode,'revise');
  assert.equal(response.parentId,original.id);
  assert.equal(response.text,other.draft);
  assert.notEqual(response.id,original.id);
  assert.equal(origin.draft,'draft');
  assert.equal(other.added.length,0);
});
test('artifact changes during comparison invalidate the snapshot',async t=>{
  const s=await fixture(t);
  await fs.writeFile(s.file.fsPath,'original');
  await s.run(2,s.file);
  await s.reply('changed');
  s.duringReview=async()=>fs.writeFile(s.file.fsPath,'local edits');
  await assert.rejects(s.run(3,s.incoming,s.file),/File changed/);
  assert.equal(s.docs.length,0);
});
