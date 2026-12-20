'use strict';

// Exercise the real picker, request, stream, persistence and recovery paths.
// Only the editor, provider executables and the destination port are replaced.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const http = require('node:http');
const path = require('node:path');
const {EventEmitter,once} = require('node:events');
const {PassThrough,Readable} = require('node:stream');
const {setTimeout:delay} = require('node:timers/promises');

const fs = require('node:fs');
const base = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'ucli-model-tests-'));
require('node:test').after(()=>fs.rmSync(base,{recursive:true,force:true}));
const roots=new WeakMap();
function storageFor(data){
  if(!roots.has(data))roots.set(data,fs.mkdtempSync(path.join(base,'window-')));
  return roots.get(data);
}
const loader = Module._load, ui = {};
let previews;
const workspace = {isTrusted:true,workspaceFolders:[],
  registerTextDocumentContentProvider:(_,handler)=>{previews=handler;return {};},
  openTextDocument:async uri=>previews.provideTextDocumentContent(uri),onDidCloseTextDocument:()=>({})};
const fixture = path.resolve('synthetic');
const fakeFS = {mkdir:async()=>{},realpath:async p=>p,access:async()=>{},
  stat:async()=>({isFile:()=>true,isDirectory:()=>true})};
let createModels, port, mockSpawn, mockAPI;
try {
  Module._load = function(id,...args) {
    if (id==='vscode') return {window:ui,workspace,env:{},Uri:{from:v=>({...v,toString:()=>v.path})},ViewColumn:{Beside:2},ProgressLocation:{Notification:15}};
    if (id==='node:http') return {request:(opts,handler)=>{
      assert.equal(opts.host,'127.0.0.1');
      assert.equal(opts.port,11434);
      assert(port);
      return http.request({...opts,port},handler);
    }};
    if (id==='node:https') return {request:(...args)=>mockAPI(...args)};
    if (id==='node:child_process') return {spawn:(...params)=>mockSpawn(...params)};
    if (id==='node:fs/promises') return fakeFS;
    if (id==='node:fs') return {...fs,promises:fakeFS,createReadStream:()=>Readable.from(['fixture'])};
    return loader.call(this,id,...args);
  };
  ({createModels}=require('../extension/models'));
} finally { Module._load=loader; }

const key='ucli.ide.models.attempts.v1.p', routeKey='ucli.ide.models.routes.v1.p';
const request = text=>({text,projectId:'p',conversationId:'conversation'});
async function waitFor(predicate) {
  const limit=Date.now()+4000;
  while (!predicate()) {
    assert(Date.now()<limit,'Timed out waiting for model activity');
    await delay(5);
  }
}
function editor(data=new Map(),personal=new Map(),root=storageFor(data)) {
  const p={id:'p',name:'Synthetic',path:fixture};
  const choices=[],inputs=[],warnings=[],errors=[],snapshots=[],output=[],show=[],renders=[],storage={};
  const workspaceState={get:(k,d)=>structuredClone(data.get(k)??d),update:async(k,v)=>{
    await storage.beforeWrite?.(k,v);
    data.set(k,structuredClone(v));
    if (k===key) snapshots.push(structuredClone(v[0]));
  }};
  ui.createOutputChannel=()=>({show:preserve=>show.push(preserve),clear(){},append:s=>output.push(s),appendLine:s=>output.push(s)});
  ui.showErrorMessage=async msg=>errors.push(msg);
  ui.showInformationMessage=async()=>undefined;
  ui.showWarningMessage=async (msg,options,button)=>{warnings.push({msg,options,button});return button;};
  ui.showInputBox=async()=>inputs.shift();
  ui.withProgress=async(_,job)=>job({}, {isCancellationRequested:false,onCancellationRequested:()=>({dispose(){}})});
  ui.showQuickPick=async rows=>{
    const match=choices.shift();
    if (!match) return;
    const row=rows.find(match);
    assert(row,'No matching picker row in '+rows.map(r=>r.label));
    return row;
  };
  const globalState={get:k=>structuredClone(personal.get(k)),
    update:async(k,v)=>v===undefined?personal.delete(k):personal.set(k,structuredClone(v))};
  const models=createModels({workspaceState,globalState,subscriptions:[],globalStorageUri:{fsPath:root}},
    {project:()=>p,refresh(){},refreshStream(){renders.push(models.messages('conversation').at(-1));}});
  const result=()=>data.get(key)?.[0];
  async function done(state='finished') {
    await waitFor(()=>!models.status().busy);
    assert.deepEqual(errors,[]);
    assert.equal(result()?.state,state,result()?.note);
    return result();
  }
  return {models,p,choices,inputs,warnings,snapshots,data,output,result,done,personal,show,renders,storage};
}

