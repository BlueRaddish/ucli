'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createDesktop,syntax}=require('../extension/desktop');

async function fixture(t,kind='diagnostics'){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-tools-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const filename=path.join(root,'example.js');
  const text='throw Error("Never executed");';
  await fs.writeFile(filename,text);
  const p={id:'selected',path:root},doc={uri:{scheme:'file',fsPath:filename},version:2,getText:()=>text};
  let project=p;
  const workspace={isTrusted:true,textDocuments:[doc],getWorkspaceFolder:()=>({uri:{fsPath:root}}),onDidCloseTextDocument(){}};
  const ui={showWarningMessage:async(m,d,action)=>action,showQuickPick:async(rows,options)=>
    options.title==='Register a desktop tool'?rows.find(r=>r.id===kind):rows[0]};
  const service=createDesktop({subscriptions:[]},{project:()=>project},{
    window:ui,workspace,env:{},languages:{getDiagnostics:()=>[{severity:0},{severity:1},{severity:3}]},
    QuickPickItemKind:{Separator:1}});
  const id=await service.show();
  return {ui,workspace,doc,service,id,change:()=>{project={...p,id:'another'};}};
}
test('one file registration exposes counts only and requires a new review after every use',async t=>{
  const {service,id,ui}=await fixture(t);
  assert.ok(id);
  assert.equal(JSON.stringify(service.list()).includes('example.js'),false);
  assert.deepEqual((await service.run(id)).value,{warnings:1,errors:1,total:3});
  ui.showWarningMessage=async()=>undefined;
  await assert.rejects(service.run(id),/declined/);
  service.stop();
  await assert.rejects(service.run(id),/Register/);
});
test('project change, file edit, disconnect and revocation during review discard the result',async t=>{
  for(const failure of ['project','edit','disconnect','revoke','trust']){
    const {ui,doc,service,id,change,workspace}=await fixture(t);
    let connected=true;
    ui.showWarningMessage=async()=>{
      if(failure==='project')change();
      if(failure==='edit')doc.version++;
      if(failure==='disconnect')connected=false;
      if(failure==='revoke')service.stop();
      if(failure==='trust')workspace.isTrusted=false;
      return 'Run once';
    };
    await assert.rejects(service.run(id,()=>connected,true),/unavailable/);
  }
});
test('metadata reports saved bytes and modification time and does not read text',async t=>{
  const {service,id,doc}=await fixture(t,'metadata');
  doc.getText=()=>assert.fail('no text');
  const value=(await service.run(id)).value;
  assert.equal(value.bytes,Buffer.byteLength('throw Error("Never executed");'));
  assert.ok(Number.isFinite(Date.parse(value.modified)));
  doc.isClosed=true;
  assert.deepEqual(service.list(),[]);
});
test('Node CLI checks syntax via stdin without executing source or returning source lines',async()=>{
  const c=new AbortController();
  const check=(text,module=false)=>syntax(text,module,c.signal,process.execPath);
  assert.deepEqual(await check('throw Error("Never executed");'),{syntax:'valid'});
  assert.deepEqual(await check('export default 42',true),{syntax:'valid'});
  assert.deepEqual(await check('const a=1;\nconst privateLabel=;'),{syntax:'invalid',line:2});
  assert.throws(()=>check('x'.repeat(262145)),/256/);
  const pending=check('42');
  c.abort();
  await assert.rejects(pending,/stopped|interrupted/);
});

const portable=require('../extension/desktopRequest');
test('portable requests wait for a live matching grant and a reviewed non-overwriting receipt',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-portable-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const p={id:'project-'+'a'.repeat(24),path:root};
  const source=path.join(root,'ask.json'),dest=path.join(root,'answer.json');
  const r=await portable.create(source,p.id,'diagnostics','app.js');
  assert.equal(portable.pending(r,r.expires),false);
  assert.equal(portable.pending(r,r.created-1),false);
  await assert.rejects(portable.create(source,p.id,'diagnostics','app.js'),/EEXIST/);
  await assert.rejects(portable.create(source,p.id,'metadata','../app.js'),/Invalid/);
  const g={id:'grant',kind:'diagnostics',file:path.join(root,'app.js'),p,doc:{version:4}};
  const grants=new Map(),receipts=new Map(),context={workspaceState:{
    get:(key,fallback)=>receipts.get(key)||fallback,update:async(key,value)=>receipts.set(key,value)}};
  let count=0;
  const ui={showOpenDialog:async()=>[{scheme:'file',fsPath:source}],showSaveDialog:async()=>({scheme:'file',fsPath:dest}),
    showWarningMessage:async(_,options,action)=>action};
  const review=portable.createConnector({context,ui,project:()=>p,grants,validGrant:()=>true,
    run:async(id,valid)=>{assert.equal(id,g.id);assert(valid());count++;return {version:4,value:{total:3}};}});
  await assert.rejects(review(),/Waiting/);
  grants.set(g.id,g);
  ui.showWarningMessage=async()=>{grants.clear();return 'Review';};
  await assert.rejects(review(),/revoked/);
  assert.equal(count,0);
  grants.set(g.id,g);
  ui.showWarningMessage=async(_,options,action)=>action;
  assert.equal(await review(),r.id);
  await assert.rejects(review(),/already reviewed/);
  assert.equal(count,1);
  assert.deepEqual((await portable.inspect(r,dest)).value,{total:3});
  await assert.rejects(portable.inspect({...r,file:'other.js'},dest),/match/);
});
