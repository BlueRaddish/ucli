'use strict';

// One opt-in, local endpoint per editor window. The CLI imports these helpers too,
// so VS Code itself must only be loaded inside createControl.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const windows = process.platform === 'win32';
const REQUEST_LIMIT = 4096, RESPONSE_LIMIT = 1024 * 1024;
const random = () => crypto.randomBytes(32).toString('hex');
const isHex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validId = id => typeof id === 'string' && /^[^\s\x00-\x1f\x7f]{1,256}$/u.test(id);
// Fixed destinations only. A client never supplies an IDE command or arguments.
const reviews=Object.freeze({
  connections:['Model connections','ucli.connections'],attempts:['Model attempts','ucli.attempts'],
  attention:['Assistant','ucli.assistant'],events:['Inbox','ucli.inbox'],
  sessions:['Pane switcher','ucli.pickPane'],workspaces:['Project switcher','ucli.selectProject'],
  tools:['Registered desktop tools','ucli.desktop'],workflows:['Workflow board','ucli.workflows']
});
const operations=['capabilities','workspaces','review','tools','tool','connections','attempts','sessions','attention','workflows','list','inspect','focus','create','overview','events','watch','draft','output','page','click','fill','navigate'];
const usage = 'Usage: node ucli-ide.js --session <file> capabilities | workspaces | review <section> <projectId> | connections|attempts|sessions|attention|workflows <projectId> | tools | tool <registrationId> | list | overview <projectId> | inspect <id> | focus <id> | create cli|agent|web [projectId] | events <paneId> | watch <paneId> | output <paneId> | page <browserId> | click <browserId> <snapshot> <index> | fill <browserId> <snapshot> <index> <text> | navigate <browserId> <snapshot> <url> | draft <agentId> <requestId> <text>';

function parse(args) {
  if (Array.isArray(args)) {
    const [action, target, projectId] = args;
    if (['list','workspaces','capabilities','tools'].includes(action) && args.length === 1) return {action};
    if(action==='review'&&args.length===3&&typeof target==='string'&&Object.hasOwn(reviews,target)&&validId(projectId))
      return {action,kind:target,id:projectId};
    if (['overview','tool','connections','attempts','sessions','attention','workflows'].includes(action) && args.length===2 && validId(target))return {action,id:target};
    if (action === 'draft' && args.length === 4 && validId(target) && typeof projectId === 'string' &&
        /^[a-zA-Z0-9_-]{12,96}$/.test(projectId) && typeof args[3] === 'string' &&
        args[3].trim() && Buffer.byteLength(args[3]) <= 2048 && !/[\x00-\x08\x0b-\x1f\x7f]/.test(args[3]))
      return {action,id:target,requestId:projectId,text:args[3]};
    if (['click','fill','navigate'].includes(action) && validId(target) &&
        typeof projectId==='string' && /^[a-f0-9-]{36}$/.test(projectId) &&
        args.length===(action==='fill'?5:4)){
      const index=action==='navigate'?undefined:Number(args[3]);
      const text=action==='click'?'':args.at(-1);
      if((action==='navigate'||(typeof args[3]==='string'&&/^\d{1,2}$/.test(args[3])&&index<65)) &&
        typeof text==='string'&&text.length<=512&&!/[\x00-\x1f\x7f]/.test(text))
        return {action,id:target,token:projectId,index,text};
    }
    if (['inspect', 'focus', 'events','output','page'].includes(action) && args.length === 2 && validId(target)) return {action, id:target};
    if (action === 'create' && ['cli', 'agent', 'web'].includes(target)) {
      if (args.length === 2) return {action, kind:target};
      if (args.length === 3 && validId(projectId)) return {action, kind:target, projectId};
    }
  }
  throw new Error(usage);
}

// Derive the address locally. A descriptor can never direct a client to TCP,
// a remote Windows pipe, or an arbitrary Unix service.
function endpoint(id) {
  return windows ? '\\\\.\\pipe\\ucli-ide-' + id : '/tmp/ucli-ide-' + id + '/control';
}

function sign(token, challenge, args) {
  return crypto.createHmac('sha256', token).update(challenge).update(JSON.stringify(args)).digest('hex');
}

// A hard deadline also covers peers that keep dribbling bytes.
function guard(socket, timeout) {
  const timer = setTimeout(() => socket.destroy(), timeout);
  socket.on('error', () => socket.destroy());
  socket.once('close', () => clearTimeout(timer));
}

function readLine(socket, maxBytes) {
  return new Promise((resolve, reject) => {
    let count = 0;
    const parts = [];
    function cleanup() {
      socket.off('data', data);
      socket.off('close', closed);
      socket.off('end', closed);
    }
    function closed() {
      cleanup();
      reject(new Error('No complete reply. Check the workspace before retrying.'));
    }
    function data(chunk) {
      count += chunk.length;
      const end = chunk.indexOf(10);
      if (count > maxBytes || (end !== -1 && end !== chunk.length - 1)) {
        cleanup();
        reject(new Error('Unexpected local control message.'));
        return;
      }
      parts.push(chunk);
      if (end !== -1) {
        cleanup();
        resolve(Buffer.concat(parts).toString('utf8').slice(0,-1));
      }
    }
    socket.on('data', data);
    socket.once('close', closed);
    socket.once('end', closed);
  });
}

