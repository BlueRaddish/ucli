'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const {tools, edits, relativeFile} = require('./hooks/claude');

const nativeFields=require('./workNativeFields');
const KEY = 'ucli.activity.v1';
const LIMIT = 300;
const states = new Set(['running', 'waiting', 'ended', 'failed', 'result', 'log']);
const alerts = new Set(['waiting', 'ended', 'failed', 'result']);

function identity(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f]/.test(value))
    throw new Error('Invalid activity ' + field + '.');
  return value;
}
function cleanEvent(event) {
  const {projectId, paneId, sessionId = '', turnId = '', state, id = crypto.randomUUID()} = event;
  if (!states.has(state)) throw new Error('Unsupported activity state.');
  const result = {
    id:identity(id,'ID'), projectId:identity(projectId,'project'), paneId:identity(paneId,'pane'),
    sessionId:sessionId ? identity(sessionId,'session') : '',
    turnId:turnId ? identity(turnId,'turn') : '',
    source:identity(event.source,'source'), state, title:identity(event.title,'title'),
    detail:typeof event.detail === 'string' ? event.detail.slice(0, 1500) : '',
    at:new Date(event.at ?? Date.now()).toISOString(), unread:alerts.has(state)
  };
  if(event.native!==undefined){
    const meta=nativeFields.clean(event.native);
    if(!meta||result.source!=='Claude Code')throw new Error('Unsupported native observation.');
    result.native=meta;
  }
  if (event.file !== undefined) {
    if (typeof event.file !== 'string' || event.file.length > 512 || /[:\x00-\x1f]/.test(event.file) ||
        event.file.split(/[\\/]/).some(part => !part || part === '..' || part === '.'))
      throw new Error('Activity files must be project-relative.');
    result.file = event.file.replace(/\\/g, '/');
    if (Number.isSafeInteger(event.line) && event.line > 0) result.line = event.line;
  }
  return result;
}

// A separate, randomly addressed local pipe per launch. Its only capability is
// reporting a small fixed vocabulary to the preselected project and pane.
const labels = new Map([
  ['prompt', ['running', 'Prompt submitted']],
  ['permission_prompt', ['waiting', 'Permission requested']],
  ['elicitation_dialog', ['waiting', 'Input requested']],
  ['idle_prompt', ['waiting', 'Waiting for input']],
  ['stop', ['ended', 'Turn ended']],
  ['failure', ['failed', 'Turn failed']]
]);

function claudeReceiver({projectId, paneId, cwd, nativeTeam, recordOwner}, record) {
  // prompt_id is absent on some client versions. Use a local generation for
  // deduplication only, leaving the actual turn ID unknown in the inspector.
  let generation = 0, currentSession, currentTurn, closedTurn;
  return async function receive(payload) {
    const {kind, sessionId, turnId = '', toolId = ''} = payload;
    if (!/^[\w.-]{1,128}$/.test(identity(sessionId,'native session')) ||
        ![turnId, toolId].every(id => typeof id === 'string' && /^[\w.-]{0,128}$/.test(id)))
      throw new Error('Malformed native activity identifiers.');
    if(kind==='owner'){
      if(!nativeTeam||closedTurn||currentSession!==sessionId||!currentTurn||currentTurn!==turnId)return;
      recordOwner({projectId,paneId,sessionId,turnId,taskId:payload.taskId,match:payload.match});
      return;
    }
    if(kind==='native'){
      const native=nativeFields.clean(payload.native);
      if(!native||!nativeFields.allowed(native,nativeTeam))throw new Error('Unsupported native activity.');
      if(currentSession&&(currentSession!==sessionId||(currentTurn&&turnId&&currentTurn!==turnId)))return;
      const file=native.kind==='permission'?relativeFile(cwd,payload.file):undefined;
      // PermissionRequest has no native tool_use_id. Keep each observation
      // distinct without representing this local alert ID as a native ID.
      await record({id:'claude-'+crypto.randomUUID(),projectId,paneId,sessionId,turnId,source:'Claude Code',
        ...nativeFields.describe(native),native,file});
      return;
    }
    const tool = tools.includes(kind);
    if (!tool && !labels.has(kind)) throw new Error('Unsupported native event.');
    if (kind === 'prompt') {
      closedTurn=false;
      currentSession = sessionId;
      currentTurn = turnId;
      if (!turnId) ++generation;
    } else if (currentSession && (currentSession !== sessionId ||
               (currentTurn && turnId && currentTurn !== turnId))) {
      // A late notification must not change the status of a newer prompt.
      return;
    }
    if(kind==='stop'||kind==='failure')closedTurn=true;
    const [state, title] = tool ? ['log', kind + ' tool returned'] : labels.get(kind);
    const file = edits.has(kind) ? relativeFile(cwd, payload.file) : undefined;
    const key = [projectId,paneId,sessionId,turnId || generation,kind,toolId,file];
    const id = 'claude-' + crypto.createHash('sha256').update(JSON.stringify(key)).digest('hex');
    await record({id,projectId,paneId,sessionId,turnId,state,title,file,source:'Claude Code',
      detail:file || (kind === 'stop' ? 'Review the terminal for the outcome.' : '')});
  };
}

function executable(name) {
  const binary = process.platform === 'win32' ? name + '.exe' : name;
  const paths = (process.env.PATH || '').split(path.delimiter);
  paths.push(path.join(os.homedir(), '.local', 'bin'));
  for (const dir of paths) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, binary);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* Try the next absolute PATH entry. */ }
  }
  throw new Error('Install ' + binary + ' on PATH before launching Claude Code with activity.');
}

