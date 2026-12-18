'use strict';
// In-memory protocols only. Never launch a provider or inspect the user's environment.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {environment} = require('../extension/models-process');
const codex = require('../extension/models-codex');
const claude = require('../extension/models-claude');
const paid = require('../extension/models-paid');

const cwd = path.resolve('synthetic','study');
const model = 'fixture-model';
const auth = {account:{type:'chatgpt',planType:'plus',email:'f@example.invalid',workspaceName:'synthetic'}};
const binding = codex.account(auth).account;
const threadId = 'thread-fixture',turnId = 'turn-fixture';
const item = {id:threadId,cwd,modelProvider:'openai',turns:[{id:'turn-previous',status:'completed'}]};
const ack = {thread:item,cwd,model,modelProvider:'openai',approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}};

function rpcFixture(changes={}) {
  const calls=[], frames=[], records=[], content=[];
  const profile = {
    initialize:{userAgent:'test_ide/0.125.0 (synthetic)'},
    'config/read':{config:{model_provider:'openai'}},
    'account/read':auth,
    'account/rateLimits/read':{rateLimits:{primary:{usedPercent:31,windowDurationMins:300}}},
    'model/list':{data:[{model,supportedReasoningEfforts:[{reasoningEffort:'medium'}]},{model:'hidden',hidden:true}]},
    'thread/start':ack,'thread/resume':ack,'turn/start':{turn:{id:turnId}},...changes
  };
  const rpc = {
    notify(){}, call:async (method,params)=>{
      calls.push({method,params});
      assert(Object.hasOwn(profile,method));
      return profile[method];
    },
    next:async()=>{ assert(frames.length,'missing completion'); return frames.shift(); }
  };
  const options={route:{name:model,effort:'medium',digest:binding},signal:new AbortController().signal,cwd,
    text:'synthetic prompt',started:async r=>records.push(r),beforeSend:async r=>records.push(r),
    checkActive(){},onContent:async t=>content.push(t)};
  frames.push(
    {method:'item/agentMessage/delta',params:{threadId:'other',turnId,delta:'wrong'}},
    {method:'item/agentMessage/delta',params:{threadId,turnId:'other',delta:'wrong'}},
    {method:'item/reasoning/delta',params:{threadId,turnId,delta:'hidden'}},
    {method:'item/agentMessage/delta',params:{threadId,turnId,delta:'correct'}},
    {method:'thread/tokenUsage/updated',params:{threadId,turnId,tokenUsage:{last:{inputTokens:3,outputTokens:5}}}},
    {method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}}
  );
  return {rpc,options,calls,frames,records,content};
}

test('profile launch strips implicit API keys, overrides, helper processes and ambient provider homes',()=>{
  const parent = {PATH:'system',CODEX_HOME:'wrong',OPENAI_API_KEY:'fixture',ANTHROPIC_BASE_URL:'fixture',
    NODE_OPTIONS:'fixture',CLAUDE_CODE_OAUTH_TOKEN:'fixture',CLAUDE_CONFIG_DIR:'wrong'};
  const env = environment({provider:'codex',home:cwd},parent);
  assert.deepEqual(env,{PATH:'system',CODEX_HOME:cwd});
  const second = environment({provider:'claude',home:cwd},parent);
  assert.equal(second.CLAUDE_CONFIG_DIR,cwd);
  assert(!JSON.stringify(second).includes('fixture'));
});

test('Codex catalog and plan omit raw identities and provide observed usage',async()=>{
  const {rpc} = rpcFixture();
  const info = await codex.check(rpc);
  assert.deepEqual(info.items,[{name:model,efforts:['medium']}]);
  assert.match(info.usage,/69%/);
  assert(!JSON.stringify(info).includes('example.invalid'));
  assert.notEqual(codex.account({account:{...auth.account,workspaceName:'other'}}).account,binding);
  assert(codex.limits({rateLimits:{secondary:{usedPercent:100}}}).blocked);
  assert.equal(codex.limits(null).usage,'Quota unknown');
});

test('Codex rejects non-subscription identities, active external tools and custom endpoints',async()=>{
  assert.throws(()=>codex.account({account:{type:'apiKey'}}));
  for (const extra of [{mcp_servers:{test:{}}},{plugins:{test:{enabled:true}}},
    {chatgpt_base_url:'https://example.invalid'},{features:{hooks:true}}]) {
    const {rpc} = rpcFixture({'config/read':{config:{model_provider:'openai',...extra}}});
    await assert.rejects(codex.check(rpc),/dedicated Codex profile/);
  }
});

test('Codex read-only turn streams matching events once and stores native references',async()=>{
  const f = rpcFixture();
  const result = await codex.send(f.rpc,f.options);
  assert.deepEqual(result,{input:3,output:5,reason:'completed'});
  assert.deepEqual(f.content,['correct']);
  assert.deepEqual(f.records,[{sessionId:threadId,cwd},{turnId}]);
  const turns=f.calls.filter(r=>r.method==='turn/start');
  assert.equal(turns.length,1);
  assert.equal(turns[0].params.approvalPolicy,'never');
  assert.deepEqual(turns[0].params.sandboxPolicy,{type:'readOnly',networkAccess:false});
  assert.equal(turns[0].params.effort,'medium');
  assert.equal(turns[0].params.input[0].text,'synthetic prompt');
});

