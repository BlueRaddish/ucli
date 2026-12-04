'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const Module=require('node:module'),load=Module._load;
const ui={onDidCloseTerminal(){}};
Module._load=function(id,...rest){
  if(id==='vscode')return {window:ui,workspace:{isTrusted:true}};
  return load.call(this,id,...rest);
};
const {decode}=require('../extension/history'),{createRemote}=require('../extension/remote');
Module._load=load;
test('selected transcript excludes tool records and rejects cross-project data',()=>{
  const read=lines=>decode(lines.map(line=>JSON.stringify(line)).join('\n'),{mtime:new Date(0)});
  const meta=cwd=>({type:'session_meta',payload:{id:'abc',cwd}});
  const response={type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'ok'},{type:'tool',text:'unselected'}]}};
  const first=meta('A');
  assert.equal(read([first,response])[0].messages[0].text,'ok');
  assert.throws(()=>read([first,response,meta('B')]),/multiple folders/);
  assert.throws(()=>read([first,response,{type:'assistant',sessionId:'xyz',cwd:'A'}]),/Mixed/);
  assert.equal(read([{sessions:[{directory:'A',session_id:'abc',kind:'Claude'},{directory:'A'}]}]).length,1);
});
test('file reply is bound to the reviewed conversation, even when drafts are identical',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ucli-transfer-'));
  const file=path.join(dir,'reply.json');
  t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(dir);});
  const id='e4a6043b-0248-463e-9c06-db7e0c634067';
  const value={format:'ucli-handoff',version:1,id,project:'demo',text:'test reply',created:new Date(0).toISOString(),mode:'reply',parentId:'89172da0-86ee-4d2b-95bb-cee4d310334e'};
  fs.writeFileSync(file,JSON.stringify(value));
  const seen=new Set();
  let conversation='a';
  const remote=createRemote({subscriptions:[],workspaceState:{get:()=>[]}},{
    project:()=>({name:'demo',id:'project',path:dir}),draft:()=>'same',conversation:()=>conversation,
    imported:n=>seen.has(n),appendDraft:async(text,project,receipt)=>{
      assert.equal(text,'test reply');assert.equal(project,'project');seen.add(receipt);
    }});
  ui.showQuickPick=async rows=>rows[1];
  ui.showOpenDialog=async()=>[{scheme:'file',fsPath:file}];
  ui.showWarningMessage=async()=>{conversation='b';return 'Append';};
  await assert.rejects(remote.transfer(),/Draft changed/);
  assert.equal(seen.size,0);
  ui.showWarningMessage=async()=>undefined;
  await remote.transfer();assert.equal(seen.size,0);
  ui.showWarningMessage=async(_,options)=>{assert.match(options.detail,/Claimed original/);return 'Append';};
  await remote.transfer();assert.ok(seen.has(id));
  await assert.rejects(remote.transfer(),/already/);
  fs.writeFileSync(file,JSON.stringify({...value,parentId:'bad'}));
  await assert.rejects(remote.transfer(),/Invalid original/);
});
