'use strict';

const {childIO,hash,samePath,parse} = require('./models-process');
const {codexEvent} = require('./models-events');
const policy = {type:'readOnly',networkAccess:false};
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{5,128}$/.test(id);
const validSteer = text => typeof text === 'string' && Buffer.byteLength(text) <= 16*1024 &&
  !!text.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replace(/[\t\r\n]/g,''));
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
  let sequence = 0, identified = false;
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
  function write(method,params) {
    const id = ++sequence;
    io.send({method,id,params});
    return id;
  }
  async function call(method,params) {
    const id = write(method,params);
    for (;;) {
      const incoming = await next();
      if (incoming.method==='account/updated' && identified)
        throw Error('Codex account updated during execution.');
      if (incoming.id === id) {
        if (incoming.error) throw new Error('Codex rejected ' + method + '. Check the profile and client compatibility.');
        if (method==='account/read') identified=true;
        return incoming.result;
      }
      if (incoming.method && method === 'turn/start') {
        if (queue.length > 4096) throw new Error('Too many unbound Codex events.');
        queue.push(incoming);
      }
    }
  }
  return {call,write,notify:(method,params)=>io.send({method,params}),close:io.close,
    get queued(){return queue.length>0;},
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

// A control only writes. The existing turn listener remains the sole reader,
// including while a control is awaiting its reply. Acknowledgement never
// decides the original turn's outcome.
function turnControls(rpc,{signal,checkActive,bindControls},threadId,turnId) {
  let pending, bound=false, closed=false, interruptAccepted=false;
  function finish(error) {
    if (!pending) return;
    const request=pending;
    pending=undefined;
    clearTimeout(request.timer);
    if (error) request.reject(error);
    else request.resolve();
  }
  function close() {
    if (closed) return;
    closed=true;
    if (pending) finish(new Error('The Codex listener ended before the control was acknowledged. Its outcome is unknown.'));
    if (bound) {
      signal.removeEventListener('abort',close);
      bindControls(undefined);
    }
  }
  async function dispatch(method,params) {
    if (closed || signal.aborted || !bound || typeof rpc.write!=='function') throw new Error('Codex control unavailable.');
    if (pending) throw new Error('Another Codex control is awaiting acknowledgement.');
    if (interruptAccepted) throw new Error('Codex already acknowledged interruption. Wait for the turn outcome.');
    checkActive();
    let id;
    try { id=rpc.write(method,params); }
    catch { throw new Error('Could not deliver the Codex control. Its outcome is unknown.'); }
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(new Error('Codex control timed out. Its outcome is unknown.')),10000);
      pending={id,method,resolve,reject,timer};
    });
  }
  const actions={
    async steer(text) {
      if (!validSteer(text)) throw new Error('Enter nonblank text up to 16 KiB without control characters.');
      return dispatch('turn/steer',{threadId,expectedTurnId:turnId,input:[{type:'text',text,text_elements:[]}]});
    },
    async interrupt() { return dispatch('turn/interrupt',{threadId,turnId}); }
  };
  return {
    close,
    bind() {
      // Process any events that preceded turn/start's reply before offering
      // controls. An already completed turn must never become steerable.
      if (!bindControls || bound || closed || rpc.queued || typeof rpc.write!=='function') return;
      bound=true;
      signal.addEventListener('abort',close,{once:true});
      bindControls(actions);
    },
    reply({id,result,error}) {
      if (!pending || pending.id!==id) return;
      if (error!=null) return finish(new Error('Codex rejected '+pending.method+'. Check client support and the active turn.'));
      if (pending.method==='turn/steer') {
        if (result?.turnId!==turnId || result.threadId!=null && result.threadId!==threadId)
          return finish(new Error('Codex did not confirm steering the selected turn.'));
      } else {
        if (!result || typeof result!=='object' || Array.isArray(result) || Object.keys(result).length)
          return finish(new Error('Unexpected Codex interrupt acknowledgement.'));
        interruptAccepted=true;
      }
      finish();
    }
  };
}

async function send(rpc, options) {
  const {route,cwd,parent,beforeSend,checkActive,started,text} = options;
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
  const controls=turnControls(rpc,options,threadId,turnId);
  if (result.turn.error || result.turn.status!==undefined && result.turn.status!=='inProgress') controls.close();
  try { return await receive(rpc,options,threadId,turnId,verifyAccount,controls); }
  finally { controls.close(); }
}

async function receive(rpc,options,threadId,turnId,verifyAccount,controls) {
  const {signal,onContent}=options;
  let usage, finalText = '', streamed = false;
  for (;;) {
    if (signal.aborted) throw new Error('Codex listener stopped.');
    controls.bind();
    const message=await rpc.next();
    if (message.id != null) { controls.reply(message); continue; }
    const {method,params:p}=message;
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
      controls.close();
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

// A stored thread can outlive the listener. Its history is evidence for
// review only. Never turn a historical record into a successful live send.
function canRead(run) {
  return run.state==='unknown' && run.route?.provider==='codex' && run.route.profile?.provider==='codex' &&
    !!run.acceptedAt && validId(run.sessionId) && validId(run.turnId) && samePath(run.cwd,run.cwd);
}

async function readOutcome(rpc,run,cwd,prompt,check) {
  check();
  if (!canRead(run) || !samePath(run.cwd,cwd)) throw Error('The recorded Codex folder or turn is unavailable.');
  const {thread}=await rpc.call('thread/read',{threadId:run.sessionId,includeTurns:true}) || {};
  check();
  if (account(await rpc.call('account/read',{refreshToken:false})).account!==run.route.digest)
    throw Error('Codex account changed during the check. Reconnect and try again.');
  check();
  const turns=thread?.turns;
  const turn=Array.isArray(turns) && turns.at(-1);
  const items=turn?.items;
  const first=Array.isArray(items) && items[0]?.type==='userMessage' && items[0].content;
  if (!turn || thread.id!==run.sessionId || thread.ephemeral!==false ||
      thread.modelProvider!=='openai' || !samePath(thread.cwd,cwd) ||
      (thread.model!=null && thread.model!==run.route.name) ||
      (run.route.effort!=null && thread.reasoningEffort!=null && thread.reasoningEffort!==run.route.effort) ||
      turn.id!==run.turnId || turns.filter(t=>t?.id===turn.id).length!==1 ||
      !['completed','failed','interrupted','inProgress'].includes(turn.status) ||
      (turn.error!=null && !['failed','interrupted'].includes(turn.status)) ||
      (turn.itemsView!==undefined && turn.itemsView!=='full') ||
      !Array.isArray(first) || first.length!==1 || first[0]?.type!=='text' || first[0].text!==prompt)
    throw Error('The native history does not confirm this exact latest turn. Check it in Codex before repeating.');
  const result={status:turn.status};
  // Never expose other turns, tools, reasoning, or unverified text.
  const reply=items.at(-1);
  if (turn.status==='completed' && items.length===2 && reply?.type==='agentMessage' &&
      reply.phase==='final_answer' && reply.delivery==null && reply.moderation==null &&
      typeof reply.text==='string' && reply.text.trim() && reply.text.startsWith(run.answer) &&
      Buffer.byteLength(reply.text)<=192*1024) result.answer=reply.text;
  return result;
}

async function withCodex(profile,cwd,signal,handler,turn=false,onVersion) {
  const rpc = client(profile,cwd,signal,turn);
  try { return await handler(await check(rpc,onVersion),rpc); }
  finally { rpc.close(); }
}

module.exports = {withCodex,send,account,limits,assertThread,check,args,validSteer,canRead,readOutcome};
