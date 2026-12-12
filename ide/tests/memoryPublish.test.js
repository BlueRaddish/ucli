'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {createPublish}=require('../extension/publish');
const hash=text=>createHash('sha256').update(text).digest('hex');

async function fixture(t){
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-publish-'));
  t.after(async()=>{
    assert.equal(path.dirname(home),path.resolve(os.tmpdir()));
    assert.match(path.basename(home),/^ucli-publish-[a-zA-Z0-9]+$/);
    await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  });
  const file=path.join(home,'para','1-Projects','synthetic','README.md');
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,'# Synthetic project\n');
  const p={id:'p',name:'Fixture',path:home};
  const note={id:'saved-1',text:'Local sample',updated:Date.UTC(2026,11,20),kind:'note',projectId:p.id};
  const assistant={items:[{...note,id:'reply',source:{paneId:'private'},text:'Private'},note]};
  const store=new Map([['ucli.assistant.v1',assistant]]);
  const state={store,p,file,note,assistant,home,approved:true,calls:[],drive:new Map(),project:p};
  const context={workspaceState:{get:(key,d)=>structuredClone(store.get(key)??d),keys:()=>[...store.keys()],
    async update(key,value){store.set(key,structuredClone(value));}},globalStorageUri:{scheme:'file',fsPath:path.join(home,'profile')}};
  const ui={async showQuickPick(rows,options){
    if(options.title==='Choose one PARA destination')return rows.find(row=>row.worklog===(state.worklog??false));
    assert.ok(!rows.some(row=>row.label==='Private'));state.rows=rows;return rows.at(-1);
  },async showOpenDialog(){return [{scheme:'file',fsPath:state.file}];},
  async showWarningMessage(title,options,button){
    assert.equal(options.modal,true);state.action=button;state.detail=options.detail;
    await state.onReview?.();
    return state.approved?button:undefined;
  },async showInformationMessage(message){state.notice=message;}};
  const vscode={window:ui,workspace:{isTrusted:true},env:{},Uri:{file:fsPath=>({scheme:'file',fsPath})}};
  async function invoke(...args){
    const [op,dest,file]=args;
    state.calls.push(op.startsWith('--')?op:'upload');
    if(op==='--prepare'){
      assert.equal(args.length,4);
      const raw=await fs.readFile(dest,'utf8');
      assert.doesNotMatch(raw,/tags: \[\]/);
      assert.ok(raw.includes('[[1-Projects/synthetic/README]]'));
      if(state.prepareFail)throw new Error('validator refused');
      state.prepared=args[3];
      await fs.writeFile(args[3],state.incomplete?'incomplete':raw,{flag:'wx'});
      return;
    }
    if(op==='--check'){
      assert.equal(args.length,3);
      const content=await fs.readFile(file,'utf8');
      if(!state.drive.has(dest)||state.missing)throw Object.assign(new Error('missing'),{stderr:'para-write: not on Drive: '+dest});
      if(state.drive.get(dest)!==content)throw Object.assign(new Error('different'),{stderr:'DIFFERS: '+dest});
      if(state.empty)return {stdout:''};
      return {stdout:'match: '+dest+' ('+Buffer.byteLength(content)+' bytes)\n'};
    }
    assert.equal(args.length,2);
    if(state.worklog)assert.match(dest,/^1-Projects\/synthetic\/sessions\/2026-12-20-ucli-[a-f0-9-]+\.md$/);
    else assert.match(dest,/^0-Inbox\/ucli-2026-12-20-[a-f0-9-]+\.md$/);
    const row=[...store.values()].find(v=>v.dest===dest);
    assert.equal(row.status,'unknown');
    assert.equal(row.pending,await fs.readFile(op,'utf8'));
    assert.ok(!state.drive.has(dest));
    state.drive.set(dest,row.pending);
    if(state.timeout)throw new Error('delivery response lost');
  }
  state.fresh=()=>createPublish(context,{project:()=>state.project},{vscode,home,invoke});
  state.publish=state.fresh();
  state.receipts=()=>[...store].filter(([key])=>key.includes('publication.v2')).map(([,row])=>row);
  return state;
}