async function service(t) {
  const local = {disabled:true,digest:'a'.repeat(64),chat:[],efforts:['low','high'],requests:[]};
  const server=http.createServer(async (req,res)=>{
    let body='';
    for await (const chunk of req) body+=chunk;
    local.requests.push(req.url);
    if (local.pause===req.url) return;
    const model={name:'fixture:1',size:1024,digest:local.digest};
    const endpoints={
      '/api/version':{version:'1.2.3'},'/api/status':{cloud:{disabled:local.disabled}},
      '/api/tags':{models:[model,{...model,name:'bad:cloud'},{...model,remote_host:'disabled'}]},
      '/api/show':{capabilities:['completion'],thinking:{values:local.efforts},serving_context_length:local.context ?? 8192}
    };
    if (req.url!=='/api/chat') return res.end(JSON.stringify(endpoints[req.url]));
    local.chat.push(JSON.parse(body));
    const row=(content,done=false)=>JSON.stringify({model:model.name,done,done_reason:'stop',
      message:{role:'assistant',content,thinking:'hidden'},prompt_eval_count:12,eval_count:3});
    if (local.vote) return res.end(row(local.vote,true));
    res.write(row('partial')+'\n');
    if (local.mode==='hang') return;
    if (local.mode==='break') return res.end();
    const bytes=Buffer.from(row(' ☕',true));
    const split=bytes.indexOf(Buffer.from('☕'))+1;
    res.write(bytes.subarray(0,split));
    res.end(bytes.subarray(split));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  port=server.address().port;
  t.after(async()=>{
    port=undefined;
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  });
  return local;
}
async function selectLocal(view) {
  view.choices.push(r=>r.action==='select',r=>r.candidate?.name==='fixture:1',r=>r.value==='low');
  await view.models.pick();
}
async function pick(view,action,...choices) {
  view.choices.push(row=>row.action===action,...choices);
  await view.models.pick();
  assert.equal(view.choices.length,0);
}

test('composer pins preserve compatible choices, ignore stale clicks and never submit prompts',async t=>{
  const local=await service(t),v=editor(),{models,choices}=v;
  const pins=()=>models.status().selector;
  const token=pins().token;
  assert.equal(pins().token,token);
  await assert.rejects(models.editPin('send',token),/Unknown model control/);
  await assert.rejects(models.editPin('model',undefined),/selection changed/);
  assert.deepEqual(local.requests,[]);
  choices.push(r=>r.action==='select',r=>r.candidate?.name==='fixture:1',r=>r.value==='low');
  const pending=models.editPin('provider',token);
  assert(pins().locked);
  await assert.rejects(models.editPin('provider',token),/Wait for the current/);
  await pending;
  const next=pins();
  assert.deepEqual(next,{token:next.token,locked:false,provider:'Ollama',account:'Local only',
    model:'fixture:1',effort:'low',permissions:'All reviewed routes'});
  assert.notEqual(next.token,token);
  await assert.rejects(models.editPin('effort',token),/selection changed/);
  choices.push(r=>r.value==='high');
  await models.editPin('effort',next.token);
  choices.push(r=>r.candidate?.name==='fixture:1');
  await models.editPin('model',pins().token);
  assert.equal(pins().effort,'high');
  assert.equal(v.data.get(routeKey).route.limit,2048);
  const prior=pins().token;
  await models.editPin('account',prior);
  assert.notEqual(prior,pins().token);
  await assert.rejects(models.editPin('account',prior),/selection changed/);
  choices.push(r=>r.policy==='local');
  await models.editPin('permissions',pins().token);
  assert.equal(pins().permissions,'Local Ollama only');
  choices.push(r=>r.provider==='codex');
  await assert.rejects(models.editPin('provider',pins().token),/Blocked by project/);
  assert.equal(pins().model,'fixture:1');
  const old=pins().token;
  v.p.id='q';
  await assert.rejects(models.editPin('model',old),/selection changed/);
  workspace.isTrusted=false;
  try {
    assert.equal(pins(),undefined);
    await assert.rejects(models.editPin('provider',old),/Trust this workspace/);
  } finally { workspace.isTrusted=true; }
  assert.deepEqual(choices,[]);
  assert.deepEqual(local.chat,[]);
  assert.equal(v.result(),undefined);
});

test('personal settings cross projects only after choosing compatible weights and opting in',async t=>{
  const local=await service(t),first=editor();
  await selectLocal(first);
  const prior=structuredClone(first.data.get(routeKey));
  await pick(first,'saveDefaults');
  assert.deepEqual([...first.personal.values()],[{effort:'low',limit:2048}]);
  assert.deepEqual(first.data.get(routeKey),prior);
  const count=local.requests.length;
  const second=editor(new Map(),first.personal);
  second.p.id='q';
  assert(!second.models.status().enabled);
  await second.models.pick();
  assert.equal(local.requests.length,count);
  await pick(second,'select',r=>r.candidate);
  assert(!second.models.status().enabled);
  await pick(second,'select',r=>r.candidate,r=>r.personal);
  assert.equal(second.models.connectionStatus().selection.source,'personal defaults');
  assert.match(second.models.status().detail,/model from manual.*effort from personal defaults/);
  assert.equal(second.models.connectionStatus().presetCount,0);
  await pick(second,'forgetDefaults');
  assert.equal(first.personal.size,0);
  assert(second.models.status().enabled);
  const reopened=editor(first.data,first.personal);
  assert.equal(reopened.models.connectionStatus().selection.source,'manual');
  assert.deepEqual(local.chat,[]);
});

test('incompatible effort or budget, corrupt defaults, changed digest and project changes leave pins intact',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  await pick(view,'saveDefaults');
  await pick(view,'limit',r=>r.limit===512);
  await pick(view,'effort',r=>r.value==='high');
  const before=structuredClone(view.data.get(routeKey));
  local.context=1024;
  await assert.rejects(pick(view,'applyDefaults'),/incompatible/);
  local.context=8192;
  local.efforts=['high'];
  await assert.rejects(pick(view,'applyDefaults'),/incompatible/);
  const other=editor(new Map(),view.personal);
  await pick(other,'select',r=>r.candidate,(r,_,rows)=>{
    assert(!rows.some(choice=>choice.personal));
    return r.label==='Choose settings manually';
  },r=>r.value==='high');
  local.digest='b'.repeat(64);
  const restored=editor(view.data,view.personal);
  await assert.rejects(pick(restored,'applyDefaults'),/digest/);
  assert.deepEqual(view.data.get(routeKey),before);
  ui.showWarningMessage=async(_,opts,action)=>{restored.p.id='other';return action;};
  await assert.rejects(pick(restored,'forgetDefaults'),/intended/);
  assert.equal(view.personal.size,1);
  const [storageKey]=view.personal.keys();
  view.personal.set(storageKey,{limit:1024,effort:'invalid setting',provider:'anthropic'});
  const corrupt=editor(view.data,view.personal);
  ui.showQuickPick=async rows=>{assert(!rows.some(r=>r.action==='applyDefaults'));};
  await corrupt.models.pick();
  assert.deepEqual(local.chat,[]);
});

test('preset, personal, manual and one-prompt settings keep distinct sources across restart and follow-up',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  await pick(view,'saveDefaults');
  await pick(view,'limit',r=>r.limit===512);
  view.inputs.push('Private project preset');
  await pick(view,'save');
  await pick(view,'applyDefaults');
  assert.equal(view.data.get(routeKey).route.limit,2048);
  await pick(view,'apply');
  await pick(view,'policy',r=>r.policy==='local');
  const pin=structuredClone(view.data.get(routeKey));
  assert.equal(pin.route.limit,512);
  assert.equal(pin.route.source,'preset · Private project preset');
  const dialogs=[];
  ui.showWarningMessage=async(_,opts,approve,adjust)=>{
    dialogs.push(opts.detail);
    if(dialogs.length===1){assert.equal(adjust,'Adjust once…');return adjust;}
    assert.equal(adjust,undefined);
    return approve;
  };
  view.choices.push(r=>r.value==='high',r=>r.limit===2048);
  await view.models.send(request('one-time prompt'));
  const first=await view.done();
  assert.equal(dialogs.length,2);
  assert.match(dialogs[1],/model from preset · Private project preset.*effort from prompt override.*limit from prompt override/);
  assert.match(dialogs[1],/trusted project · Local Ollama only/);
  assert.match(dialogs[1],/no tools/);
  assert.match(dialogs[1],/This prompt only.*512 tokens/);
  assert.equal(first.route.source,'prompt override');
  assert.equal(local.chat[0].think,'high');
  assert.equal(local.chat[0].options.num_predict,2048);
  assert.deepEqual(view.data.get(routeKey),pin);
  const restored=editor(view.data,view.personal);
  assert.equal(restored.models.attemptStatus().attempts[0].source,'prompt override');
  assert(!JSON.stringify(restored.models.connectionStatus()).includes('Private project preset'));
  restored.inputs.push('next');
  restored.choices.push(r=>r.do==='follow');
  await restored.models.attempt(first.id);
  await restored.done();
  assert.equal(local.chat[1].think,'low');
  assert.equal(local.chat[1].options.num_predict,512);
  await pick(restored,'limit',r=>r.limit===4096);
  await pick(restored,'delete',r=>r.p);
  assert.match(restored.models.status().detail,/model from preset · Private project preset.*limit from manual/);
  assert.equal(restored.models.connectionStatus().policy,'local');
  assert.equal(restored.models.connectionStatus().presetCount,0);
});

test('adjust once cancels at either picker or final review and rechecks the effective effort and limit',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  const prior=structuredClone(view.data.get(routeKey));
  ui.showWarningMessage=async(_,opts,approve,adjust)=>adjust;
  for(const choices of [[],[r=>r.value==='high'],[r=>r.value==='high',r=>r.limit===4096]]){
    view.choices.push(...choices);
    await view.models.send(request('cancel this'));
    assert(!view.models.status().busy);
    assert.equal(view.result(),undefined);
  }
  for (const change of ['effort','limit']) {
    local.context=8192;local.efforts=['low','high'];
    ui.showWarningMessage=async(_,opts,approve,adjust)=>{
      if(adjust)return adjust;
      if(change==='effort')local.efforts=['low'];else local.context=2048;
      return approve;
    };
    view.choices.push(r=>r.value==='high',r=>r.limit===4096);
    await view.models.send(request('changing '+change));
    assert.match((await view.done('not sent')).note,new RegExp(change));
  }
  assert.deepEqual(view.data.get(routeKey),prior);
  assert.deepEqual(local.chat,[]);
});

test('a stopped override shows its effective cap while busy and restores the pin without replay',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  local.mode='hang';
  const approve=ui.showWarningMessage;
  ui.showWarningMessage=async(msg,opts,send,adjust)=>adjust||approve(msg,opts,send);
  view.choices.push(r=>r.value==='high',r=>r.limit===512);
  await view.models.send(request('interrupted override'));
  await waitFor(()=>view.result()?.answer==='partial');
  assert.match(view.models.status().detail,/effort high · 512 tokens max.*prompt override/);
  await view.models.stop();
  const attempt=await view.done('unknown');
  assert.equal(attempt.route.limit,512);
  assert.match(view.models.status().detail,/effort low · 2048 tokens max/);
  const restored=editor(view.data);
  await assert.rejects(restored.models.send(request('interrupted override')),/uncertain/);
  assert.equal(local.chat.length,1);
});

test('saved project permissions are informational, old pins remain editable and paid limits require a separate choice',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  await pick(view,'saveDefaults');
  const prior=view.data.get(routeKey);
  delete prior.route.origins;
  const legacy=editor(view.data,view.personal);
  await pick(legacy,'limit',r=>r.limit===8192);
  legacy.inputs.push('Local test');
  await pick(legacy,'save');
  await pick(legacy,'policy',r=>r.policy==='local');
  legacy.choices.push(row=>row.action==='apply' && row.detail.includes('Saved under All reviewed routes') &&
    row.detail.includes('trusted project · Local Ollama only'));
  await legacy.models.pick();
  assert.equal(legacy.models.connectionStatus().policy,'local');
  await pick(legacy,'policy',r=>r.policy==='all');
  const selected=structuredClone(legacy.data.get(routeKey));
  const choose=ui.showQuickPick;
  let capPicker=false;
  ui.showQuickPick=async(rows,options)=>{
    if(options?.title==='Maximum generated tokens'){
      assert.match(options.placeHolder,/paid API/);
      capPicker=true;
      return;
    }
    return choose(rows,options);
  };
  legacy.choices.push(row=>row.provider==='anthropic');
  await legacy.models.pick();
  assert(capPicker);
  assert.deepEqual(legacy.data.get(routeKey),selected);
  assert.deepEqual(local.chat,[]);
});

test('aborting a one-prompt adjustment or changing projects prevents the second review and dispatch',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  const original=structuredClone(view.data.get(routeKey));
  const signal=new AbortController();
  let confirmations=0;
  ui.showWarningMessage=async(_,options,send,adjust)=>{confirmations++;return adjust;};
  ui.showQuickPick=async rows=>{signal.abort();return rows[0];};
  await assert.rejects(view.models.send({...request('cancel'),signal:signal.signal}),/stopped/);
  ui.showQuickPick=async rows=>{view.p.id='other';return rows[0];};
  await assert.rejects(view.models.send(request('project change')),/intended/);
  assert.equal(confirmations,2);
  assert.deepEqual(view.data.get(routeKey),original);
  assert.deepEqual(local.chat,[]);
});