function createControl(context, handler, workspace = require('vscode').workspace) {
  let active, disposed = false, busy = false;
  const cli = path.join(__dirname, 'ucli-ide.js');

  function info() {
    const running = !!active?.published;
    return {running, descriptor:running ? active.file : null, cli};
  }

  async function serve(socket, session) {
    const challenge = random();
    socket.write(challenge + '\n');
    const {args, proof} = JSON.parse(await readLine(socket, REQUEST_LIMIT));
    if (!isHex(proof) || !crypto.timingSafeEqual(Buffer.from(proof), Buffer.from(sign(session.token, challenge, args)))) {
      throw new Error('Invalid session.');
    }
    const request = parse(args);
    if (session !== active || !session.published || !workspace.isTrusted) throw new Error('Control disabled.');
    // Never queue a stale focus or create behind an in-progress project change.
    if (busy) return socket.end('{"error":"Another editor action is in progress."}\n');
    busy = true;
    try {
      const valid = () => session === active && session.published && workspace.isTrusted && !socket.destroyed;
      if (request.action === 'draft') {
        if (session.drafts.size >= 1024) throw new Error('Start a new local control session.');
        if (session.drafts.has(request.requestId)) throw new Error('Request ID already used. Check the draft.');
        session.drafts.add(request.requestId);
      }
      const result = await handler(request,valid);
      if (result === undefined) throw new Error('The editor returned no result. Check the workspace before retrying.');
      const reply = JSON.stringify({result}) + '\n';
      if (Buffer.byteLength(reply) > RESPONSE_LIMIT) throw new Error('Response too large. Inspect a single target.');
      if (!socket.destroyed) socket.end(reply);
    } catch (error) {
      const message = String(error?.message || 'Editor action failed.').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,512);
      if (!socket.destroyed) socket.end(JSON.stringify({error:message}) + '\n');
    } finally {
      busy = false;
    }
  }

  function stop() {
    const session = active;
    if (!session) return;
    active = undefined;
    for (const peer of session.peers) peer.destroy();
    session.server.close();
    if (session.published) fs.rmSync(session.file, {force:true});
    return session.closed;
  }

  async function start() {
    if (disposed || !workspace.isTrusted) throw new Error('Local control requires a trusted workspace.');
    if (active) return active.ready;
    const id = random(), address = endpoint(id);
    const dir = path.join(context.globalStorageUri.fsPath, 'control');
    fs.mkdirSync(dir, {recursive:true, mode:0o700});
    const session = {token:random(), file:path.join(dir,id+'.json'), peers:new Set(), drafts:new Set()};
    if (!windows) fs.mkdirSync(path.dirname(address), {mode:0o700});
    const server = session.server = net.createServer(socket => {
      if (session !== active || !session.published) return socket.destroy();
      session.peers.add(socket);
      socket.once('close', () => session.peers.delete(socket));
      guard(socket, 60000);
      serve(socket, session).catch(() => {
        if (!socket.destroyed) socket.end('{"error":"Request refused. Check the session and workspace trust."}\n');
      });
    });
    server.maxConnections = 16;
    session.closed = new Promise(resolve => server.once('close', () => {
      if (!windows) {
        try { fs.rmdirSync(path.dirname(address)); } catch { /* Never remove other files. */ }
      }
      resolve();
    }));
    active = session;
    session.ready = new Promise((resolve,reject) => {
      server.once('close', () => reject(new Error('Local control stopped.')));
      server.on('error', () => {
        if (active === session) stop();
        reject(new Error('Could not open the local control endpoint.'));
      });
      server.listen(address, () => {
        if (active !== session || !workspace.isTrusted) {
          if (active === session) stop();
          return reject(new Error('Control disabled.'));
        }
        try {
          const content = JSON.stringify({version:1, id, token:session.token});
          fs.writeFileSync(session.file, content, {mode:0o600, flag:'wx'});
          session.published = true;
          resolve(info());
        } catch {
          stop();
          reject(new Error('Could not save the control session in editor storage.'));
        }
      });
    });
    try { return await session.ready; }
    catch (error) { if (active === session) stop(); throw error; }
  }
  context.subscriptions.push({dispose() { disposed = true; stop(); }});
  return {start, stop, info};
}

function readDescriptor(file) {
  if (!file || !path.isAbsolute(file) || (windows && !/^[a-z]:[\\/]/i.test(file))) {
    throw new Error('Provide the absolute --session path from UCLI, or set UCLI_IDE_SESSION.');
  }
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 || (!windows && (stat.uid !== process.getuid() || stat.mode & 0o077))) throw new Error();
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.version !== 1 || !isHex(data.id) || !isHex(data.token)) throw new Error();
    return data;
  } catch {
    throw new Error('Invalid or expired local session. Enable local control in the intended UCLI window.');
  }
}

async function request(file, args) {
  parse(args);
  const {id, token} = readDescriptor(file);
  const socket = net.createConnection(endpoint(id));
  guard(socket, ['tool','draft','output','click','fill','navigate','page'].includes(args[0]) ? 62000 : 12000);
  try {
    const challenge = await readLine(socket, 65);
    if (!isHex(challenge)) throw new Error('Invalid session challenge.');
    socket.write(JSON.stringify({args, proof:sign(token, challenge, args)}) + '\n');
    let response;
    try { response = JSON.parse(await readLine(socket, RESPONSE_LIMIT)); }
    catch { throw new Error('Local control interrupted. Check the workspace before retrying.'); }
    if (typeof response?.error === 'string') throw new Error(response.error);
    if (response?.result === undefined) throw new Error('Invalid editor reply.');
    return response.result;
  } finally {
    socket.destroy();
  }
}

module.exports = {reviews, operations, parse, createControl, request, usage};
