'use strict';
// Per-launch Claude Code command hook. Never emit stdout, read transcripts,
// or forward prompt, tool arguments, notification text or response content.
const {observe}=require('../workNativeFields');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

const tools = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Bash', 'Glob', 'Grep'];
const edits = new Set(tools.slice(0, 4));

function relativeFile(root, file) {
  if (typeof file !== 'string' || !file || file.length > 4096 || /[\x00-\x1f]/.test(file)) return;
  const relative = path.relative(root, path.resolve(root, file));
  if (!relative || relative.length > 512 || path.isAbsolute(relative) ||
      relative.split(/[\\/]/).includes('..') || relative.includes(':')) return;
  try {
    const real = path.relative(fs.realpathSync(root), fs.realpathSync(path.join(root, relative)));
    if (!real || path.isAbsolute(real) || real.split(/[\\/]/).includes('..')) return;
  } catch { return; }
  return relative.split(path.sep).join('/');
}

function summarize(input, root, team = false) {
  if (!input) return;
  const brief = {sessionId:input.session_id, turnId:input.prompt_id || input.turn_id || ''};
  if(team){
    const update=require('../workAssignments').observeOwner(input);
    if(update)return {...brief,...update};
  }
  const native=observe(input,team);
  if(native){
    const result={...brief,kind:'native',native};
    if(native.kind==='permission'&&['Edit','Write','Read','MultiEdit','NotebookEdit'].includes(native.tool)){
      const target=input.tool_input?.file_path||input.tool_input?.notebook_path;
      if(typeof target==='string'&&path.isAbsolute(target))result.file=relativeFile(root,target);
    }
    return result;
  }
  if(input.agent_id)return;
  switch (input.hook_event_name) {
    case 'UserPromptSubmit': return {...brief, kind:'prompt'};
    case 'Stop': return {...brief, kind:'stop'};
    case 'StopFailure': return {...brief, kind:'failure'};
    case 'Notification':
      if (['permission_prompt','idle_prompt','elicitation_dialog'].includes(input.notification_type))
        return {...brief, kind:input.notification_type};
      return;
    case 'PostToolUse': {
      if (!tools.includes(input.tool_name)) return;
      const info = {...brief, kind:input.tool_name, toolId:input.tool_use_id};
      if (edits.has(input.tool_name)) {
        const target = input.tool_input?.file_path || input.tool_input?.notebook_path;
        if (typeof target === 'string') {
          const base = path.isAbsolute(input.cwd || '') ? input.cwd : root;
          info.file = relativeFile(root, path.resolve(base, target));
        }
      }
      return info;
    }
  }
}

async function run() {
  const [, , endpoint, root, nonce] = process.argv;
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error('Hook envelope exceeds limit');
    chunks.push(chunk);
  }
  const payload = summarize(JSON.parse(Buffer.concat(chunks).toString('utf8')), root,process.argv[5]==='team');
  if (!payload) return;
  await new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let ack = '';
    socket.setTimeout(2500, () => socket.destroy(new Error('Hook timed out')));
    socket.on('error', reject);
    socket.on('connect', () => socket.write(JSON.stringify({nonce,payload}) + '\n'));
    socket.on('data', data => { ack += data; });
    socket.on('close', () => ack === 'ok' ? resolve() : reject(new Error('No receipt')));
  });
}
if (require.main === module) run().catch(() => {
  // A non-blocking failure surfaced in the native terminal. No raw event data.
  process.stderr.write('UCLI did not receive this activity update.\n');
  process.exitCode = 1;
});
module.exports = {tools, edits, relativeFile};