test('local validation, partial coverage, cancellation and stale selections never dispatch',async t=>{
  const s=await fixture(t);
  s.prepareFail=true;await assert.rejects(s.publish(),/local preparation/);
  s.prepareFail=false;s.incomplete=true;await assert.rejects(s.publish(),/does not cover/);
  s.incomplete=false;s.approved=false;await s.publish();
  await assert.rejects(fs.stat(s.prepared),{code:'ENOENT'});
  s.approved=true;s.onReview=()=>{s.note.text='Revised during prompt';};
  await assert.rejects(s.publish(),/note changed/);
  s.onReview=()=>{s.project={...s.p,id:'switched'};};
  await assert.rejects(s.publish(),/trusted local/);
  assert.ok(s.calls.every(x=>x==='--prepare'));assert.deepEqual(s.receipts(),[]);
});
test('lost upload response is independently verified and a timestamp-only edit does not dispatch again',async t=>{
  const s=await fixture(t);
  s.timeout=true;
  await s.publish();
  assert.deepEqual(s.calls,['--prepare','upload','--check']);
  const [row]=s.receipts();
  assert.equal(row.status,'verified');assert.ok(!row.pending);
  assert.match(s.notice,/Verified Inbox/);
  s.note.updated+=86400000;
  await s.fresh()();
  assert.equal(s.action,'Verify only');
  assert.deepEqual(s.calls.slice(3),['--prepare','--check']);
  assert.equal(s.receipts()[0].dest,row.dest);
  assert.equal(await fs.readFile(s.file,'utf8'),'# Synthetic project\n');
});
test('incomplete Drive coverage and deleted notes recover by check only, never by resending',async t=>{
  const s=await fixture(t);
  s.missing=true;
  await assert.rejects(s.publish(),/coverage missing/);
  const [row]=s.receipts();
  assert.equal(row.status,'unknown');
  assert.match(row.pending,/Local sample/);
  s.assistant.items.pop();
  s.missing=false;s.empty=true;
  await assert.rejects(s.fresh()(),/uncertain/);
  s.empty=false;
  s.drive.set(row.dest,'different');
  await assert.rejects(s.publish(),/differs/);
  s.drive.set(row.dest,row.pending);
  await s.publish();
  assert.equal(s.receipts()[0].status,'verified');
  assert.ok(!s.receipts()[0].pending);
  assert.equal(s.calls.filter(x=>x==='upload').length,1);
  assert.equal(s.calls.filter(x=>x==='--check').length,4);
});
test('exclusive per-source reservation prevents concurrent submissions and repeated file captures',async t=>{
  const s=await fixture(t);
  s.note.source={type:'file',file:'src/a.txt',line:12};
  let arrived=0,go;
  const barrier=new Promise(r=>{go=r;});
  s.onReview=async()=>{if(++arrived===2)go();await barrier;};
  const outcome=await Promise.allSettled([s.publish(),s.fresh()()]);
  assert.equal(outcome.filter(r=>r.status==='fulfilled').length,1);
  assert.match(outcome.find(r=>r.status==='rejected').reason.message,/reserve/);
  s.onReview=undefined;s.note.id='second-capture';
  await s.publish();
  assert.equal(s.action,'Verify only');
  assert.equal(s.calls.filter(x=>x==='upload').length,1);
});
test('legacy exact-revision receipt is checked on its original destination',async t=>{
  const s=await fixture(t);
  const n=s.note;
  const text='---\ntype: inbox\ndate: 2026-12-20\n---\n\n# UCLI note\n\n[[1-Projects/synthetic/README]]\n\nLocal sample\n';
  const dest='0-Inbox/ucli-2026-12-20-a415ced2-cb3a-4e30-ac83-bb78e3498b08.md';
  s.store.set('ucli.publication.'+hash(JSON.stringify([s.p.id,n.id,n.updated,n.text])),
    {dest,hub:'synthetic/README.md',digest:hash(text),status:'unknown'});
  s.drive.set(dest,text);
  await s.publish();
  assert.equal(s.action,'Verify only');
  assert.deepEqual(s.calls,['--prepare','--check']);
});

test('worklog approval binds the original hub, source and destination through missing readback',async t=>{
  const s=await fixture(t);
  s.worklog=true;s.missing=true;
  await assert.rejects(s.publish(),/coverage missing/);
  const [row]=s.receipts();
  assert.equal(row.status,'unknown');
  assert.match(s.detail,/type: worklog/);
  assert.match(s.detail,/project: "synthetic"/);
  assert.match(s.detail,/Local sample/);
  assert.ok(s.detail.includes(row.dest));
  s.missing=false;s.worklog=false;s.note.updated+=86400000;
  await s.fresh()();
  assert.equal(s.receipts()[0].status,'verified');
  assert.equal(s.drive.size,1);
  assert.equal(s.calls.filter(c=>c==='upload').length,1);
  assert.match(s.notice,/Verified project worklog/);
  const key=[...s.store.keys()].find(k=>k.includes('publication.v2'));
  const receipt=s.store.get(key);
  s.store.set(key,{...receipt,hub:'other/README.md'});
  await assert.rejects(s.fresh()(),/Invalid publication record/);
});