test('local picker and streamed turn preserve effort, budget, confirmation, usage and one-pair follow-up',async t=>{
  const local=await service(t);
  const view=editor();
  const {models,choices,data,warnings}=view;
  await selectLocal(view);
  choices.push(r=>r.action==='limit',r=>r.limit===512);
  await models.pick();
  choices.push(r=>r.action==='effort',r=>r.value==='high');
  await models.pick();
  const finished=[];
  await models.send({...request('first'),onFinish:answer=>finished.push(answer)});
  const run=await view.done();
  assert.equal(local.chat.length,1);
  assert.deepEqual(local.chat[0],{model:'fixture:1',messages:[{role:'user',content:'first'}],
    options:{num_predict:512},think:'high',stream:true});
  assert.equal(run.answer,'partial ☕');
  assert.deepEqual(finished,[run.answer]);
  assert.equal(run.metrics.output,3);
  assert.equal(JSON.stringify([...data]).includes('hidden'),false);
  assert.match(warnings.at(-1).options.detail,/first/);
  const restored=editor(data);
  assert.equal(restored.models.messages('conversation')[0].answer,run.answer);
  restored.choices.push(r=>r.run?.id===run.id,r=>r.do==='follow');
  restored.inputs.push('second');
  await restored.models.attempts();
  const child=await restored.done();
  assert.equal(child.parentId,run.id);
  assert.deepEqual(local.chat[1].messages,[...run.messages,{role:'assistant',content:run.answer},{role:'user',content:'second'}]);
  assert.deepEqual(restored.models.messages('other'),[]);
});

test('cloud ambiguity, stale weights, project changes and effort loss cannot dispatch',async t=>{
  const local=await service(t), view=editor();
  local.disabled=undefined;
  view.choices.push(r=>r.action==='select');
  await assert.rejects(view.models.pick(),/cloud disabled/);
  local.disabled=true;
  await selectLocal(view);
  local.efforts=[];
  await assert.rejects(view.models.send(request('one')),/effort/);
  local.efforts=['low'];
  ui.showWarningMessage=async(_,options,button)=>{view.p.id='other';return button;};
  await assert.rejects(view.models.send(request('two')),/intended/);
  view.p.id='p';
  ui.showWarningMessage=async(_,options,button)=>{local.digest='b'.repeat(64);return button;};
  await view.models.send(request('three'));
  assert.match((await view.done('not sent')).note,/digest/);
  assert.deepEqual(local.chat,[]);
});

test('stop retains partial text, guards duplicates across restart and requires review plus fresh confirmation',async t=>{
  const local=await service(t), view=editor();
  await selectLocal(view);
  local.mode='hang';
  await view.models.send(request('one'));
  await waitFor(()=>view.result()?.answer==='partial');
  await assert.rejects(view.models.send(request('another')),/finish/);
  await view.models.stop();
  const interrupted=await view.done('unknown');
  assert.match(interrupted.note,/unconfirmed/);
  assert.equal(interrupted.answer,'partial');
  const restored=editor(view.data);
  await assert.rejects(restored.models.send(request('one')),/uncertain/);
  restored.choices.push(r=>r.run?.id===interrupted.id,r=>r.do==='review');
  await restored.models.attempts();
  assert.equal(local.chat.length,1);
  local.mode='break';
  await restored.models.send(request('one'));
  assert.equal(restored.warnings.at(-1).button,'Send again');
  const broken=await restored.done('unknown');
  assert.match(broken.note,/final response/);
  assert.equal(local.chat.length,2);
});

test('an active picker excludes sending and another picker, and a pending request locks its selection',async t=>{
  await service(t);
  const view=editor();
  await selectLocal(view);
  let resolve;
  ui.showQuickPick=()=>new Promise(done=>{resolve=done;});
  const pending=view.models.pick();
  assert.equal(view.models.status().enabled,false);
  await assert.rejects(view.models.send(request('overlap')),/finish/);
  await assert.rejects(view.models.connections(),/finish/);
  resolve();
  await pending;
  ui.showWarningMessage=()=>new Promise(done=>{resolve=done;});
  resolve=undefined;
  const reviewing=view.models.send(request('review'));
  await waitFor(()=>resolve);
  await assert.rejects(view.models.pick(),/finish/);
  resolve();
  await reviewing;
  assert.equal(view.models.status().enabled,true);
});

// These fake processes have real duplex stdio. The production code still has
// to frame JSON lines, enforce account and sandbox checks, and close the pipes.
function nativeClient(t,provider) {
  const home=path.join(fixture,'profile');
  const exe=path.join(fixture,provider+(process.platform==='win32'?'.exe':''));
  const state={children:[],calls:[],turns:[],used:12,email:'synthetic@example.invalid',effort:'high'};
  const name=provider==='claude'?'claude-fixture':'codex-fixture';
  const open=new Set();
  ui.showOpenDialog=async opts=>[{scheme:'file',fsPath:opts.canSelectFiles?exe:home}];
  mockSpawn=(file,args,options)=>{
    assert.equal(file,exe);
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert.equal(options.env[provider==='claude'?'CLAUDE_CONFIG_DIR':'CODEX_HOME'],home);
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),
      stderr:new PassThrough(),exitCode:null});
    open.add(child);
    state.children.push(args);
    function exit(code) {
      if (!open.delete(child)) return;
      child.exitCode=code;
      child.stdout.end();
      child.stderr.end();
      child.emit('close',code);
    }
    child.kill=()=>exit(1);
    const emit=value=>child.stdout.write(JSON.stringify(value)+'\n');
    if (provider==='claude') {
      let input='';
      child.stdin.on('data',chunk=>{input+=chunk;});
      child.stdin.on('end',()=>{
        if (args.includes('--version')) child.stdout.write((state.version||'2.1.268')+' (Claude Code)\n');
        else if (args.includes('auth')) emit({loggedIn:state.loggedIn!==false,authMethod:'claude.ai',apiProvider:'firstParty',
          email:state.email,configDirectory:home,subscriptionType:'max'});
        else {
          const session_id=args[args.indexOf('--session-id')+1];
          state.turns.push({args,input});
          emit({type:'system',subtype:'init',session_id,model:name,tools:[],mcp_servers:[],apiKeySource:'none'});
          emit({type:'stream_event',session_id,event:{delta:{type:'text_delta',text:'first'}}});
          emit({type:'stream_event',session_id,event:{delta:{type:'text_delta',text:' reply'}}});
          emit({type:'result',session_id,subtype:'success',usage:{input_tokens:3,output_tokens:2}});
        }
        exit(0);
      });
    } else {
      child.stdin.on('data',chunk=>{
        const {id,method,params,error}=JSON.parse(chunk);
        if (!method && error) {state.denied={id,error};return;}
        if (!id) return;
        state.calls.push({method,params});
        const threadId='thread-fixture';
        const turnId='turn-'+(state.turns.length+1);
        const cwd=options.cwd;
        const thread={thread:{id:threadId,cwd,modelProvider:'openai',turns:state.turns.map((v,i)=>
          ({id:'turn-'+(i+1),status:'completed'}))},cwd,model:name,modelProvider:'openai',
          approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}};
        const responses={
          initialize:{userAgent:'fixture/0.125.0'},'config/read':{config:{model_provider:'openai'}},
          'account/read':{account:{type:'chatgpt',email:state.email,planType:'plus'}},
          'account/rateLimits/read':{rateLimits:{primary:{usedPercent:state.used,
            resetsAt:Math.floor(Date.now()/1000)+3600,windowDurationMins:300}}},
          'model/list':{data:[{model:name,supportedReasoningEfforts:[{reasoningEffort:state.effort}]}]},
          'thread/read':{thread:state.history},'thread/start':thread,'thread/resume':thread,'turn/start':{turn:{id:turnId}}
        };
        if (method==='turn/steer' || method==='turn/interrupt') {
          if (!state.holdControl) emit({id,result:method==='turn/steer'?{turnId:state.steerTarget||'turn-'+state.turns.length}:{}});
          return;
        }
        if (method==='turn/start') {
          state.turns.push(params);
          state.emitTurn=(method,params={},id)=>emit({id,method,params:{threadId,turnId,...params}});
          if(!state.silent)emit({method:'item/agentMessage/delta',params:{threadId,turnId,delta:'first'}});
        }
        if (method==='thread/read') state.onRead?.(emit);
        emit({id,result:responses[method]});
        if (method==='turn/start' && !state.hang) {
          emit({method:'item/agentMessage/delta',params:{threadId,turnId,delta:' reply'}});
          emit({method:'turn/completed',params:{threadId,turn:{id:turnId,status:state.outcome||'completed'}}});
        }
      });
    }
    return child;
  };
  t.after(()=>{
    mockSpawn=undefined;
    for (const child of open) child.kill();
  });
  return state;
}
async function selectNative(view,provider) {
  view.inputs.push('Fixture');
  view.choices.push(r=>r.provider===provider && !r.reuse,r=>!r.home);
  if (provider==='claude') view.inputs.push('claude-fixture');
  else view.choices.push(r=>r.item?.name==='codex-fixture');
  view.choices.push(r=>r.effort==='high');
  await view.models.pick();
  assert(view.models.status().enabled);
}

