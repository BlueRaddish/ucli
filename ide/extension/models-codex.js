'use strict';

const {childIO,hash,samePath,parse} = require('./models-process');
const {codexEvent} = require('./models-events');
const policy = {type:'readOnly',networkAccess:false};
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{5,128}$/.test(id);
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}$/;
const args = [
  'app-server','--listen','stdio://',
  ...['features.hooks=false','features.shell_tool=false','features.apps=false',
    'features.multi_agent=false','features.shell_snapshot=false','features.plugins=false',
    'web_search="disabled"','sandbox_mode="read-only"','approval_policy="never"',
    'project_doc_max_bytes=0','model_provider="openai"'].flatMap(v=>['-c',v])
];

function client(profile,cwd,signal,turn) {
  const io = childIO(profile,args,cwd,signal,turn ? 600000 : 45000);
  const queue = [];
  let sequence = 0;
  async function next() {
    while (true) {
      const line = await io.line();
      if (line === null) throw new Error('Codex closed the protocol stream.');
      if (!line.trim()) continue;
      const message = parse(line);
      if (message.method && message.id != null) {
        io.send({id:message.id,error:{code:-32601,message:'UCLI does not grant tool or permission requests.'}});
        continue;
      }
      return message;
    }
  }
  async function call(method,params) {
    const id = ++sequence;
    io.send({method,id,params});
    for (;;) {
      const incoming = await next();
      if (incoming.id === id) {
        if (incoming.error) throw new Error('Codex rejected ' + method + '. Check the profile and client compatibility.');
        return incoming.result;
      }
      if (incoming.method && method === 'turn/start') {
        if (queue.length > 4096) throw new Error('Too many unbound Codex events.');
        queue.push(incoming);
      }
    }
  }
  return {call,notify:(method,params)=>io.send({method,params}),close:io.close,
    next:()=>queue.length ? queue.shift() : next()};
}

function account(value) {
  const a = value?.account;
  if (a?.type !== 'chatgpt' || typeof a.email !== 'string' || !a.email.includes('@') ||
      typeof a.planType !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(a.planType) || a.planType === 'unknown')
    throw new Error('Codex must report an identifiable ChatGPT login. Check the selected profile using Codex separately.');
  return {account:hash(JSON.stringify(['codex',a.email.toLowerCase(),a.workspaceName || '',a.planType])),plan:a.planType};
}

function limits(result) {
  const rate = result?.rateLimits;
  const reported = [rate?.primary,rate?.secondary].filter(w=>w != null);
  const windows = reported.filter(w=>Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100);
  const blocked = rate?.spendControlReached === true || reported.some(w=>Number.isFinite(w.usedPercent) && w.usedPercent >= 100);
  const quota = {blocked,windows:windows.length === reported.length ? windows.map(w=>({
    usedPercent:w.usedPercent,resetsAt:Number.isSafeInteger(w.resetsAt) ? w.resetsAt : null
  })) : []};
  return {blocked,quota,
    usage:windows.map(w=>{
      const reset = Number.isSafeInteger(w.resetsAt) ? ' · reset ' + new Date(w.resetsAt * 1000).toLocaleString() : '';
      return (w.windowDurationMins || '?') + ' min · ' + Math.max(0,100 - w.usedPercent) + '% left' + reset;
    }).join('\n') || 'Quota unknown'};
}

async function check(rpc,onVersion) {
  const hello = await rpc.call('initialize',{clientInfo:{name:'ucli_ide',title:'UCLI IDE',version:'1.0.0'},capabilities:{}});
  rpc.notify('initialized',{});
  const version = hello?.userAgent?.match(/(\d+\.\d+\.\d+(?:-[\w.-]+)?)/)?.[1];
  if (!version) throw new Error('Codex did not identify its version.');
  onVersion?.(version);
  const {config} = await rpc.call('config/read',{includeLayers:false});
  if (!config || config.model_provider !== 'openai' || config.features?.hooks === true ||
      config.features?.shell_tool === true || config.features?.apps === true ||
      config.features?.multi_agent === true || config.features?.plugins === true ||
      Object.values(config.mcp_servers || {}).some(server => server?.enabled !== false) ||
      Object.values(config.plugins || {}).some(plugin => plugin?.enabled === true) ||
      config.openai_base_url || config.model_providers?.openai || config.notify?.length ||
      config.chatgpt_base_url && !['https://chatgpt.com/backend-api','https://chatgpt.com/backend-api/'].includes(config.chatgpt_base_url))
    throw new Error('Use a dedicated Codex profile without active MCP servers, plugins, notifications or custom endpoints.');
  const identity = account(await rpc.call('account/read',{refreshToken:false}));
  let usage;
  const checkedAt = Date.now();
  try { usage = await rpc.call('account/rateLimits/read',{}); }
  catch (error) { if (!error.message.includes('rejected account/rateLimits/read')) throw error; }
  const page = await rpc.call('model/list',{modelProvider:'openai',includeHidden:false,limit:100});
  const items = (page?.data || []).filter(item=>!item.hidden && typeof item.model === 'string' && modelPattern.test(item.model) &&
    (!item.inputModalities || item.inputModalities.includes('text'))).map(item=>({
      name:item.model,efforts:(item.supportedReasoningEfforts || []).map(e=>e.reasoningEffort)
        .filter(value=>typeof value === 'string' && /^[a-z]{1,15}$/.test(value))
    }));
  if (!items.length) throw new Error('Codex returned no available text models.');
  return {...identity,version,items,...limits(usage),checkedAt};
}

