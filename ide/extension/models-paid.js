'use strict';

// The only direct billing path. One explicitly entered key per project and
// window, held in memory by the caller. No retries, redirects or fallback.
const https = require('node:https');
const {hash,parse} = require('./models-process');
const {validModel} = require('./models-claude');

function request(key,signal,body) {
  if (!/^sk-ant-[\w-]{10,400}$/.test(key)) throw new Error('Enter the Anthropic API key again in this window.');
  return new Promise((resolve,reject)=>{
    const req = https.request({
      hostname:'api.anthropic.com',port:443,agent:false,signal,
      path:body ? '/v1/messages' : '/v1/models?limit=100',method:body ? 'POST' : 'GET',
      headers:{'anthropic-version':'2023-06-01','x-api-key':key,'content-type':'application/json'}
    },res=>{
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error('Anthropic API returned HTTP ' + res.statusCode + '. No automatic retry.'));
        return;
      }
      res.setEncoding('utf8');
      resolve(res);
    });
    req.once('error',()=>reject(new Error('Anthropic API connection failed or was stopped.')));
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
async function check(key,stop) {
  const timeout = AbortSignal.timeout(15000);
  const res = await request(key,stop ? AbortSignal.any([stop,timeout]) : timeout);
  let data = '';
  for await (const chunk of res) {
    data += chunk;
    if (data.length > 4 * 1024 * 1024) throw new Error('API catalog too large.');
  }
  const items = parse(data).data?.filter(row=>validModel(row.id)).map(row=>({name:row.id,efforts:[]}));
  if (!items?.length) throw new Error('No API model IDs returned.');
  return {items,account:hash(key),version:'2023-06-01',plan:'Direct billing',usage:'Quota and price unknown · pay per use'};
}

async function parseEvents(res,route,started,onContent) {
  let pending = '', total = 0, input, output, reason;
  for await (const chunk of res) {
    total += chunk.length;
    if (total > 8388608) throw new Error('API stream exceeded its size limit.');
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const row = parse(line.slice(5));
      if (row.type === 'error' || row.content_block?.type === 'fallback') throw new Error('Provider stream error or fallback.');
      if (row.type === 'message_start') {
        if (row.message?.model !== route.name || typeof row.message.id !== 'string') throw new Error('API model mismatch.');
        input = row.message.usage?.input_tokens ?? null;
        await started({turnId:row.message.id});
      }
      if (row.delta?.type === 'text_delta' && input !== undefined) await onContent(row.delta.text);
      if (row.type === 'message_delta') {
        output = row.usage?.output_tokens ?? null;
        reason = row.delta?.stop_reason;
      }
      if (row.type === 'message_stop' && input !== undefined && ['end_turn','max_tokens','stop_sequence'].includes(reason))
        return {input,output,reason};
    }
  }
  throw new Error('API stream ended without a complete response.');
}

async function send(key,options) {
  const {route,messages,signal,started,beforeSend,checkActive,onContent} = options;
  if (!key || hash(key) !== route.digest) throw new Error('The selected API credential changed.');
  await beforeSend({});
  checkActive();
  const response = await request(key,AbortSignal.any([signal,AbortSignal.timeout(600000)]),
    {model:route.name,messages,max_tokens:route.limit,stream:true});
  return parseEvents(response,route,started,onContent);
}
module.exports = {check,send,parseEvents};