async function runningCodex(t) {
  const view=editor(),client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  client.hang=true;
  await view.models.send(request('active request'));
  await waitFor(()=>view.result()?.answer==='first');
  const choose=async action=>{
    view.choices.push(row=>row.do===action);
    await view.models.attempt(view.result().id);
  };
  const end=status=>client.emitTurn('turn/completed',{turn:{id:'turn-1',status}});
  return {view,client,choose,end};
}

async function uncertainCodex(t) {
  const {view,client}=await runningCodex(t);
  await view.models.stop();
  const original=await view.done('unknown');
  const restored=editor(view.data);
  client.calls.length=0;
  client.history={id:original.sessionId,cwd:original.cwd,modelProvider:'openai',model:original.route.name,
    ephemeral:false,reasoningEffort:'high',turns:[
      {id:'older',status:'completed',items:[{type:'agentMessage',text:'unrelated private response'}]},
      {id:original.turnId,status:'completed',items:[
        {id:'input',type:'userMessage',content:client.turns[0].input},
        {id:'output',type:'agentMessage',phase:'final_answer',text:'first reply'}]}]};
  const reports=[];
  ui.showInformationMessage=async (msg,opts,button)=>{reports.push({msg,opts,button});};
  const read=async (target=restored)=>{
    target.choices.push(row=>row.do==='outcome');
    await target.models.attempt(original.id);
  };
  return {view:restored,client,read,original,reports};
}