async function openHook(options, record) {
  const shellPath = executable('claude');
  const node = executable('node');
  const receive = claudeReceiver(options, record);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ucli-activity-'));
  const settings = path.join(dir, 'hooks.json');
  const endpoint = process.platform === 'win32'
    ? '\\\\.\\pipe\\ucli-activity-' + crypto.randomUUID() : path.join(dir, 'activity.sock');
  // Named pipe addresses can be enumerated. Keep a separate capability in
  // the private launch settings so knowing an address cannot forge alerts.
  const nonce = crypto.randomBytes(32).toString('hex');
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    const deadline = setTimeout(() => socket.destroy(), 3000);
    socket.once('close', () => clearTimeout(deadline));
    socket.setEncoding('utf8');
    let data = '';
    function read(chunk) {
      data += chunk;
      if (data.length > 4096) return socket.destroy();
      if (!data.includes('\n')) return;
      socket.off('data', read);
      socket.pause();
      try {
        const request = JSON.parse(data);
        if (request.nonce !== nonce) return socket.destroy();
        receive(request.payload).then(() => socket.end('ok'), () => socket.destroy());
      } catch { socket.destroy(); }
    }
    socket.on('data', read);
  });
  server.maxConnections = 8;
  function close() {
    for (const socket of sockets) socket.destroy();
    if (server.listening) server.close();
    fs.rmSync(settings, {force:true});
    try { fs.rmdirSync(dir); } catch { /* Do not recursively remove foreign files. */ }
  }
  try {
    await new Promise((resolve,reject) => {
      server.once('error',reject);
      server.listen(endpoint,resolve);
    });
    const command = {type:'command', command:node, timeout:4,
      args:[path.join(__dirname,'hooks','claude.js'), endpoint, options.cwd, nonce]};
    if(options.nativeTeam)command.args.push('team');
    const hooks = {};
    for (const kind of ['UserPromptSubmit','Notification','Stop','StopFailure','PostToolUse','PermissionRequest',...(options.nativeTeam?['SubagentStart','SubagentStop','TeammateIdle','TaskCreated','TaskCompleted']:[])]) {
      const entry = {hooks:[command]};
      if (kind === 'Notification') entry.matcher = 'permission_prompt|idle_prompt|elicitation_dialog';
      if (kind === 'PostToolUse') entry.matcher = (options.nativeTeam?[...tools,'TaskUpdate']:tools).join('|');
      hooks[kind] = [entry];
    }
    await fs.promises.writeFile(settings, JSON.stringify({hooks}), {mode:0o600,flag:'wx'});
    return {close, launch:{shellPath,shellArgs:['--settings',settings],env:{}}};
  } catch (error) {
    close();
    throw error;
  }
}

function createActivity(context, onChange = () => {}) {
  const store = context.workspaceState;
  const hooks = new Map();
  const assignments=require('./workAssignments').assignments(onChange);
  let events = store.get(KEY, []).slice(0,LIMIT).map(event=>event.native?
    {...event,native:nativeFields.clean(event.native)}:event);
  let pending = Promise.resolve();
  // Serialize all mutations, including read receipts. Publish only after the
  // workspace store acknowledges a change. A failed update must not poison the queue.
  function queue(work) {
    const next = pending.then(work);
    pending = next.catch(() => {});
    return next;
  }
  async function commit(next) {
    await store.update(KEY, next);
    events = next;
    onChange();
  }
  async function record(input) {
    const event = cleanEvent(input);
    return queue(async () => {
      const existing = events.find(item => item.id === event.id);
      if (existing) {
        if (['projectId','paneId','source','sessionId','turnId','state'].some(k => existing[k] !== event[k]))
          throw new Error('Activity ID belongs to a different event.');
        return {...existing};
      }
      const next = [event,...events];
      if (next.length > LIMIT) {
        // Prefer retaining unresolved attention over high-volume tool logs.
        let i = next.length - 1;
        while (i > 60 && next[i].unread) --i;
        next.splice(next[i].unread ? next.length - 1 : i, 1);
      }
      await commit(next);
      return {...event};
    });
  }
  function markRead(id) {
    return queue(async () => {
      const event = events.find(item => item.id === id);
      if (!event) throw new Error('This activity is no longer available.');
      if (event.unread) await commit(events.map(item => item === event ? {...item,unread:false} : item));
      return {...event,unread:false};
    });
  }
  async function prepareClaude({projectId,paneId,cwd,nativeTeam=false}) {
    identity(projectId,'project');
    identity(paneId,'pane');
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('Select a local project folder.');
    if (hooks.has(paneId)) throw new Error('Activity is already attached to this pane.');
    const pendingHook = {close() {}};
    hooks.set(paneId, pendingHook);
    try {
      const hook = await openHook({projectId,paneId,cwd,nativeTeam:nativeTeam===true,recordOwner:assignments.record},record);
      if (hooks.get(paneId) !== pendingHook) {
        hook.close();
        throw new Error('The pane closed before launch.');
      }
      hooks.set(paneId,hook);
      return hook.launch;
    } catch (error) {
      if (hooks.get(paneId) === pendingHook) hooks.delete(paneId);
      throw error;
    }
  }
  function closePane(paneId) {
    const hook = hooks.get(paneId);
    hooks.delete(paneId);
    hook?.close();
  }
  function dispose() { assignments.clear();for (const paneId of hooks.keys()) closePane(paneId); }
  context.subscriptions.push({dispose});
  return {
    record,markRead,prepareClaude,closePane,dispose,taskOwners:assignments.list,
    list:() => events.map(item => ({...item})),
    unread:projectId => events.filter(e => e.unread && (!projectId || e.projectId === projectId)).length
  };
}

module.exports = {createActivity};
