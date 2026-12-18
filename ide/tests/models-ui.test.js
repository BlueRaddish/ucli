'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const original = Module._load;
const calls = [];
const blocked = () => { calls.push('external'); throw new Error('External operation blocked in test'); };
const ui = {createOutputChannel:()=>({}),showQuickPick:async()=>undefined,
  showInformationMessage:async()=>undefined,showWarningMessage:async()=>undefined};
const workspace = {isTrusted:true,registerTextDocumentContentProvider:()=>({}),onDidCloseTextDocument:()=>({})};
let createModels;
try {
  Module._load = function(id,...args) {
    if (id === 'vscode') return {window:ui,workspace,env:{}};
    if (['node:http','node:https'].includes(id)) return {request:blocked};
    if (id === 'node:child_process') return {spawn:blocked};
    if (id === 'node:fs/promises') return {mkdir:blocked,realpath:blocked};
    if (id === 'node:fs') return {promises:{realpath:blocked},createReadStream:blocked,
      realpathSync:folder=>folder,
      lstatSync(folder){
        if (folder===process.cwd()) return {isDirectory:()=>true};
        throw Object.assign(new Error('no local reservations'),{code:'ENOENT'}); }};
    return original.call(this,id,...args);
  };
  ({createModels}=require('../extension/models'));
} finally { Module._load = original; }

function fixture(provider='codex', attempts=[], storage=true) {
  const route = {provider,profile:{provider,label:'test',exe:'fixture',home:'fixture'},
    name:'test-model',effort:null,limit:512,source:'manual',version:'test',digest:'b'.repeat(64),plan:'test'};
  const data=new Map([['ucli.ide.models.routes.v1.p',{route}],
    ['ucli.ide.models.attempts.v1.p',attempts.map(row=>({...row,route}))]]);
  const context={subscriptions:[],globalStorageUri:storage?{fsPath:require('node:path').resolve('synthetic')}:undefined,
    workspaceState:{get:(key,d)=>data.get(key) ?? d,
    update:async (k,v)=>data.set(k,v)}};
  return createModels(context,{project:()=>({id:'p',name:'test',path:'synthetic'}),refresh:()=>{}});
}

test('opening, status, dismissing picker or connections, and cancelling send never touch native or network APIs',async()=>{
  for (const provider of ['codex','claude','anthropic']) {
    const models=fixture(provider);
    assert.equal(models.status().enabled,provider!=='anthropic');
    assert.deepEqual(models.messages('scratch'),[]);
    await models.pick();
    await models.connections();
    if (provider!=='anthropic') await models.send({text:'test',projectId:'p'});
    assert.equal(models.status().busy,false);
  }
  assert.deepEqual(calls,[]);
});

test('missing reservation storage blocks new sends but preserves the uncertain attempt warning',async()=>{
  const models=fixture('codex',[{id:'prior',projectId:'p',state:'unknown',
    messages:[{role:'user',content:'prior'}],answer:''}],false);
  await assert.rejects(models.send({text:'prior',projectId:'p'}),/uncertain/);
  await assert.rejects(models.send({text:'another',projectId:'p'}),/Unable to verify UCLI capacity/);
  assert.deepEqual(calls,[]);
});

test('startup preserves uncertain attempts, blocks identical resubmission, isolates conversations and credentials',async()=>{
  const models=fixture('codex',[{id:'a',projectId:'p',conversationId:'c',state:'running',messages:[{role:'user',content:'draft'}],answer:'partial'}]);
  assert.deepEqual(models.messages('other'),[]);
  assert.deepEqual(models.messages('c'),[{id:'a',state:'unknown',model:'Codex · test-model',prompt:'draft',answer:'partial',
    note:'Interrupted before a final response was recorded. Check local activity before repeating.',events:[]}]);
  await assert.rejects(models.send({text:'draft',projectId:'p'}),/uncertain/);
  await assert.rejects(models.send({text:'x',projectId:'other'}),/intended/);
  await assert.rejects(fixture('anthropic').send({text:'draft',projectId:'p'}),/Reconnect/);
  assert.deepEqual(calls,[]);
});

test('untrusted model send fails before metadata checks',async()=>{
  workspace.isTrusted=false;
  try {
    const models=fixture();
    assert(!models.status().enabled);
    await assert.rejects(models.send({text:'test',projectId:'p'}),/Trust/);
    assert.deepEqual(calls,[]);
  } finally { workspace.isTrusted=true; }
});

test('legacy notes, arbitrary metrics, malformed activity and free-form tool output never reach chat',()=>{
  const at='2026-10-03T09:10:00.000Z';
  const raw={id:'run',projectId:'p',conversationId:'c',state:'finished',messages:[{role:'user',content:'prompt'}],
    answer:'reply',note:'PRIVATE-ERROR',events:['PRIVATE-EVENT'],at,
    metrics:{reason:'PRIVATE-STOP',input:'PRIVATE-INPUT',output:4},
    activity:[
      {at,kind:'PRIVATE-EVENT'},{at:'PRIVATE-TIME',kind:'commandExecutionStart'},
      {at,kind:'mcpToolCallStart',arguments:'PRIVATE-ARG'},{at,kind:'__proto__'}
    ]};
  const [restored]=fixture('codex',[raw]).messages('c');
  assert(!JSON.stringify(restored).includes('PRIVATE-'));
  assert.equal(restored.note,'Input unknown · output 4 tokens · other');
  assert.equal(restored.events.length,2);
  assert(restored.events[0].endsWith('Preparing'));
  assert(restored.events[1].endsWith('Codex · MCP tool started'));
  const [other]=fixture('claude',[raw]).messages('c');
  assert.equal(other.events.length,1);
  const [unknown]=fixture('codex',[{...raw,state:'unknown',cause:'PRIVATE-CAUSE'}]).messages('c');
  assert.match(unknown.note,/Verify the outcome/);
  assert(!JSON.stringify(unknown).includes('PRIVATE-'));
  assert.deepEqual(calls,[]);
});