test('read-only recovery compares exact latest native history after restart without unlocking a replay',async t=>{
  const {view,client,read,original,reports}=await uncertainCodex(t);
  await read();
  assert.match(view.warnings.at(-1).options.detail,/thread-fixture · turn-1/);
  assert.equal(view.warnings.at(-1).button,'Check native history');
  assert.deepEqual(client.calls.filter(v=>/^(thread|turn)\//.test(v.method)),
    [{method:'thread/read',params:{threadId:original.sessionId,includeTurns:true}}]);
  assert.equal(client.calls.at(-1).method,'account/read');
  assert(!JSON.stringify(client.calls).includes('active request'));
  assert.equal(reports[0].button,'Preview native answer');
  assert.match(reports[0].msg,/completed/);
  assert(!/unrelated|first reply|active request/.test(JSON.stringify(reports)));
  assert.deepEqual(view.result(),original);
  await assert.rejects(view.models.send(request('active request')),/uncertain attempt/);
  assert.equal(client.turns.length,1);
});

test('native answer preview omits other turns and leaves the original partial answer unchanged',async t=>{
  const {view,original,read}=await uncertainCodex(t);
  let preview;
  ui.showInformationMessage=async (_,opts,button)=>button;
  ui.showTextDocument=async doc=>{preview=doc;};
  await read();
  assert.match(preview,/first reply$/);
  assert(!/unrelated|active request/.test(preview));
  assert.deepEqual(view.result(),original);
});

test('non-final, inconsistent, extra or oversized text never becomes a preview',async t=>{
  const {view,client,read,original,reports}=await uncertainCodex(t);
  const turn=client.history.turns.at(-1);
  for (const status of ['inProgress','failed','interrupted']) {
    turn.status=status;
    await read();
    assert.equal(reports.at(-1).button,undefined);
  }
  turn.status='completed';
  const items=structuredClone(turn.items);
  for (const change of [a=>a[1].phase='commentary',a=>a[1].text='different',a=>a[1].moderation={},
    a=>a[1].text+='x'.repeat(192*1024),a=>a.splice(1,0,{type:'reasoning',text:'sensitive'})]) {
    turn.items=structuredClone(items);
    change(turn.items);
    await read();
    assert.equal(reports.at(-1).button,undefined);
  }
  assert.deepEqual(view.result(),original);
});

test('ambiguous, mismatched and incomplete Codex history fails closed',async t=>{
  const {client,read,reports}=await uncertainCodex(t);
  const good=client.history;
  for (const change of [h=>h.cwd=fixture,h=>h.modelProvider='different',h=>h.id='wrong-thread',
    h=>h.model='different',h=>h.reasoningEffort='low',h=>h.ephemeral=true,h=>h.turns=null,
    (h,v)=>h.turns.push(v),h=>h.turns.reverse(),(h,v)=>v.id='wrong-turn',(h,v)=>v.error={},
    (h,v)=>v.status='future',(h,v)=>v.itemsView='summary',(h,v)=>v.items[0].content[0].text='changed']) {
    const h=client.history=structuredClone(good);
    change(h,h.turns.at(-1));
    await assert.rejects(read(),/exact latest turn/);
  }
  assert.deepEqual(reports,[]);
});

test('history access requires the current profile and fresh approval and is locked throughout review',async t=>{
  const {view,client,read}=await uncertainCodex(t);
  const prior=client.children.length;
  ui.showWarningMessage=async()=>{
    await assert.rejects(view.models.send(request('overlap')),/finish/);
    return undefined;
  };
  await read();
  ui.showWarningMessage=async(_,opts,button)=>{view.p.path=path.resolve('another');return button;};
  await assert.rejects(read(),/original project/);
  const stored=view.data.get(routeKey);
  stored.route.digest='0'.repeat(64);
  await assert.rejects(read(editor(view.data)),/original Codex/);
  stored.policy='local';
  const blocked=editor(view.data);
  let choices;
  ui.showQuickPick=async rows=>{choices=rows;};
  await blocked.models.attempt(view.result().id);
  assert(!choices.some(v=>v.do==='outcome'));
  assert.equal(client.children.length,prior);
});

test('account changes before or during the native read suppress every result',async t=>{
  const {view,client,read,original,reports}=await uncertainCodex(t);
  const prior=client.email;
  client.email='other@example.invalid';
  await assert.rejects(read(),/account or provider/);
  assert(!client.calls.some(c=>c.method==='thread/read'));
  client.email=prior;
  client.onRead=emit=>emit({method:'account/updated',params:{}});
  await assert.rejects(read(),/account updated/);
  client.onRead=()=>{client.email='changed@example.invalid';};
  await assert.rejects(read(),/account changed/);
  assert.deepEqual(view.result(),original);
  assert.deepEqual(reports,[]);
});

test('reviewed steering and interruption bind to the running turn and never replace its final status',async t=>{
  const {view,client,choose,end}=await runningCodex(t);
  const steering=()=>view.models.connectionStatus().providers.find(p=>p.id==='codex').capabilities.steering;
  assert(steering());
  view.inputs.push('Focus on just the tests');
  await choose('steer');
  assert.equal(view.warnings.at(-1).button,'Send instruction');
  assert.match(view.warnings.at(-1).options.detail,/Focus on just the tests/);
  assert.deepEqual(client.calls.at(-1),{method:'turn/steer',params:{
    threadId:'thread-fixture',expectedTurnId:'turn-1',input:[{type:'text',text:'Focus on just the tests',text_elements:[]}]}});
  assert.equal(view.result().activity.at(-1).kind,'steerAck');
  assert(!JSON.stringify(view.snapshots).includes('Focus on just the tests'));
  await choose('interrupt');
  assert.deepEqual(client.calls.at(-1),{method:'turn/interrupt',params:{threadId:'thread-fixture',turnId:'turn-1'}});
  assert.equal(view.result().activity.at(-1).kind,'interruptAck');
  assert(!steering());
  assert.equal(view.result().state,'running');
  assert(view.models.status().busy);
  client.emitTurn('item/agentMessage/delta',{delta:' before stop'});
  end('interrupted');
  const final=await view.done('interrupted');
  assert.equal(final.answer,'first before stop');
  assert.equal(client.turns.length,1);
  const recovered=editor(view.data).models.messages('conversation')[0];
  assert(recovered.events.some(value=>value.includes('accepted the instruction')));
  assert(recovered.events.at(-1).endsWith('Interrupted'));
});

test('a quiet partial stream stays stoppable and resumes without persisting a false provider state',async t=>{
  const {view,client,end}=await runningCodex(t);
  const latest=()=>view.models.messages('conversation').at(-1);
  try {
    assert.equal(Object.hasOwn(latest(),'waiting'),false);
    await delay(10100);
    await waitFor(()=>view.renders.at(-1)?.waiting);
    assert.equal(view.result().state,'running');
    assert.equal(view.result().waiting,undefined);
    assert.equal(view.models.status().busy,true);
    assert.equal(latest().answer,'first');
    client.emitTurn('item/agentMessage/delta',{delta:' again'});
    await waitFor(()=>view.renders.at(-1)?.answer==='first again');
    assert.equal(Object.hasOwn(latest(),'waiting'),false);
    end('completed');
    await view.done();
    assert.equal(Object.hasOwn(latest(),'waiting'),false);
    assert.equal(client.turns.length,1);
  } finally {
    if (view.models.status().busy) await view.models.stop();
  }
});

test('a turn ending during control review invalidates the decision',async t=>{
  const {view,client,choose,end}=await runningCodex(t);
  view.inputs.push('focus');
  ui.showWarningMessage=async(_,opts,button)=>{
    end('completed');
    await view.done();
    return button;
  };
  await assert.rejects(choose('steer'),/stopped|changed|active/);
  assert(!client.calls.some(c=>c.method==='turn/steer'));
  assert.equal(view.result().state,'finished');
});

test('cancelled review or failed checkpoint sends no control and closing the listener remains uncertain',async t=>{
  const {view,client,choose}=await runningCodex(t);
  const confirm=ui.showWarningMessage;
  ui.showWarningMessage=async()=>undefined;
  await choose('interrupt');
  ui.showWarningMessage=confirm;
  view.storage.beforeWrite=async()=>{throw Error('write failed');};
  await assert.rejects(choose('interrupt'),/Nothing was sent/);
  view.storage.beforeWrite=undefined;
  assert(!client.calls.some(c=>c.method==='turn/interrupt'));
  await view.models.stop();
  await view.done('unknown');
});

test('wrong steering acknowledgement closes further controls but leaves original streaming alive',async t=>{
  const {view,client,choose,end}=await runningCodex(t);
  client.steerTarget='turn-stale';
  view.inputs.push('review');
  await assert.rejects(choose('steer'),/did not confirm/);
  assert.equal(view.result().activity.at(-1).kind,'steerUnknown');
  let controls;
  ui.showQuickPick=async rows=>{controls=rows.filter(r=>['steer','interrupt'].includes(r.do));};
  await view.models.attempt(view.result().id);
  assert.deepEqual(controls,[]);
  end('completed');
  await view.done();
  assert.equal(client.turns.length,1);
});

for (const provider of ['codex','claude']) test(provider+' verifies its account and saves a streamed reply through native stdio',async t=>{
  const view=editor();
  const client=nativeClient(t,provider);
  await selectNative(view,provider);
  assert.equal(client.turns.length,0);
  await view.models.send(request('hello'));
  const run=await view.done();
  assert.equal(client.turns.length,1);
  assert.equal(run.answer,'first reply');
  assert(run.sessionId);
  assert.equal(run.route.effort,'high');
  assert(!JSON.stringify([...view.data]).includes(client.email));
  if (provider==='codex') {
    assert.equal(client.turns[0].input[0].text,'hello');
    assert.deepEqual(client.turns[0].sandboxPolicy,{type:'readOnly',networkAccess:false});
    assert.equal(client.turns[0].effort,'high');
    view.choices.push(r=>r.run?.id===run.id);
    view.inputs.push('continue');
    await view.models.resume();
    const resumed=await view.done();
    assert.equal(resumed.parentId,run.id);
    assert.equal(resumed.sessionId,run.sessionId);
    assert.equal(client.calls.find(call=>call.method==='thread/resume').params.threadId,run.sessionId);
    assert.equal(client.turns[1].input[0].text,'continue');
  } else {
    const {args,input}=client.turns[0];
    assert.equal(input,'hello');
    assert(!args.includes(input));
    assert.equal(args[args.indexOf('--tools')+1],'');
    assert.equal(args[args.indexOf('--effort')+1],'high');
  }
  const sent=client.turns.length;
  client.email='changed@example.invalid';
  await view.models.send(request('another'));
  assert.match((await view.done('not sent')).note,/account/);
  assert.equal(client.turns.length,sent);
  assert(view.snapshots.some(r=>r.state==='running' && r.answer==='first'),'first text persisted');
});

test('a fresh Codex limit prevents dispatch and replaces the stale account observation',async t=>{
  const view=editor();
  const client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  client.used=100;
  await view.models.send(request('wait'));
  assert.match((await view.done('not sent')).note,/usage limit/);
  assert.equal(client.turns.length,0);
  assert.equal(view.data.get(routeKey).route.quota.blocked,true);
});

for (const provider of ['codex','claude']) test(provider+' changes effort independently and refuses a changed account while editing',async t=>{
  const view=editor();
  const client=nativeClient(t,provider);
  await selectNative(view,provider);
  const prior=view.data.get(routeKey).route;
  view.choices.push(r=>r.reuse==='effort',r=>r.effort===null);
  await view.models.pick();
  const current=view.data.get(routeKey).route;
  assert.equal(current.effort,null);
  assert.equal(current.name,prior.name);
  assert.equal(current.digest,prior.digest);
  assert.equal(current.profile.home,prior.profile.home);
  client.email='changed@example.invalid';
  view.choices.push(r=>r.reuse==='effort');
  await assert.rejects(view.models.pick(),/account/);
  assert.deepEqual(view.data.get(routeKey).route,current);
  assert.equal(client.turns.length,0);
});

test('a native stop disconnects the owned stream and a saved partial cannot silently replay',async t=>{
  const view=editor();
  const client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  client.hang=true;
  await view.models.send(request('native waiting'));
  await waitFor(()=>view.result()?.answer==='first');
  const checkpoint=structuredClone(view.data);
  await view.models.stop();
  const interrupted=await view.done('unknown');
  assert(interrupted.stopRequestedAt);
  assert.equal(interrupted.answer,'first');
  const restored=editor(checkpoint);
  assert.equal(restored.models.messages('conversation')[0].state,'unknown');
  await assert.rejects(restored.models.send(request('native waiting')),/uncertain/);
  assert.equal(client.turns.length,1);
});

test('cancelling a new API selection retains the old session key and requires distinct paid approval',async t=>{
  const view=editor();
  const calls=[];
  mockAPI=(opts,respond)=>{
    const req=new EventEmitter();
    req.end=body=>{
      assert.equal(opts.hostname,'api.anthropic.com');
      const kind=opts.method;
      calls.push([kind,opts.headers['x-api-key']]);
      if (kind==='POST') assert.equal(JSON.parse(body).messages[0].content,'synthetic');
      const data=kind==='GET' ? [JSON.stringify({data:[{id:'claude-fixture'}]})] :
        [{type:'message_start',message:{model:'claude-fixture',id:'mock-turn'}},
          {type:'content_block_delta',delta:{type:'text_delta',text:'mocked'}},
          {type:'message_delta',delta:{stop_reason:'end_turn'}},{type:'message_stop'}].map(row=>'data: '+JSON.stringify(row)+'\n');
      respond(Object.assign(Readable.from(data),{statusCode:200}));
    };
    return req;
  };
  t.after(()=>{mockAPI=undefined;});
  const keyA='sk-ant-'+'a'.repeat(16),keyB='sk-ant-'+'b'.repeat(16);
  view.inputs.push('original',keyA,'cancelled',keyB);
  view.choices.push(r=>r.provider==='anthropic',r=>r.item?.name==='claude-fixture');
  await view.models.pick();
  view.choices.push(r=>r.provider==='anthropic' && !r.reuse);
  await view.models.pick();
  assert(view.models.status().enabled);
  await view.models.send(request('synthetic'));
  assert.equal((await view.done()).answer,'mocked');
  assert.equal(view.warnings.at(-1).button,'Send paid request');
  assert.deepEqual(calls,[['GET',keyA],['GET',keyB],['GET',keyA],['POST',keyA]]);
  assert.equal(JSON.stringify([...view.data]).includes('sk-ant-'),false);
  assert(!editor(view.data).models.status().enabled);
});

test('stopping during local metadata verification cancels without waiting for a network timeout',async t=>{
  const local=await service(t);
  const view=editor();
  await selectLocal(view);
  local.requests=[];
  local.pause='/api/version';
  const pending=view.models.send(request('no preflight'));
  await waitFor(()=>local.requests.length);
  await view.models.stop();
  await assert.rejects(pending,/stopped/i);
  assert.deepEqual(local.chat,[]);
  assert.equal(view.result(),undefined);
});

test('model changes retain supported effort and cancelling a conflicting change preserves the prior pin',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  const change=()=>view.choices.push(r=>r.reuse==='model',r=>r.item?.name==='codex-fixture');
  change();
  await view.models.pick();
  const selected=view.data.get(routeKey).route;
  assert.equal(selected.effort,'high');
  client.effort='low';
  change();
  await view.models.pick();
  assert.deepEqual(view.data.get(routeKey).route,selected);
  change();
  view.choices.push(r=>r.effort==='low');
  await view.models.pick();
  assert.equal(view.data.get(routeKey).route.effort,'low');
  assert.equal(client.turns.length,0);
});

