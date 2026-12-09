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
    async showInformationMessage(title,options){state.display=options?.detail;return state.choices?.shift();},async showTextDocument(doc){state.doc=doc;}
  };
  const vscode={env:{},window:ui,ViewColumn:{Active:1},workspace:{openTextDocument:async doc=>doc}};
  const ssh={...transport,available:async()=>{},readText:async(host,file)=>{reads.push({host,file});return state.values?.shift()||'read result';},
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
  assert.deepEqual(s.doc,{language:'plaintext',content:'read result'});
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
  assert.equal(s.last.some(row=>row.host==='test@demo'),false);
  s.dispose();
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
test('worker inspection reviews a report and fetches only the approved occurrence result',async()=>{
  const s=fake();
  s.values=[JSON.stringify(report),'Saved offline results'];
  s.choices=['Review result'];
  await s.run(['workspace','worker'],['demo','/jobs/plan/status.json']);
  assert.deepEqual(s.reads.map(r=>r.file),['/jobs/plan/status.json','/jobs/plan/run-0001/result.txt']);
  assert.match(s.display,/Saved offline results/);
  assert.equal(s.terminals.length,0);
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
