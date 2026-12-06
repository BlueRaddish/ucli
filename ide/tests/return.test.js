'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {files,read,write}=require('../extension/assistant-worker');
const Module=require('node:module'),load=Module._load;
const ui={terminals:[]};
Module._load=function(id,...args){return id==='vscode'?{window:ui,workspace:{isTrusted:true}}:load.call(this,id,...args);};
const {searchSessions,decode}=require('../extension/history');
const {resources}=require('../extension/assistant-resources');
Module._load=load;

test('search scopes message text and date to one turn with exact origin metadata',()=>{
  const rows=decode([JSON.stringify({type:'session_meta',payload:{id:'session',cwd:'A/first folder'}}),
    ...['find this','second answer'].map((content,i)=>JSON.stringify({type:'response_item',timestamp:'2026-12-0'+(i+1)+'T12:00:00Z',
      payload:{role:i?'assistant':'user',type:'message',content}}))].join('\n'),{mtime:new Date()});
  const saved={...rows[0],agent:'UCLI',local:true,folder:'B',id:'saved'};
  rows[0].file='synthetic.jsonl';rows.push(saved);
  const query=q=>searchSessions(rows,q);
  assert.equal(query('project:"first folder" text:"find this" date:2026-12-01 origin:synthetic agent:Codex')[0].hit.role,'user');
  assert.equal(query('date:2026-12-02 text:"find this"').length,0);
  assert.equal(query('owner:"Native export" origin:saved id:saved')[0].r.local,true);
  assert.equal(query('agent:Claude').length,0);
  assert.equal(query('second answer').length,2);
  assert.equal(searchSessions(Array(200).fill(saved),'').length,150);
});
test('real process sampling exposes an attributable owner and excludes a closed one',{skip:process.platform!=='win32'},async()=>{
  let jumped=false;
  const browser={pid:process.pid,projectId:'p',name:'QA browser',id:'page',launched:Date.now()-process.uptime()*1000,alive:()=>true,focus(){jumped=true;}};
  ui.showQuickPick=async rows=>{
    assert.ok(rows.some(e=>e.label.includes('Unattributed CPU')));
    assert.ok(!rows.some(e=>e.label==='Closed'));
    const target=rows.find(e=>e.label==='QA browser');
    assert.match(target.description,/CPU .*MiB/);return target;
  };
  await resources({sessions:new Map(),terminals:new Map(),projects:{list:()=>[{id:'p',path:'QA'}]},
    browserProfiles:()=>[browser,{...browser,alive:()=>false,name:'Closed'}]});
  assert.equal(jumped,true);
});
test('deadline worker runs across observer disconnect, coalesces receipts and stops on request',{timeout:30000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-watch-'));
  const lease=crypto.randomUUID(),projectId='project-'+'0'.repeat(24),loc=files(root,lease);
  const now=Date.now(),task={id:crypto.randomUUID(),due:now+1400};
  await write(path.join(root,'current.json'),{lease,projectId,started:now,until:now+23000});
  await write(loc.plan,{lease,projectId,tasks:[task,task]});
  const worker=spawn(process.execPath,[require.resolve('../extension/assistant-worker'),root,lease],{windowsHide:true,stdio:'ignore'});
  const done=once(worker,'exit');
  t.after(async()=>{
    if(worker.exitCode===null){worker.kill();await done;}
    for(const name of [loc.stop,loc.status,loc.plan,path.join(root,'current.json')])await fs.rm(name,{force:true});
    await fs.rmdir(root);
  });
  async function waitFor(predicate){
    for(let i=0;i<100;i++){
      const value=await read(loc.status);
      if(value&&predicate(value))return value;
      await delay(120);
    }
    throw Error('Worker did not publish the expected status');
  }
  const first=await waitFor(s=>s.phase==='running');
  assert.equal(first.pid,worker.pid);assert.equal(first.projectId,projectId);
  await delay(5100);
  const resumed=await waitFor(s=>s.receipts.length);
  assert.equal(resumed.receipts.length,1);
  assert.equal(resumed.receipts[0].id,task.id);
  assert.equal(resumed.lease,lease);
  await fs.writeFile(loc.stop,'stop',{flag:'wx'});
  assert.equal((await done)[0],0);
  assert.equal((await read(loc.status)).phase,'stopped');
});