test('two windows cannot dispatch to the same account while a turn is held',async t=>{
  const {view,client,end}=await runningCodex(t);
  const other=editor(new Map([[routeKey,structuredClone(view.data.get(routeKey))]]),new Map(),storageFor(view.data));
  await assert.rejects(other.models.send(request('other window')),/Reserved/);
  assert.equal(other.result(),undefined);
  assert.equal(client.turns.length,1);
  let details;
  ui.showQuickPick=async rows=>{details=rows.map(row=>row.detail).join(' ');};
  const actions=ui.showQuickPick;
  ui.showQuickPick=async rows=>rows.find(row=>row.action==='compare')||actions(rows);
  await other.models.pick();
  assert.match(details,/Reserved/);
  end('completed');
  await view.done();
  await other.models.pick();
  assert.match(details,/Recheck usage/);
  client.hang=false;
  await delay(5);
  await other.models.send(request('other window'));
  await other.done();
  assert.equal(client.turns.length,2);
});

test('a blocked preflight allows a checked local fallback without replaying the prompt',async t=>{
  const local=await service(t),view=editor(),client=nativeClient(t,'codex');
  await selectLocal(view);
  view.inputs.push('Small preset');
  await pick(view,'save');
  await selectNative(view,'codex');
  client.used=100;
  ui.showWarningMessage=async(msg,opts,button,...more)=>{
    if (msg.startsWith('Codex limit reached')) {
      assert(more.includes('Choose local preset…'));
      return 'Choose local preset…';
    }
    return button;
  };
  view.choices.push(row=>row.action==='local');
  await view.models.send(request('blocked prompt'));
  await waitFor(()=>view.data.get(routeKey).route.name==='fixture:1');
  const attempt=await view.done('not sent');
  assert.equal(attempt.route.provider,'codex');
  assert.equal(attempt.messages.at(-1).content,'blocked prompt');
  assert.equal(view.data.get(routeKey).route.limit,2048);
  assert.equal(view.data.get(routeKey).route.effort,'low');
  assert.equal(client.turns.length,0);
  assert.deepEqual(local.chat,[]);
});

test('a blocked follow-up stays bound to the original account without fallback actions',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  await view.models.send(request('first'));
  const parent=await view.done();
  client.used=100;
  const decisions=[];
  ui.showWarningMessage=async(msg,options,button)=>{
    decisions.push(msg);
    return button;
  };
  view.inputs.push('more detail');
  view.choices.push(row=>row.do==='follow');
  await view.models.attempt(parent.id);
  const blocked=await view.done('not sent');
  assert.equal(blocked.parentId,parent.id);
  assert.equal(blocked.route.digest,parent.route.digest);
  assert(!decisions.some(msg=>msg.includes('Codex limit reached')));
  assert.equal(client.turns.length,1);
});

test('a limit offers explicit account review without retrying or sending to the alternative',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  const prior=view.data.get(routeKey).route;
  view.choices.push(r=>r.action==='save');
  view.inputs.push('Alternative');
  await view.models.pick();
  client.email='other@example.invalid';
  await selectNative(view,'codex');
  assert.notEqual(view.data.get(routeKey).route.digest,prior.digest);
  client.used=100;
  const approvals=[];
  ui.showWarningMessage=async (_,opts,button)=>{
    const action=button||opts;
    approvals.push(action);
    return action;
  };
  view.choices.push(r=>r.item?.eligible);
  await view.models.send(request('preserve this draft'));
  await waitFor(()=>view.data.get(routeKey).route.digest===prior.digest);
  assert.equal((await view.done('not sent')).messages[0].content,'preserve this draft');
  assert.deepEqual(approvals,['Send once','Compare saved quotas…','Pin account']);
  assert.equal(client.turns.length,0);
  assert.equal(view.data.get(key).length,1);
});

test('stopping a pending paid catalog check cancels before a message can be submitted',async t=>{
  const view=editor();
  let calls=0,pending;
  mockAPI=(opts,respond)=>{
    const req=new EventEmitter();
    req.end=()=>{
      assert.equal(opts.method,'GET');
      if (++calls===1) return respond(Object.assign(Readable.from([
        JSON.stringify({data:[{id:'claude-fixture'}]})
      ]),{statusCode:200}));
      pending=opts.signal;
      pending.addEventListener('abort',()=>req.emit('error',new Error('aborted')),{once:true});
    };
    return req;
  };
  t.after(()=>{mockAPI=undefined;});
  view.inputs.push('synthetic','sk-ant-'+'c'.repeat(16));
  view.choices.push(r=>r.provider==='anthropic',r=>r.item?.name==='claude-fixture');
  await view.models.pick();
  await view.models.send(request('do not send'));
  await waitFor(()=>pending);
  await view.models.stop();
  assert.equal(pending.aborted,true);
  assert.match((await view.done('not sent')).note,/Cancelled before dispatch/);
  assert.equal(calls,2);
});

test('caller cancellation belongs to one request, settles once and cannot stop a later stream',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  let settled=0;
  const onSettled=()=>{settled++;};
  await assert.rejects(view.models.send({...request('early'),signal:AbortSignal.abort(),onSettled}),/stopped/);
  assert.equal(settled,1);
  const first=new AbortController(),second=new AbortController();
  await view.models.send({...request('complete'),signal:first.signal,onSettled});
  await view.done();
  assert.equal(settled,2);
  local.mode='hang';
  await view.models.send({...request('waiting'),signal:second.signal,onSettled});
  await waitFor(()=>view.result()?.state==='running');
  first.abort();
  assert(view.models.status().busy);
  second.abort();
  const interrupted=await view.done('unknown');
  assert.equal(settled,3);
  view.choices.push(r=>r.do==='review');
  await view.models.attempt(interrupted.id);
  assert(view.result().reviewed);
  await assert.rejects(view.models.attempt('stale-id'),/no longer available/);
  assert.equal(local.chat.length,2);
});

test('a reset wait survives restart and blocks only its own account, without a queued send',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  client.used=100;
  await selectNative(view,'codex');
  view.choices.push(r=>r.action==='wait');
  await view.models.pick();
  assert(!view.models.status().enabled);
  const restored=editor(view.data);
  assert.match(restored.models.status().detail,/paused until/);
  await assert.rejects(restored.models.send(request('hold')),/paused/);
  client.used=1;
  client.email='another@example.invalid';
  await selectNative(restored,'codex');
  assert(restored.models.status().enabled);
  client.email='synthetic@example.invalid';
  client.used=100;
  restored.inputs.push('Fixture');
  restored.choices.push(r=>r.provider==='codex' && !r.reuse,r=>!r.home,r=>r.item?.name==='codex-fixture',r=>r.effort==='high');
  await restored.models.pick();
  assert(!restored.models.status().enabled);
  restored.choices.push(r=>r.action==='wait');
  await restored.models.pick();
  assert(restored.models.status().enabled);
  assert.equal(client.turns.length,0);
});

test('manual planning proposes compatible effort and applies a lower output cap after checking the local model',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  view.choices.push(r=>r.action==='plan',r=>r.id==='deep',r=>r.limit===512,r=>r.keep===false,r=>r.row?.current);
  await view.models.pick();
  const route=view.data.get(routeKey).route;
  assert.equal(route.effort,'high');
  assert.equal(route.limit,512);
  assert.match(route.source,/task plan/);
  assert.equal(local.chat.length,0);
  local.digest='b'.repeat(64);
  view.choices.push(r=>r.id==='quick',r=>r.limit===2048,r=>r.keep===false,r=>r.row?.current);
  await assert.rejects(view.models.plan(),/digest/);
  assert.deepEqual(view.data.get(routeKey).route,route);
});

async function adviceSetup(t) {
  const local=await service(t),view=editor();
  await selectLocal(view);
  view.inputs.push('Private preset title');
  view.choices.push(r=>r.action==='save');
  await view.models.pick();
  view.choices.push(r=>r.action==='limit',r=>r.limit===512);
  await view.models.pick();
  function run() {
    view.choices.push(r=>r.id==='deep',r=>r.limit===2048,r=>r.keep===false,r=>r.advice,r=>r.row.current);
    view.inputs.push('Review a long function');
    return view.models.plan();
  }
  return {view,local,run};
}

test('approved local advice uses a single bounded text call and requires a second decision to pin',async t=>{
  const {view,local,run}=await adviceSetup(t);
  local.vote='B';
  await run();
  assert.equal(local.chat.length,1);
  const body=local.chat[0];
  assert.equal(body.options.num_predict,32);
  assert.equal(body.messages.length,1);
  assert(!body.tools);
  const text=body.messages[0].content;
  assert.match(text,/Review a long function/);
  assert(!text.includes('Private preset title'));
  assert(!text.includes('fixture:1'));
  assert(Buffer.byteLength(text)<=2048);
  assert.deepEqual(view.warnings.map(r=>r.button),['Ask locally once','Verify and pin']);
  assert.equal(view.data.get(routeKey).route.limit,2048);
  assert.match(view.data.get(routeKey).route.source,/local adviser/);
  assert(!JSON.stringify([...view.data]).includes('Review a long function'));
  assert.equal(view.result(),undefined);
});

