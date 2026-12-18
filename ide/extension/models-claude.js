'use strict';

const {randomUUID} = require('node:crypto');
const {capture,childIO,hash,parse,samePath} = require('./models-process');
const efforts = ['low','medium','high','xhigh','max'];
const validModel = name => typeof name === 'string' && /^claude-[a-z0-9][a-z0-9.-]{2,90}$/.test(name);
const restrictions = ['--restricted','--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
  '--settings','{"disableAllHooks":true,"forceLoginMethod":"claudeai"}'];

function identity(auth,profile) {
  if (!auth?.loggedIn || auth.authMethod !== 'claude.ai' ||
      (auth.apiProvider && auth.apiProvider !== 'firstParty') ||
      typeof auth.email !== 'string' || !auth.email.includes('@') ||
      !samePath(auth.configDirectory,profile.home) ||
      !/^(pro|max|ultra|team|enterprise)$/i.test(auth.subscriptionType || ''))
    throw new Error('Claude Code must report a subscription login in the chosen configuration directory. Verify auth status separately.');
  return {account:hash(JSON.stringify(['claude',auth.email.toLowerCase(),auth.orgId || '',auth.subscriptionType])),
    plan:auth.subscriptionType};
}
async function account(profile,cwd,signal) {
  return identity(parse(await capture(profile,[...restrictions,'auth','status'],cwd,signal)),profile);
}
async function check(profile,cwd,signal,onVersion) {
  const result = await capture(profile,['--version'],cwd,signal);
  const version = result.match(/^(\d+)\.(\d+)\.(\d+) \(Claude Code\)/);
  if (version) onVersion?.(version.slice(1).join('.'));
  if (!version || +version[1] !== 2 || +version[2] < 1 || (+version[2] === 1 && +version[3] < 268))
    throw new Error('Use Claude Code 2.1.268 or later in the 2.x series with restricted mode and profile identity reporting.');
  return {version:version.slice(1).join('.'),...await account(profile,cwd,signal),
    usage:'Quota unknown · check the native client',items:[]};
}
function argumentsFor(route,sessionId) {
  if (!validModel(route.name) || (route.effort != null && !efforts.includes(route.effort)))
    throw new Error('Use an exact Claude model ID and a supported effort.');
  return [...restrictions,'--print','--input-format','text','--output-format','stream-json',
    '--verbose','--include-partial-messages','--max-turns','1','--tools','','--disallowedTools','mcp__*',
    '--permission-mode','dontAsk','--disable-slash-commands','--no-session-persistence',
    '--session-id',sessionId,'--model',route.name,...(route.effort ? ['--effort',route.effort] : [])];
}
async function readClaude(io,sessionId,options) {
  const {route,started,onContent} = options;
  let initialized = false, streamed = false, result;
  for (;;) {
    const line = await io.line();
    if (line === null) break;
    if (!line.trim()) continue;
    const row = parse(line);
    if (row.session_id && row.session_id !== sessionId) throw new Error('Claude session mismatch.');
    if (result && (row.type==='result' || row.type==='stream_event' || row.type==='assistant'))
      throw new Error('Claude emitted conflicting activity after the final result.');
    if (row.type === 'system' && row.subtype === 'init') {
      if (initialized) throw new Error('Claude initialized the same session twice.');
      if (row.session_id !== sessionId || row.model !== route.name || row.tools?.length ||
          row.mcp_servers?.length || row.apiKeySource && row.apiKeySource !== 'none')
        throw new Error('Claude reported a different model, session, credential or enabled tools.');
      initialized = true;
      await started({sessionId});
    } else if (row.type==='assistant') {
      if (!initialized || row.message?.model!==route.name)
        throw new Error('Claude did not confirm the selected model for this message.');
      if (row.message.content?.some(block=>['tool_use','server_tool_use','mcp_tool_use'].includes(block?.type)))
        throw new Error('Claude reported an unexpected tool call.');
    } else if (row.type === 'stream_event') {
      const event=row.event;
      if (!initialized) throw new Error('Claude streamed before verifying the session.');
      if (event?.type==='message_start' && event.message?.model!==route.name)
        throw new Error('Claude reported a different model for this response.');
      if (['tool_use','server_tool_use','mcp_tool_use'].includes(event?.content_block?.type))
        throw new Error('Claude reported an unexpected tool call.');
      if (event?.delta?.type==='text_delta') {
        if (typeof event.delta.text!=='string') throw new Error('Invalid Claude text response.');
        streamed = true;
        await onContent(event.delta.text);
      }
    } else if (row.type === 'result') {
      if (!initialized || row.session_id !== sessionId || row.is_error || row.subtype !== 'success')
        throw new Error('Claude did not confirm a successful text turn.');
      if (!streamed && typeof row.result === 'string') await onContent(row.result);
      result = {input:row.usage?.input_tokens ?? null,output:row.usage?.output_tokens ?? null,reason:'completed'};
    }
  }
  if (await io.exited !== 0 || !result) throw new Error('Claude exited without a verified result.');
  return result;
}

async function send(profile,options) {
  const {cwd,signal,route,beforeSend,checkActive,text} = options;
  const sessionId = randomUUID();
  const args = argumentsFor(route,sessionId);
  if ((await account(profile,cwd,signal)).account !== route.digest) throw new Error('Claude profile changed.');
  await beforeSend({sessionId,cwd});
  checkActive();
  const io = childIO(profile,args,cwd,signal,600000);
  try {
    io.end(text);
    const response = await readClaude(io,sessionId,options);
    if ((await account(profile,cwd,signal)).account !== route.digest) throw new Error('Claude account changed during this turn.');
    return response;
  } finally { io.close(); }
}

module.exports = {check,send,identity,argumentsFor,readClaude,validModel,efforts};