function assertThread(result,route,cwd,parent) {
  const thread = result?.thread;
  if (!thread || !validId(thread.id) || !samePath(thread.cwd,cwd) || !samePath(result.cwd,cwd) ||
      result.model !== route.name || result.modelProvider !== 'openai' || thread.modelProvider !== 'openai' ||
      result.approvalPolicy !== 'never' || result.sandbox?.type !== 'readOnly' ||
      result.sandbox.networkAccess !== false || result.serviceTier === 'fast')
    throw new Error('Codex did not confirm the selected model, work folder and read-only policy.');
  if (parent) {
    const latest = thread.turns?.at(-1);
    if (thread.id !== parent.sessionId || !latest || latest.id !== parent.turnId || latest.status !== 'completed')
      throw new Error('The original Codex thread changed. Review it in the native client first.');
  }
}

async function send(rpc, options) {
  const {route,cwd,signal,parent,onContent,beforeSend,checkActive,started,text} = options;
  if (parent && (!validId(parent.sessionId) || !validId(parent.turnId) ||
      !samePath(parent.cwd,cwd))) throw new Error('No matching recorded Codex turn in this project.');
  const thread = await rpc.call(parent ? 'thread/resume' : 'thread/start', {
    ...(parent ? {threadId:parent.sessionId} : {ephemeral:false}),
    model:route.name,modelProvider:'openai',cwd,sandbox:'read-only',approvalPolicy:'never',
    config:{features:{hooks:false,shell_tool:false,apps:false,multi_agent:false},web_search:'disabled'}
  });
  assertThread(thread,route,cwd,parent);
  const threadId = thread.thread.id;
  const verifyAccount = async () => {
    if (account(await rpc.call('account/read',{refreshToken:false})).account !== route.digest)
      throw new Error('Codex account changed. Reconnect before sending again.');
  };
  await verifyAccount();
  await beforeSend({sessionId:threadId,cwd});
  checkActive();
  const result = await rpc.call('turn/start',{threadId,cwd,model:route.name,
    effort:route.effort ?? null,approvalPolicy:'never',sandboxPolicy:policy,
    input:[{type:'text',text,text_elements:[]}]});
  const turnId = result?.turn?.id;
  if (!validId(turnId)) throw new Error('Codex did not supply a turn ID.');
  await started({turnId});
  let usage, finalText = '', streamed = false;
  for (;;) {
    if (signal.aborted) throw new Error('Codex listener stopped.');
    const {id,method,params:p} = await rpc.next();
    if (id != null) continue;
    if (method === 'account/updated') throw new Error('Codex account updated during execution.');
    if (method === 'model/rerouted' && p?.threadId === threadId)
      throw new Error('Codex reported a model reroute. Review the native turn.');
    if (!p || p.threadId !== threadId || (p.turnId || p.turn?.id) !== turnId) continue;
    // Observe only notifications scoped to the accepted turn. Requests with
    // an id are rejected by client.next(), never answered by this listener.
    if (p.turnId === turnId && (p.turn == null || p.turn.id === turnId)) {
      const kind = codexEvent(method,p.item);
      if (kind) await options.onActivity?.(kind);
    }
    if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
      streamed = true;
      await onContent(p.delta);
    }
    if (method === 'item/completed' && p.item?.type === 'agentMessage' && typeof p.item.text === 'string')
      finalText = p.item.text;
    if (method === 'thread/tokenUsage/updated') usage = p.tokenUsage?.last;
    if (method === 'turn/completed') {
      if (p.turn?.id !== turnId) throw new Error('Codex completion identity mismatch.');
      if (['failed','interrupted'].includes(p.turn.status)) {
        await verifyAccount();
        return {outcome:p.turn.status,input:usage?.inputTokens ?? null,output:usage?.outputTokens ?? null,
          reason:'Codex reported '+p.turn.status};
      }
      if (p.turn.status !== 'completed' || p.turn.error) throw new Error('Codex did not confirm successful completion.');
      await verifyAccount();
      if (!streamed && finalText) await onContent(finalText);
      return {input:usage?.inputTokens ?? null,output:usage?.outputTokens ?? null,reason:'completed'};
    }
  }
}

async function withCodex(profile,cwd,signal,handler,turn=false,onVersion) {
  const rpc = client(profile,cwd,signal,turn);
  try { return await handler(await check(rpc,onVersion),rpc); }
  finally { rpc.close(); }
}

module.exports = {withCodex,send,account,limits,assertThread,check,args};