test('dismissing advice or declining a proposed selection preserves the original route',async t=>{
  const {view,local,run}=await adviceSetup(t);
  const before=view.data.get(routeKey).route;
  const count=local.requests.length;
  ui.showWarningMessage=async()=>undefined;
  await run();
  assert.equal(local.requests.length,count);
  ui.showWarningMessage=async(_,opts,button)=>button==='Ask locally once'?button:undefined;
  local.vote='B';
  await run();
  assert.equal(local.chat.length,1);
  assert.deepEqual(view.data.get(routeKey).route,before);
});

test('invalid advice cannot construct a route, invoke tools, or trigger a retry',async t=>{
  const {view,local,run}=await adviceSetup(t);
  const before=view.data.get(routeKey).route;
  local.vote='{"model":"external","tools":["shell"]}';
  await assert.rejects(run(),/Invalid local/);
  assert.equal(local.chat.length,1);
  assert.deepEqual(view.data.get(routeKey).route,before);
  local.vote='D';
  await assert.rejects(run(),/outside/);
  assert.equal(local.chat.length,2);
  local.disabled=false;
  await assert.rejects(run(),/cloud disabled/);
  assert.equal(local.chat.length,2);
  assert.deepEqual(view.data.get(routeKey).route,before);
});

test('cancelling a local adviser retains uncertainty and never retries automatically',async t=>{
  const {view,local,run}=await adviceSetup(t);
  local.mode='hang';
  let cancel;
  ui.withProgress=async(_,job)=>job({},{onCancellationRequested:f=>{cancel=f;return {dispose(){}};}});
  const pending=run();
  await waitFor(()=>local.chat.length===1);
  cancel();
  await assert.rejects(pending,/unconfirmed/);
  assert.equal(view.data.get('ucli.ide.models.adviser.v1.p').state,'unknown');
  assert.equal(view.data.get(routeKey).route.limit,512);
  assert.equal(local.chat.length,1);
  ui.showWarningMessage=async(_,opts)=>{assert.match(opts.detail,/unknown outcome/);};
  await run();
  assert.equal(local.chat.length,1);
});

test('fresh refusal during planning updates stale account capacity without changing settings or sending',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  const before=view.data.get(routeKey).route;
  client.used=100;
  view.choices.push(r=>r.id==='deep',r=>r.limit===null,r=>r.keep===true,r=>r.row?.current);
  await assert.rejects(view.models.plan(),/blocked/);
  const after=view.data.get(routeKey).route;
  assert.equal(after.quota.blocked,true);
  assert.equal(after.source,before.source);
  assert.equal(after.digest,before.digest);
  assert.equal(client.turns.length,0);
});

test('provider capabilities are passive, project-local and explicit about unsupported optional runtimes',async()=>{
  const view=editor();
  const report=view.models.connectionStatus();
  assert.equal(report.api,1);
  assert.equal(report.selection,null);
  assert.deepEqual(report.providers.map(r=>r.id),['codex','claude','ollama','anthropic','agy','muse']);
  assert(report.providers.every(r=>r.check==='unchecked'&&r.checkedAt===null));
  const agy=report.providers.find(r=>r.id==='agy'),muse=report.providers.find(r=>r.id==='muse');
  assert(agy.capabilities.terminal);
  assert(!muse.capabilities.terminal);
  for(const p of [agy,muse]){
    assert(!p.allowed&&!p.capabilities.text&&!p.capabilities.exactResume&&!p.capabilities.remoteCancellation);
  }
  view.choices.push(r=>r.action==='diagnostics',r=>r.provider?.id==='muse',r=>r.action==='details');
  await view.models.connections();
  assert.equal(view.choices.length,0);
  assert.equal(view.data.size,0);
  workspace.isTrusted=false;
  try{
    assert.throws(()=>view.models.connectionStatus(),/Trust/);
    assert.throws(()=>view.models.attemptStatus(),/Trust/);
  }finally{workspace.isTrusted=true;}
});

test('version evidence survives signed-out and unsupported native checks without declaring account access',async t=>{
  const view=editor(),client=nativeClient(t,'claude');
  const info=()=>view.models.connectionStatus().providers.find(r=>r.id==='claude');
  client.version='2.1.1';
  await assert.rejects(selectNative(view,'claude'),/2.1.268/);
  assert.equal(info().application,'responded');
  assert.equal(info().versionSupport,'unsupported');
  assert.equal(info().check,'failed');
  assert.equal(info().account,'unverified');
  assert.equal(client.children.length,1);
  client.version='2.1.268';client.loggedIn=false;
  view.inputs.length=0;view.choices.length=0;
  await assert.rejects(selectNative(view,'claude'),/subscription login/);
  assert.equal(info().versionSupport,'compatible');
  assert.equal(info().account,'unverified');
  assert.equal(info().version,'2.1.268');
  assert.equal(client.turns.length,0);
  assert.equal(view.models.connectionStatus().selection,null);
});

test('catalog metadata is isolated by project and a cached browser issues no network request',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  const before=local.requests.length;
  const row=()=>view.models.connectionStatus().providers.find(p=>p.id==='ollama');
  assert.equal(row().cachedCount,1);
  assert.equal(row().binding,'matches weights');
  view.choices.push(r=>r.provider?.id==='ollama',r=>r.action==='cache',r=>r.label==='fixture:1');
  await view.models.diagnostics();
  assert.equal(view.choices.length,0);
  assert.equal(local.requests.length,before);
  view.p.id='second-project';
  assert.equal(row().cachedCount,null);
  assert.equal(row().check,'unchecked');
  view.p.id='p';
  local.disabled=false;
  await assert.rejects(view.models.send(request('local')),/cloud disabled/);
  assert.equal(row().check,'disabled');
  assert.equal(row().version,'1.2.3');
  assert.equal(row().application,'responded');
  assert.equal(row().binding,'unverified');
  assert.equal(local.chat.length,0);
});

for(const outcome of ['failed','interrupted'])test('only an acknowledged Codex '+outcome+' turn retains a terminal outcome',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  client.outcome=outcome;
  await selectNative(view,'codex');
  await view.models.send(request('private synthetic message'));
  const run=await view.done(outcome);
  assert(view.snapshots.some(row=>row.state==='accepted'&&row.acceptedAt));
  const api=view.models.attemptStatus();
  assert.equal(api.api,1);
  const row=api.attempts[0];
  assert.equal(row.state,outcome);
  assert(row.dispatchedAt&&row.acceptedAt&&row.firstTextAt&&row.endedAt);
  assert(row.hasText&&!row.canSteer&&!row.canFollow&&!row.canRequestResume);
  assert.equal(row.id,run.id);
  const text=JSON.stringify([api,view.models.connectionStatus()]);
  for(const privateText of [run.route.name,run.route.profile.label,run.route.digest,run.answer,run.sessionId,run.turnId,
    run.messages[0].content,client.email,'profile.exe'])assert(!text.includes(privateText));
  const restored=editor(view.data);
  assert.equal(restored.models.attemptStatus().attempts[0].state,outcome);
  assert.equal(client.turns.length,1);
});

test('local-only project permission blocks native inspection, presets and execution across restart',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  view.inputs.push('Private profile');
  view.choices.push(r=>r.action==='save');
  await view.models.pick();
  const before=client.children.length;
  view.choices.push(r=>r.action==='policy',r=>r.policy==='local');
  await view.models.pick();
  const restored=editor(view.data);
  assert.equal(restored.models.connectionStatus().policy,'local');
  assert.equal(restored.models.connectionStatus().presetCount,1);
  assert(!restored.models.status().enabled);
  await assert.rejects(restored.models.send(request('no')),/permissions/);
  restored.choices.push(r=>r.action==='inspect',r=>r.action==='apply',r=>r.provider==='codex');
  await assert.rejects(restored.models.connections(),/permissions/);
  await assert.rejects(restored.models.pick(),/permissions/);
  await assert.rejects(restored.models.pick(),/permissions/);
  assert.equal(client.children.length,before);
});

test('start fresh reviews only the selected prompt and never silently replays follow-up context',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  await view.models.send(request('first'));
  const original=await view.done();
  view.choices.push(r=>r.do==='follow');
  view.inputs.push('second');
  await view.models.attempt(original.id);
  const second=await view.done();
  assert.equal(second.messages.length,3);
  view.choices.push(r=>r.do==='fresh');
  await view.models.attempt(second.id);
  const fresh=await view.done();
  assert.equal(fresh.parentId,undefined);
  assert.equal(view.warnings.at(-1).button,'Send again');
  assert.deepEqual(local.chat[2].messages,[{role:'user',content:'second'}]);
});

