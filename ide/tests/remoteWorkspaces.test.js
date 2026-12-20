'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createWorkspaces}=require('../extension/remoteWorkspaces');
const transport=require('../extension/remoteTransport');
function fake(){
  const p={name:'Demo',path:'/work/demo',id:'p'};
  const other={name:'Other',path:'/work/other',id:'other'};
  const storage=new Map(),terminals=[],reads=[],streams=[],tabs=[],panes=[];
  const state={p,other,active:p,storage,terminals,reads,streams,tabs,panes,decisions:[],inputs:[],yes:true};
  const context={subscriptions:[],workspaceState:{get:(k,d)=>storage.get(k)??d,async update(k,v){storage.set(k,v);}}};
  const ui={terminals,tabGroups:{all:[{tabs}],onDidChangeTabs(fn){state.tabChange=fn;return {dispose(){}};}},
    onDidCloseTerminal(fn){state.terminalClosed=fn;return {dispose(){}};},
    async showQuickPick(rows){
      state.last=rows;
      const pick=state.decisions.shift();
      if(!pick)return;
      if(typeof pick==='function')return pick(rows);
      const match=rows.find(row=>row.kind===pick||row===pick||row.label===pick);
      assert.ok(match,'missing '+pick);
      return match;
    },
    async showInputBox(){return state.inputs.shift();},
    async showWarningMessage(title,options,button){
      assert.equal(options.modal,true);state.modal=options.detail;
      if(state.onPrompt)state.onPrompt();
      return state.yes?button:undefined;
    },
    createTerminal(options){
      const t={options,count:0,show(){this.count++;},dispose(){state.terminalClosed(this);}};
      terminals.push(t);return t;
    },
    async showInformationMessage(title,options){state.display=options?.detail;return state.choices?.shift();},
    async showTextDocument(doc,options){
      assert.equal(options.preview,false);
      assert.equal(doc.isClosed,false);
      state.doc=doc;
      state.onShow?.(doc);
    }
  };
  const vscode={env:{},window:ui,ViewColumn:{Active:1},workspace:{
    onDidCloseTextDocument(fn){state.closeDoc=doc=>{doc.isClosed=true;fn(doc);};return {dispose(){}};},
    openTextDocument:async({language,content})=>({isUntitled:true,isClosed:false,languageId:language,content})}};
  const ssh={...transport,available:async()=>{if(state.unavailable)throw Error('offline');},readText:async(host,file,{signal})=>{
    reads.push({host,file});
    if(state.read)return state.read(signal);
    return state.values?.shift()||'read result';},
    forward:async(host,remote,local)=>{
      const stream={host,remote,local,url:'http://127.0.0.1:'+local+'/',close(){this.closed=true;}};
      streams.push(stream);return stream;
    }};
  const connect=createWorkspaces(context,{vscode,ssh,project:()=>state.active,ensure:q=>{if(q!==state.active)throw new Error('changed');},
    recordTerminal:(t,name,owned,id,project)=>{panes.push({t,name,owned,id,project});return id;},
    openWeb:async url=>{
      if(state.rejected)throw new Error('Browser unavailable');
      const tab={url};tabs.push(tab);return tab;
    }});
  state.run=async(decisions,inputs=[])=>{state.decisions=decisions;state.inputs=inputs;await connect();};
  state.dispose=()=>context.subscriptions.forEach(x=>x.dispose());
  return state;
}
test('saved host, file snapshots, terminals and focus stay with the original project',async()=>{
  const s=fake();
  await s.run(['workspace','save'],['test@demo']);
  assert.equal(s.terminals.length,0);
  assert.equal(s.reads.length,0);
  await s.run(['test@demo','snapshot'],['/srv/agent.log']);
  assert.deepEqual(s.reads,[{host:'test@demo',file:'/srv/agent.log'}]);
  assert.equal(s.doc.languageId,'plaintext');
  assert.equal(s.doc.content,'read result');
  s.yes=false;
  await s.run(['test@demo','agent']);
  assert.equal(s.panes.length,0);
  s.yes=true;
  await s.run(['test@demo','agent']);
  const pane=s.panes[0];
  assert.equal(pane.project,s.p);
  assert.equal(pane.t.options.shellArgs.at(-1),'test@demo');
  assert.ok(pane.t.options.isTransient);
  await s.run(['test@demo',pane.name,'Show terminal']);
  assert.equal(pane.t.count,2);
  assert.equal(s.panes.length,1);
  s.active=s.other;
  await s.run([]);
  assert.equal(s.last.some(row=>row.host==='test@demo'),false);
  s.active=s.p;
  await s.run([pane.name,'Disconnect…']);
  await s.run([]);
  assert.equal(s.last.some(row=>row.label===pane.name),false);
  await s.run(['test@demo','remove']);
  await s.run([]);
  assert.ok(s.last.some(row=>row.kind==='copy'&&row.host==='test@demo'));
  assert.ok(!s.last.some(row=>row.description==='Saved workspace'));
  s.closeDoc(s.doc);
  await s.run([]);
  assert.equal(s.last.some(row=>row.host==='test@demo'),false);
  s.dispose();
});
test('a host groups both kinds of terminal, its local copy and the precise preview route',async()=>{
  const s=fake();
  await s.run(['workspace','terminal'],['demo']);
  await s.run(['demo','agent']);
  await s.run(['demo','snapshot'],['/svc/log']);
  await s.run(['demo','tunnel'],['3000','5000']);
  await s.run(['workspace','terminal'],['other']);
  await s.run(['demo']);
  const open=s.last.filter(r=>r.host);
  assert.deepEqual(open.map(r=>r.label),['SSH · demo','SSH agent · demo','Local copy #1 · demo',
    '127.0.0.1:5000 → demo → 127.0.0.1:3000']);
  assert.equal(open[2].detail,'/svc/log');
  assert.equal(s.storage.size,0);
  s.terminals[0].exitStatus={code:255};
  s.terminalClosed(s.terminals[0]);
  await s.run([]);
  assert.match(s.last.find(r=>r.label==='demo').detail,/code 255 · remote task status unknown/);
  assert.equal(s.last.some(r=>r.label==='SSH · demo'),false);
  s.dispose();
});
test('same-path reads stay distinct, scoped and selectable offline without a new read',async()=>{
  const s=fake(),file='/a/notes.md';
  const body='[do not run](command:example) $(terminal) <script>foo</script>';
  s.values=[body,body,body,body];
  const docs=[];
  for(const [host,name] of [['demo',file],['demo',file],['demo','/b/notes.md'],['other',file]]){
    await s.run(['workspace','snapshot'],[host,name]);
    docs.push(s.doc);
  }
  assert.notEqual(docs[0],docs[1]);
  assert.equal(s.storage.size,0);
  s.unavailable=true;
  await s.run(['demo']);
  const rows=s.last.filter(r=>r.kind==='copy');
  assert.deepEqual(rows.map(r=>r.detail),[file,file,'/b/notes.md']);
  assert.match(rows[0].label,/Local copy #1 · demo/);
  assert.match(rows[0].description,/^Read .*\d/);
  assert.notEqual(rows[0].label,rows[1].label);
  assert.ok(rows.every(r=>!r.detail.includes('command:')));
  await s.run([rows[0].label]);
  assert.equal(s.doc,docs[0]);
  s.doc.content='Local edits';
  await s.run(['demo',rows[1].label]);
  assert.equal(s.doc,docs[1]);
  assert.equal(s.doc.content,body);
  await s.run([rows[0].label]);
  assert.equal(s.doc.content,'Local edits');
  s.active={...s.p,path:s.other.path};
  await s.run([]);
  assert.equal(s.last.some(r=>r.host),false);
  s.active=s.p;
  s.closeDoc({...docs[0]}); // Same text and metadata, distinct document.
  await s.run(['demo',rows[0].label]);
  assert.equal(s.doc,docs[0]);
  s.closeDoc(docs[0]);
  await s.run(['demo']);
  assert.deepEqual(s.last.filter(r=>r.kind==='copy').map(r=>r.label),[rows[1].label,rows[2].label]);
  assert.equal(s.reads.length,4);
  assert.equal(s.terminals.length,0);
  assert.equal(s.storage.size,0);
  s.dispose();
});
test('closed copies, lost focus and failed views never target a replacement or fetch again',async()=>{
  const s=fake();
  const read=()=>s.run(['workspace','snapshot'],['demo','/a']);
  await read();
  const original=s.doc;
  await read();
  const replacement=s.doc;
  await assert.rejects(s.run(['demo',rows=>{
    s.closeDoc(original);
    return rows.find(r=>r.kind==='copy');
  }]),/copy closed/);
  assert.equal(s.doc,replacement);
  await assert.rejects(s.run([rows=>{
    s.active=s.other;
    return rows.find(r=>r.kind==='copy');
  }]),/changed/);
  s.active=s.p;
  replacement.languageId='javascript';
  await s.run([]);
  assert.equal(s.last.some(r=>r.kind==='copy'),false);
  s.onShow=doc=>s.closeDoc(doc);
  await assert.rejects(read(),/copy closed/);
  await s.run([]);
  assert.equal(s.last.some(r=>r.kind==='copy'),false);
  assert.match(s.last.find(r=>r.host==='demo').detail,/SFTP read succeeded · local copy unavailable/);
  assert.equal(s.reads.length,3);
  s.dispose();
});
test('last operation is timestamped per host and failure leaves older copies usable',async()=>{
  const s=fake();
  await s.run(['workspace','snapshot'],['demo','/a']);
  const doc=s.doc;
  const last=()=>s.last.find(r=>r.kind==='workspace'&&r.host==='demo').detail;
  await s.run([]);
  assert.match(last(),/\d.* · SFTP read succeeded$/);
  s.read=()=>{throw Error('sensitive diagnostics');};
  await assert.rejects(s.run(['demo','snapshot'],['/b']),/sensitive/);
  await s.run([]);
  assert.match(last(),/\d.* · SFTP read failed$/);
  s.unavailable=true;
  await assert.rejects(s.run(['demo','snapshot']),/offline/);
  s.doc=null;
  await s.run(['copy']);
  assert.equal(s.doc,doc);
  assert.match(last(),/\d.* · System OpenSSH unavailable$/);
  assert.equal(s.reads.length,2);
  s.dispose();
});
test('project switch, cancellation and disposal while reading leave no editor association',async()=>{
  const s=fake();
  const read=()=>s.run(['workspace','snapshot'],['demo','/a']);
  s.yes=false;
  await read();
  assert.equal(s.reads.length,0);
  s.yes=true;
  s.read=()=>{s.active=s.other;return 'result';};
  await assert.rejects(read(),/changed/);
  assert.equal(s.doc,undefined);
  await s.run([]);
  assert.equal(s.last.some(r=>r.host),false);
  s.active=s.p;
  s.read=signal=>{s.dispose();assert.ok(signal.aborted);return 'result';};
  await assert.rejects(read(),/trusted local project/);
  assert.equal(s.doc,undefined);
});
test('preview owns its exact tab, closes on failure, cancellation or disposal, and never starts on project switch',async()=>{
  const s=fake();
  const args=['demo','3000','4901'];
  s.yes=false;await s.run(['tunnel'],[...args]);
  assert.equal(s.streams.length,0);
  s.yes=true;await s.run(['tunnel'],[...args]);
  assert.match(s.modal,/127.0.0.1:4901 → demo → 127.0.0.1:3000/);
  assert.equal(s.tabs[0].url,'http://127.0.0.1:4901/');
  s.tabChange({closed:[{url:s.tabs[0].url}]});assert.ok(!s.streams[0].closed);
  s.tabChange({closed:[s.tabs[0]]});assert.ok(s.streams[0].closed);
  s.rejected=true;await assert.rejects(s.run(['tunnel'],[...args]),/Browser unavailable/);
  assert.ok(s.streams[1].closed);
  s.rejected=false;await s.run(['tunnel'],[...args]);
  s.onPrompt=()=>{s.active=s.other;};
  await assert.rejects(s.run(['tunnel'],[...args]),/changed/);
  assert.equal(s.streams.length,3);
  s.dispose();assert.ok(s.streams[2].closed);
});

const {parseStatus,related}=require('../extension/workerStatus');
const when=Date.now();
const report={schema:'ucli-worker/v1',jobId:require('node:crypto').randomUUID(),mode:'local',
  state:'finished',heartbeatAt:new Date(when).toISOString(),staleAfterMs:30000,occurrence:1,total:1,nextAt:null,
  missed:0,maxTokens:0,maxTotalTokens:0,receipt:'run-0001/receipt.json',result:'run-0001/result.txt'};
const receiptFor=(output,extras={})=>JSON.stringify({schema:report.schema,jobId:report.jobId,occurrence:1,
  state:'finished',plannedAt:null,endedAt:report.heartbeatAt,startedAt:report.heartbeatAt,approval:'1'.repeat(64),
  maxTokens:0,inputSha256:'2'.repeat(64),resultSha256:output===null?null:
    require('node:crypto').createHash('sha256').update(output).digest('hex'),...extras});
test('worker result review binds status, receipt and exact UTF-8 output with separate approvals',async()=>{
  const s=fake(),output='Saved offline results ☕\r\n';
  s.values=[JSON.stringify(report),receiptFor(output),output];
  s.choices=['Review result'];
  const prompts=[];
  s.onPrompt=()=>prompts.push(s.modal);
  await s.run(['workspace','worker'],['demo','/jobs/plan/status.json']);
  assert.deepEqual(s.reads.map(r=>r.file),['/jobs/plan/status.json','/jobs/plan/run-0001/receipt.json','/jobs/plan/run-0001/result.txt']);
  assert.equal(prompts.length,3);
  s.reads.forEach((row,i)=>assert(prompts[i].includes(row.file)));
  assert(s.display.endsWith(output));
  assert.equal(s.terminals.length,0);
  s.dispose();
});
test('bad receipt, declined result and edited file never display unverified output',async()=>{
  for(const change of [{jobId:require('node:crypto').randomUUID()},{occurrence:2},{state:'failed'},
    {maxTokens:1},{resultSha256:null},{schema:'new'},'decline','tamper']){
    const s=fake();
    s.values=[JSON.stringify(report),receiptFor('original',typeof change==='string'?{}:change),'private changed result'];
    s.choices=['Review result'];
    const run=()=>s.run(['workspace','worker'],['demo','/job/status.json']);
    if(change==='decline'){
      s.onPrompt=()=>{if(s.reads.length===2)s.yes=false;};
      await run();
    }else await assert.rejects(run(),/receipt/);
    assert.equal(s.reads.length,change==='tamper'?3:2);
    assert(!s.display.includes('private changed result'));
    assert.equal(s.terminals.length,0);
    s.dispose();
  }
});
test('between occurrences, receipt review shows only the last matching outcome and safe metadata',async()=>{
  const s=fake();
  s.values=[JSON.stringify({...report,total:2,state:'waiting',result:null}),
    receiptFor(null,{state:'missed',note:'private message'})];
  s.choices=['Review receipt'];
  await s.run(['workspace','worker'],['demo','/job/status.json']);
  assert.equal(s.reads.length,2);
  assert.match(s.display,/Occurrence 1 · missed/);
  assert(!s.display.includes('private message'));
  s.dispose();
});
test('worker report binds job and occurrence, rejects stale claims or paths outside the job',async()=>{
  const running=JSON.stringify({...report,state:'running',result:null,receipt:null});
  assert.equal(parseStatus(running,report.jobId,when).status,'running');
  assert.equal(parseStatus(running,report.jobId,when+30000).stale,true);
  assert.equal(parseStatus(running,report.jobId,when-1).stale,true);
  assert.throws(()=>parseStatus(running,'another'),/another job/);
  assert.throws(()=>parseStatus(JSON.stringify({...report,receipt:'run-0002/receipt.json'})),/occurrence/);
  assert.throws(()=>related('/job/status.json','../other.txt'));
  const s=fake();
  s.values=[running,JSON.stringify({...report,jobId:require('node:crypto').randomUUID()})];
  s.choices=['Refresh'];
  await assert.rejects(s.run(['workspace','worker'],['demo','/job/status.json']),/another job/);
  assert.equal(s.reads.length,2);
  assert.equal(s.terminals.length,0);
  s.dispose();
});
