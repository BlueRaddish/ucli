'use strict';

// Keep the network boundary small. No proxy, DNS, redirects, ambient auth,
// URL settings, pulls, shell invocation, or tools. Only opt-in local requests.
const http = require('node:http');
const host = '127.0.0.1', port = 11434;
const endpoint = 'http://' + host + ':' + port;
const modelName = /^[a-zA-Z0-9][a-zA-Z0-9._/:+-]{0,179}$/;
const digest = /^[a-f0-9]{64}$/i;
const isRemote = item => Boolean(item.remote_model || item.remote_host);

function parse(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('Ollama sent an invalid response.'); }
}

function request(path, data, signal) {
  return new Promise((resolve, reject) => {
    const body = data && JSON.stringify(data);
    const req = http.request({host, port, path:'/api/' + path, agent:false, signal,
      method:body ? 'POST' : 'GET',
      headers:body ? {'Content-Type':'application/json', 'Content-Length':Buffer.byteLength(body)} : {}
    }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        return reject(new Error('Ollama ' + path + ' returned HTTP ' + res.statusCode + '.'));
      }
      res.setEncoding('utf8');
      resolve(res);
    });
    req.once('error', reject);
    req.end(body);
  });
}

async function metadata(path, data, stop) {
  try {
    const timeout = AbortSignal.timeout(5500);
    const res = await request(path, data, stop ? AbortSignal.any([stop,timeout]) : timeout);
    let text = '';
    for await (const chunk of res) {
      text += chunk;
      if (text.length > 4 * 1024 * 1024) throw new Error('Ollama metadata exceeds the 4 MiB character limit.');
    }
    const result = parse(text);
    if (!result || result.error) throw new Error('Ollama rejected the metadata request.');
    return result;
  } catch (error) {
    if (stop?.aborted) throw new Error('Request stopped before sending.');
    if (error.code === 'ECONNREFUSED') throw new Error('Start your local Ollama service on ' + endpoint + ' and check again.');
    if (error.name === 'AbortError') throw new Error('Ollama did not answer in time. Check the local service.');
    throw error;
  }
}

async function catalog(signal,onVersion) {
  const {version} = await metadata('version',undefined,signal);
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+[\w.+-]{0,40}$/.test(version))
    throw new Error('No recognizable Ollama version at ' + endpoint + '.');
  onVersion?.(version);
  let disabled;
  try { disabled = (await metadata('status',undefined,signal)).cloud?.disabled; }
  catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('Ollama ' + version + ' could not report cloud status. A version with /api/status is required.');
  }
  if (disabled !== true)
    throw new Error('Ollama ' + version + ' must report cloud disabled. Set OLLAMA_NO_CLOUD=1 on the service and restart it first.');
  const {models} = await metadata('tags',undefined,signal);
  if (!Array.isArray(models)) throw new Error('No compatible Ollama catalog was returned.');
  const valid = models.filter(m => m && !isRemote(m) && typeof m.name === 'string' &&
    modelName.test(m.name) && !/(?:^|[:./-])cloud(?:$|[:./-])/i.test(m.name) &&
    typeof m.digest === 'string' && digest.test(m.digest) && Number.isSafeInteger(m.size) && m.size > 0);
  const seen = new Set();
  const items = valid.map(({name, digest, size}) => {
    if (seen.has(name)) throw new Error('Ollama returned duplicate model names.');
    seen.add(name);
    return {name, digest, size};
  });
  items.sort((a,b) => a.size - b.size || a.name.localeCompare(b.name));
  return {version, items, excluded:models.length - items.length, checkedAt:Date.now()};
}

async function inspect(item,signal) {
  const info = await metadata('show', {model:item.name},signal);
  if (isRemote(info) || !Array.isArray(info.capabilities) || !info.capabilities.includes('completion'))
    throw new Error('A local text completion model is required.');
  const choices = info.thinking?.values;
  const efforts = Array.isArray(choices) ? choices.filter(e => typeof e === 'boolean' ||
    typeof e === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(e)) : [];
  return {...item, efforts, context:Number.isSafeInteger(info.serving_context_length) &&
    info.serving_context_length > 0 ? info.serving_context_length : undefined};
}

async function stream(route, messages, stopSignal, onContent) {
  const signal = AbortSignal.any([stopSignal, AbortSignal.timeout(10 * 60 * 1000)]);
  const data = {model:route.name, messages, stream:true, options:{num_predict:route.limit}};
  if (route.effort != null) data.think = route.effort;
  const res = await request('chat', data, signal);
  let pending = '', total = 0;
  async function consume(line) {
    const row = parse(line);
    if (!row || row.error || isRemote(row) || row.model !== route.name ||
        typeof row.done !== 'boolean' || row.message?.role !== 'assistant' ||
        typeof row.message.content !== 'string' || row.message.tool_calls?.length)
      throw new Error('Unexpected model, tool request or invalid Ollama stream. No tools were run.');
    // Keep the final answer channel only. Never expose reasoning or tool bodies.
    await onContent(row.message.content);
    if (!row.done) return;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    return {input:count(row.prompt_eval_count), output:count(row.eval_count),
      reason:['stop','length'].includes(row.done_reason) ? row.done_reason : 'other'};
  }
  for await (const chunk of res) {
    total += chunk.length;
    if (total > 8 * 1024 * 1024) throw new Error('Ollama stream exceeded its safety limit.');
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) if (line.trim()) {
      const result = await consume(line);
      if (result) return result;
    }
  }
  if (pending.trim()) {
    const result = await consume(pending);
    if (result) return result;
  }
  throw new Error('The stream closed before a final response.');
}

module.exports = {endpoint, catalog, inspect, stream};