test('only scoped Codex notifications add safe, live activity and the output panel opens on demand',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  client.silent=true;
  client.hang=true;
  await selectNative(view,'codex');
  await view.models.send(request('observe progress'));
  const latest=()=>view.models.messages('conversation').at(-1);
  await waitFor(()=>view.result()?.state==='accepted');
  assert.match(latest().note,/Waiting for the first text/);
  assert.deepEqual(view.show,[]);
  const item={type:'commandExecution',command:'PRIVATE-ARG',cwd:'PRIVATE-PATH',aggregatedOutput:'PRIVATE-LOG'};
  client.emitTurn('item/started',{threadId:'different-thread',item});
  client.emitTurn('item/started',{turnId:'another-turn',item});
  client.emitTurn('item/started',{turn:{id:'conflicting-turn'},item});
  client.emitTurn('item/started',{turnId:undefined,item});
  client.emitTurn('item/started',{item:{type:'PRIVATE-KIND'}});
  client.emitTurn('item/started',{item:{type:'reasoning',text:'PRIVATE-REASONING'}});
  client.emitTurn('item/commandExecution/requestApproval',{item},77);
  client.emitTurn('item/started',{item});
  await waitFor(()=>view.result()?.activity?.length===1);
  assert.equal(client.denied.id,77);
  assert.equal(client.denied.error.code,-32601);
  assert.equal(latest().state,'running');
  assert.match(latest().events.at(-1),/Codex · Command started/);
  assert.match(latest().note,/Waiting for text/);
  assert.deepEqual(view.show,[]);
  assert.deepEqual(view.models.messages('other'),[]);
  view.choices.push(r=>r.do==='stream');
  await view.models.attempt(latest().id);
  assert.deepEqual(view.show,[true]);
  client.emitTurn('item/completed',{item});
  await waitFor(()=>view.renders.at(-1)?.events.at(-1).endsWith('Command ended'));
  client.emitTurn('item/agentMessage/delta',{delta:'Visible reply'});
  client.emitTurn('item/started',{item:{type:'mcpToolCall',server:'PRIVATE-HOST',arguments:'PRIVATE-ARGS'}});
  client.emitTurn('error',{error:{message:'PRIVATE-ERROR'}});
  client.emitTurn('thread/tokenUsage/updated',{tokenUsage:{last:{inputTokens:'PRIVATE-COUNT',outputTokens:4}}});
  client.emitTurn('turn/completed',{turn:{id:'turn-1',status:'failed',error:{message:'PRIVATE-ERROR'}}});
  const done=await view.done('failed');
  assert.equal(done.answer,'Visible reply');
  assert.match(latest().note,/Input unknown · output 4 tokens/);
  assert.deepEqual(latest().events.map(s=>s.slice(s.indexOf(' · ')+3)),[
    'Preparing','Dispatch recorded','Accepted','Codex · Command started','Codex · Command ended',
    'First text','Codex · MCP tool started','Codex reported an error','Failed'
  ]);
  assert(!JSON.stringify([[...view.data],view.warnings,view.renders,view.output,view.snapshots]).includes('PRIVATE-'));
  const restored=editor(view.data);
  assert.deepEqual(restored.models.messages('conversation').at(-1),latest());
  assert.equal(client.turns.length,1);
});

test('rapid activity is bounded, durable during a pause and superseded by the final receipt',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  client.hang=true;
  await selectNative(view,'codex');
  await view.models.send(request('checkpoint'));
  await waitFor(()=>view.result()?.answer==='first');
  for(let i=0;i<50;i++){
    client.emitTurn('item/started',{item:{type:'webSearch',query:'PRIVATE-SEARCH'}});
    client.emitTurn('item/completed',{item:{type:'webSearch',result:'PRIVATE-RESULT'}});
  }
  // Hold the trailing save while the turn ends. The final write must wait
  // behind it, even though the provider has already reported completion.
  let release,checkpoint;
  const slow=new Promise(resolve=>{release=resolve;});
  view.storage.beforeWrite=async(k,value)=>{
    if(k===key&&value[0].state==='running'&&value[0].answer==='first chunk'){
      checkpoint=new Map([[key,structuredClone(value)]]);
      await slow;
    }
  };
  try {
    client.emitTurn('item/agentMessage/delta',{delta:' chunk'});
    await waitFor(()=>checkpoint);
    assert.equal(checkpoint.get(key)[0].activity.length,6);
    assert(!JSON.stringify(checkpoint.get(key)).includes('PRIVATE-'));
    assert(view.snapshots.length<15);
    assert(view.renders.length<10);
    client.emitTurn('turn/completed',{turn:{id:'turn-1',status:'completed'}});
    await waitFor(()=>view.models.messages('conversation')[0].state==='finished');
    assert.equal(view.result().state,'running');
    assert(view.models.status().busy);
  } finally { release(); }
  await view.done();
  const saved=view.models.messages('conversation')[0];
  assert.equal(saved.events.length,11);
  assert(saved.events.at(-1).endsWith('Finished'));
  const recovered=editor(checkpoint).models.messages('conversation')[0];
  assert.equal(recovered.state,'unknown');
  assert.equal(recovered.answer,'first chunk');
  assert(recovered.events.at(-1).endsWith('Web search ended'));
  assert.deepEqual(editor(view.data).models.messages('conversation'),[saved]);
});

test('unexpected native errors are replaced before retention, warnings, status or display',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  await selectNative(view,'codex');
  t.mock.method(fakeFS,'realpath',async()=>{throw new Error('PRIVATE-LOCAL-PATH');});
  await view.models.send(request('redacted'));
  const run=await view.done('not sent');
  assert.equal(run.note,'Request not sent. Check the connection and settings.');
  assert(!JSON.stringify([[...view.data],view.warnings,view.output,view.models.messages('conversation')]).includes('PRIVATE-'));
  assert.deepEqual(client.turns,[]);
});

test('completed local turns show token counts and interrupted partial streams keep timestamps after restart',async t=>{
  const local=await service(t),view=editor();
  await selectLocal(view);
  await view.models.send(request('first'));
  await view.done();
  const first=view.models.messages('conversation')[0];
  assert.match(first.note,/Input 12 · output 3 tokens · stop/);
  assert(first.events[0].endsWith('Preparing')&&first.events.at(-1).endsWith('Finished'));
  local.mode='hang';
  await view.models.send(request('next'));
  await waitFor(()=>view.result()?.answer==='partial');
  const partial=view.models.messages('conversation').at(-1);
  assert.match(partial.note,/Receiving/);
  assert(partial.events.at(-1).endsWith('First text'));
  await view.models.stop();
  await view.done('unknown');
  const current=view.models.messages('conversation');
  assert.deepEqual(view.show,[]);
  assert(current.at(-1).events.at(-2).endsWith('Stop requested'));
  assert(current.at(-1).events.at(-1).endsWith('Outcome uncertain'));
  assert.match(current.at(-1).note,/unconfirmed/);
  assert.deepEqual(editor(view.data).models.messages('conversation'),current);
  assert.equal(local.chat.length,2);
});

test('no-output accepted turn stays stoppable and loss of its listener is never a confirmed interruption',async t=>{
  const view=editor(),client=nativeClient(t,'codex');
  client.silent=true;
  client.hang=true;
  await selectNative(view,'codex');
  await view.models.send(request('waiting for initial text'));
  await waitFor(()=>view.result()?.state==='accepted');
  const live=view.models.attemptStatus().attempts[0];
  assert.equal(live.state,'accepted');
  assert(live.canStop&&live.acceptedAt&&!live.firstTextAt);
  await view.models.stop();
  await view.done('unknown');
  const lost=view.models.attemptStatus().attempts[0];
  assert(lost.canReview&&!lost.canStop&&lost.stopRequestedAt);
  assert.equal(client.turns.length,1);
});

test('launcher inspection uses only synthetic candidate metadata and cannot admit an optional runtime',async t=>{
  const view=editor();
  const prior=process.env.PATH;
  process.env.PATH=fixture;
  const roots=workspace.workspaceFolders;
  workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:path.resolve('synthetic-workspace')}}];
  t.after(()=>{process.env.PATH=prior;workspace.workspaceFolders=roots;});
  const files=[];
  t.mock.method(fakeFS,'access',async()=>{});
  fakeFS.lstat=async file=>{
    assert.equal(path.dirname(file),fixture);
    files.push(path.basename(file));
    return {isFile:()=>true,isSymbolicLink:()=>false};
  };
  t.after(()=>{delete fakeFS.lstat;});
  ui.showInformationMessage=async(_,options,button)=>button;
  view.choices.push(r=>r.agent?.command==='muse');
  const {nativeConnections}=require('../extension/models-native');
  await nativeConnections();
  assert(files.some(file=>file.startsWith('agy')));
  assert(files.some(file=>file.startsWith('muse')));
  const optional=view.models.connectionStatus().providers.filter(p=>['muse','agy'].includes(p.id));
  assert.equal(optional.length,2);
  for(const provider of optional){
    assert.equal(provider.application,'candidate found');
    assert.equal(provider.check,'unchecked');
    assert.equal(provider.account,'unsupported');
    assert(!provider.capabilities.text&&!provider.capabilities.exactResume);
  }
  assert(!JSON.stringify(optional).includes(fixture));
});
