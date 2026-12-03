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
    if (id === 'node:fs') return {promises:{realpath:blocked},createReadStream:blocked};
    return original.call(this,id,...args);
  };
  ({createModels}=require('../extension/models'));
} finally { Module._load = original; }

function fixture(provider='codex', attempts=[]) {
  const route = {provider,profile:{provider,label:'test',exe:'fixture',home:'fixture'},
    name:'test-model',effort:null,limit:512,source:'manual',version:'test',digest:'test',plan:'test'};
  const data=new Map([['ucli.ide.models.routes.v1.p',{route}],
    ['ucli.ide.models.attempts.v1.p',attempts.map(row=>({...row,route}))]]);
  const context={subscriptions:[],workspaceState:{get:(key,d)=>data.get(key) ?? d,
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

test('startup preserves uncertain attempts, blocks identical resubmission, isolates conversations and credentials',async()=>{
  const models=fixture('codex',[{id:'a',projectId:'p',conversationId:'c',state:'running',messages:[{role:'user',content:'draft'}],answer:'partial'}]);
  assert.deepEqual(models.messages('other'),[]);
  assert.deepEqual(models.messages('c'),[{id:'a',state:'unknown',model:'Codex · test-model',prompt:'draft',answer:'partial'}]);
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
