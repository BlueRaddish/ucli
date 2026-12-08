'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const memory=require('../extension/memory');
const Module=require('node:module'),load=Module._load;
const ui={},workspace={isTrusted:true,textDocuments:[]};
const vscode={window:ui,workspace,env:{},Uri:{file:fsPath=>({scheme:'file',fsPath})},ProgressLocation:{Notification:1},
  Range:class{constructor(start,character,end,last){Object.assign(this,{start,character,end,last});}}};
Module._load=function(id,...rest){return id==='vscode'?vscode:load.call(this,id,...rest);};
const {search}=require('../extension/assistant-markdown');
Module._load=load;

async function fixture(t){
  const temp=await fs.realpath(os.tmpdir());
  const base=await fs.mkdtemp(path.join(temp,'ucli-memory-'));
  const vault=path.join(base,'vault');
  const root=path.join(vault,'1-Projects','demo');
  const owner={name:'Demo',id:'demo',path:root};
  t.after(async()=>{
    assert.equal(path.dirname(base),temp);
    assert.match(path.basename(base),/^ucli-memory-[a-zA-Z0-9]+$/);
    await fs.rm(base,{recursive:true,force:true,maxRetries:5});
  });
  const write=async(file,text)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);return file;};
  const hub=await write(path.join(root,'README.md'),
    '# Fixture\n[[2-Areas/docs/how|Open]]\n[Other](../../3-Resources/ref.md)\n[[../../../../private.md]]\n[[https://example.invalid]]\n');
  const session=await write(path.join(root,'sessions','session.md'),'Heading\r\n  SELECTED words  \r\nthird line\r\nlast');
  await write(path.join(root,'digests','day.txt'),'Digest selected');
  const link=await write(path.join(vault,'2-Areas','docs','how.md'),'Linked selected text');
  await write(path.join(vault,'3-Resources','ref.md'),'Not chosen');
  await write(path.join(root,'.hidden','private.md'),'selected');
  await write(path.join(root,'node_modules','test.md'),'selected');
  await write(path.join(root,'archive.bin'),'selected');
  await write(path.join(root,'large.md'),'x'.repeat(512*1024+1));
  const state={vault,root,owner,hub,session,link,write,active:owner,reads:[],added:[],picks:[]};
  workspace.textDocuments=[];
  workspace.openTextDocument=async uri=>({uri,lineAt:()=>({text:'  SELECTED words  '})});
  ui.showQuickPick=async(rows,opts)=>{
    const next=state.picks.shift();
    if(next===undefined)return;
    const row=rows.find(r=>typeof r==='string'?r===next:r.label===next||r.kind===next);
    assert.ok(row,'Missing choice '+next+' in '+opts.title);
    return opts.canPickMany?[row]:row;
  };
  ui.showInputBox=async()=>'selected';
  ui.showOpenDialog=async opts=>[vscode.Uri.file(opts.canSelectMany?state.chosen||session:hub)];
  ui.showTextDocument=async(doc,options)=>{state.opened={doc,options};};
  ui.withProgress=async(_options,run)=>run({report:info=>state.reads.push(info.message)},{isCancellationRequested:false});
  const attach=async(text,id,verify)=>{
    await state.confirm?.();await verify();state.added.push({text,id});
  };
  state.run=async(...picks)=>{state.picks=picks;return search(owner,attach,()=>state.active,{vault});};
  return state;
}
test('scoped text search finds sessions and digest files, reports skipped entries and preserves CRLF and whitespace',async t=>{
  const s=await fixture(t);
  const list=await memory.enumerate(s.root);
  assert.equal(list.files.length,4);
  const result=await memory.search(list.files,'sElEcTeD');
  assert.equal(result.skipped,1);
  assert.equal(result.read,3);
  assert.deepEqual(result.hits.map(h=>h.kind).sort(),['Digest','Session']);
  const row=result.hits.find(h=>h.kind==='Session');
  const selection=await memory.excerpt(row,3);
  assert.equal(selection.text,'  SELECTED words  \r\nthird line\r\nlast');
  assert.equal(selection.end,4);
  assert.equal((await memory.enumerate(s.root,'Digest')).files.length,1);
  assert.ok((await memory.search(list.files,'test',{stop:()=>true})).cancelled);
  await assert.rejects(memory.search(list.files,'  '),/characters/);
  await s.write(s.session,'changed since search');
  await assert.rejects(memory.excerpt(row,1),/changed/);
});
test('bounded search reports truncation and refuses linked paths outside the selected root',async t=>{
  const s=await fixture(t);
  await s.write(s.session,'match\n'.repeat(210));
  const listing=await memory.enumerate(s.root,'Session');
  const result=await memory.search(listing.files,'match');
  assert.equal(result.hits.length,200);
  assert.ok(result.limited);
  await assert.rejects(memory.snapshot(s.root,s.link),/inside/);
  const shortcut=path.join(s.root,'shortcut');
  await fs.symlink(path.dirname(s.link),shortcut,process.platform==='win32'?'junction':'dir');
  await assert.rejects(memory.snapshot(s.root,path.join(shortcut,'how.md')),/symbolic/);
  await fs.unlink(shortcut);
  const links=memory.linked(s.vault,s.hub,await fs.readFile(s.hub,'utf8'));
  assert.deepEqual(links.map(x=>x.name.replaceAll('\\','/')),['2-Areas/docs/how.md','3-Resources/ref.md']);
});
test('search opens the exact source line and only attaches a reviewed excerpt from selected files',async t=>{
  const s=await fixture(t);
  await s.run('Current project','Session notes','Session','Open original file');
  assert.equal(s.opened.doc.uri.fsPath,s.session);
  assert.equal(s.opened.options.selection.start,1);
  assert.equal(s.added.length,0);
  await s.run('Current project','All notes','Session','Preview excerpt…','One line');
  assert.deepEqual(s.added,[{text:'demo/sessions/session.md · lines 2–2\n  SELECTED words  ',id:'demo'}]);
  s.reads=[];
  await s.run('para','Linked',path.join('2-Areas','docs','how.md'),'Linked','Preview excerpt…','One line');
  assert.equal(s.reads.length,1);
  assert.equal(s.added[1].text,'vault/2-Areas/docs/how.md · lines 1–1\nLinked selected text');
});
test('cancellation, unsaved documents, changed projects and stale results prevent attachment',async t=>{
  const s=await fixture(t);
  const flow=['Current project','Session notes','Session','Preview excerpt…','One line'];
  await s.run(...flow.slice(0,4));
  workspace.textDocuments=[{uri:vscode.Uri.file(s.session),isDirty:true}];
  await assert.rejects(s.run(...flow),/original changed/);
  workspace.textDocuments=[];
  s.confirm=()=>{s.active={...s.owner,id:'other'};};
  await assert.rejects(s.run(...flow),/trusted local/);
  s.active=s.owner;
  s.confirm=()=>s.write(s.session,'changed selected line');
  await assert.rejects(s.run(...flow),/original changed/);
  assert.equal(s.added.length,0);
});
test('explicit file selection reads only chosen notes and enforces the original folder',async t=>{
  const s=await fixture(t);
  await s.run('Current project','Files','Session','Preview excerpt…','One line');
  assert.deepEqual(s.reads,[path.join('sessions','session.md')]);
  s.chosen=s.link;
  await assert.rejects(s.run('Current project','Files'),/inside/);
  const digest=await memory.enumerate(path.join(s.root,'digests'),'Digest');
  assert.equal(digest.files.length,1);
});