test('Codex cannot dispatch under a changed identity, policy, model or working folder',async()=>{
  for (const override of [{sandbox:{type:'workspaceWrite'}},{sandbox:{type:'readOnly',networkAccess:true}},
    {model:'other'},{cwd:path.join(cwd,'other')},{thread:{...item,id:null}},{approvalPolicy:'on-request'}]) {
    const f=rpcFixture({'thread/start':{...ack,...override}});
    await assert.rejects(codex.send(f.rpc,f.options));
    assert(!f.calls.some(c=>c.method==='turn/start'));
  }
  const f=rpcFixture({'account/read':{account:{...auth.account,email:'other@example.invalid'}}});
  await assert.rejects(codex.send(f.rpc,f.options),/account changed/);
  assert(!f.calls.some(c=>c.method==='turn/start'));
});

test('resume only accepts the exact latest completed turn, folder and session ID',async()=>{
  for (const override of [{sessionId:'other-session'},{turnId:'different-turn'},{cwd:path.join(cwd,'other')},{turnId:undefined},{}]) {
    const f=rpcFixture();
    f.options.parent={cwd,sessionId:threadId,turnId:'turn-previous',...override};
    if (Object.keys(override).length) {
      await assert.rejects(codex.send(f.rpc,f.options));
      assert(!f.calls.some(c=>c.method==='turn/start'));
    } else {
      await codex.send(f.rpc,f.options);
      assert.equal(f.calls[0].method,'thread/resume');
      assert.equal(f.calls[0].params.threadId,threadId);
    }
  }
});

test('Claude requires authenticated subscription, profile directory and no implicit API route',()=>{
  const status={loggedIn:true,authMethod:'claude.ai',email:'f@example.invalid',configDirectory:cwd,
    subscriptionType:'max',apiProvider:'firstParty'};
  assert.equal(claude.identity(status,{home:cwd}).plan,'max');
  for (const patch of [{loggedIn:false},{authMethod:'oauth_token'},{authMethod:'api_key'},
    {apiProvider:'thirdParty'},{configDirectory:path.join(cwd,'wrong')},{email:null}])
    assert.throws(()=>claude.identity({...status,...patch},{home:cwd}));
  const args=claude.argumentsFor({name:'claude-fixture',effort:'high'},'selected');
  for (const flag of ['--restricted','--strict-mcp-config','--no-session-persistence','--disable-slash-commands']) assert(args.includes(flag));
  assert.equal(args[args.indexOf('--tools')+1],'');
  assert.equal(args[args.indexOf('--permission-mode')+1],'dontAsk');
  assert.throws(()=>claude.argumentsFor({name:'--settings'},'bad'));
});

test('Claude ignores thinking fields and refuses changed session IDs, tools and failed outcomes',async()=>{
  const init={type:'system',subtype:'init',session_id:'s',model:'claude-fixture',tools:[],apiKeySource:'none'};
  const finish={type:'result',session_id:'s',subtype:'success',result:'answer',usage:{input_tokens:3,output_tokens:2}};
  const answer=[];
  const options={route:{name:'claude-fixture'},started:async()=>{},onContent:async t=>answer.push(t)};
  function io(events) { return {line:async()=>events.length ? JSON.stringify(events.shift()) : null,exited:Promise.resolve(0)}; }
  const result=await claude.readClaude(io([init,
    {type:'stream_event',event:{delta:{type:'thinking_delta',text:'ignore'}}},
    {type:'stream_event',event:{delta:{type:'text_delta',text:'answer'}}},finish]),'s',options);
  assert.deepEqual(answer,['answer']);
  assert.equal(result.output,2);
  for (const events of [[init,{...finish,is_error:true}],[{...init,tools:['Bash']},finish],
    [init,{...finish,session_id:'wrong'}],[init],[finish],[init,init,finish],[init,finish,finish],
    [init,{type:'assistant',message:{model:'different'}},finish],
    [init,{type:'assistant',message:{model:'claude-fixture',content:[{type:'tool_use'}]}},finish],
    [init,{type:'stream_event',event:{type:'message_start',message:{model:'different'}}},finish],
    [init,{type:'stream_event',event:{content_block:{type:'tool_use'}}},finish],
    [{type:'stream_event',event:{delta:{type:'text_delta',text:'early'}}},init,finish],
    [init,finish,{type:'stream_event',event:{delta:{type:'text_delta',text:'late'}}}]])
    await assert.rejects(claude.readClaude(io(events),'s',options));
});

test('direct API parser verifies SSE framing, usage, model identity and final completion',async()=>{
  const serialize=events=>events.map(event=>'data: '+JSON.stringify(event)+'\r\n\r\n').join('');
  const events=[{type:'message_start',message:{model:'claude-fixture',id:'m',usage:{input_tokens:10}}},
    {type:'content_block_delta',delta:{type:'text_delta',text:'hello'}},
    {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:4}},
    {type:'message_stop'}];
  const wire=serialize(events);
  const stream=[wire.slice(0,31),wire.slice(31)];
  let answer='';
  const result=await paid.parseEvents(stream,{name:'claude-fixture'},async()=>{},async t=>{answer+=t;});
  assert.equal(answer,'hello');
  assert.deepEqual(result,{input:10,output:4,reason:'end_turn'});
  await assert.rejects(paid.parseEvents(stream,{name:'different'},async()=>{},async()=>{}));
  await assert.rejects(paid.parseEvents([serialize(events.slice(0,2))],{name:'claude-fixture'},async()=>{},async()=>{}));
});
