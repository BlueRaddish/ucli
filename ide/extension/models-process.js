'use strict';

// Provider binaries run only after the user chooses the executable and home
// directory. Never run a shell, PATH lookup, installer, login or version script.
const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {createInterface} = require('node:readline');

const hash = value => createHash('sha256').update(value).digest('hex');
const cleanPath = value => typeof value === 'string' && path.isAbsolute(value) &&
  !/^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(value);
const normalized = value => process.platform === 'win32' ? path.normalize(value).toLowerCase() : path.normalize(value);
const samePath = (a,b) => cleanPath(a) && cleanPath(b) && normalized(a) === normalized(b);
function inside(root, file) {
  const relative = path.relative(root,file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
async function identify(provider, binary, home, roots) {
  if (!['codex','claude'].includes(provider) || !cleanPath(binary) || !cleanPath(home))
    throw new Error('Choose a local agent executable and an existing profile folder.');
  const [exe, folder, ...realRoots] = await Promise.all([binary,home,...roots].map(p=>fs.promises.realpath(p)));
  const expected = provider + (process.platform === 'win32' ? '.exe' : '');
  if (!cleanPath(exe) || !cleanPath(folder) || path.basename(exe).toLowerCase() !== expected ||
      realRoots.some(p => inside(p,exe) || inside(p,folder)))
    throw new Error('Choose the native ' + expected + ' binary and profile folder outside your open projects. Shell wrappers are unsupported.');
  const [file, directory] = await Promise.all([fs.promises.stat(exe),fs.promises.stat(folder)]);
  if (!file.isFile() || !directory.isDirectory()) throw new Error('Choose an executable file and profile folder.');
  await fs.promises.access(exe,fs.constants.X_OK);
  const h = createHash('sha256');
  for await (const chunk of fs.createReadStream(exe)) h.update(chunk);
  return {provider,exe,home:folder,signature:h.digest('hex')};
}

function environment(profile, env = process.env) {
  const keys = ['PATH','HOME','USERPROFILE','SYSTEMROOT','WINDIR','TEMP','TMP','TMPDIR','HOMEDRIVE',
    'HOMEPATH','PROGRAMDATA','LOCALAPPDATA','APPDATA','LANG','LC_ALL','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'];
  const child = {};
  for (const [key,value] of Object.entries(env)) if (keys.includes(key.toUpperCase())) child[key] = value;
  if (profile.provider === 'codex') child.CODEX_HOME = profile.home;
  else Object.assign(child,{CLAUDE_CONFIG_DIR:profile.home,DISABLE_AUTOUPDATER:'1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1', CLAUDE_CODE_SKIP_PROMPT_HISTORY:'1'});
  return child;
}

// A single bounded stdout protocol for both CLIs. Raw diagnostics may
// contain account details, environment values and prompts. Never surface them.
function childIO(profile, args, cwd, signal, timeout = 30000) {
  if (signal?.aborted) throw new Error('Provider check cancelled.');
  const child = spawn(profile.exe,args,{cwd,env:environment(profile),windowsHide:true,
    shell:false,stdio:['pipe','pipe','pipe']});
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity});
  const iterator = lines[Symbol.asyncIterator]();
  child.stderr.resume();
  let failure, closed = false, bytes = 0;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort',close);
    lines.close();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.exitCode === null && !child.killed) child.kill();
  }
  function fail(message) { failure = new Error(message); close(); }
  const timer = setTimeout(()=>fail('Provider exceeded its deadline.'),timeout);
  signal?.addEventListener('abort',close,{once:true});
  const exited = new Promise(resolve => {
    child.once('close',code => resolve(code));
    child.once('error',()=>{ fail('Could not start the pinned native executable.'); resolve(null); });
  });
  child.stdin.on('error',()=>fail('Native input closed.'));
  child.stdout.on('error',()=>fail('Native output closed.'));
  child.stdout.on('data',chunk=>{
    bytes += chunk.length;
    if (bytes > 32 * 1024 * 1024) fail('Native output exceeded the stream limit.');
  });
  async function line() {
    if (failure) throw failure;
    const next = await iterator.next();
    if (failure) throw failure;
    if (signal?.aborted || closed) throw new Error('Native stream stopped.');
    if (!next.done && next.value.length > 8 * 1024 * 1024) throw new Error('Native event too large.');
    return next.done ? null : next.value;
  }
  function send(value) {
    if (closed || signal?.aborted) throw new Error('Native input stopped.');
    child.stdin.write(JSON.stringify(value) + '\n');
  }
  return {line, send, exited, close, end:body=>child.stdin.end(body)};
}
function parse(line) {
  try { return JSON.parse(line); }
  catch { throw new Error('Unexpected native protocol. Check the selected binary and version.'); }
}

async function capture(profile,args,cwd,signal) {
  const io = childIO(profile,args,cwd,signal);
  try {
    io.end('');
    let line, text = '';
    while ((line = await io.line()) !== null) {
      text += line + '\n';
      if (text.length > 256 * 1024) throw new Error('Unexpected native diagnostic size.');
    }
    if (await io.exited !== 0) throw new Error('Native check failed. Verify the application and sign in separately with the selected profile.');
    return text.trim();
  } finally { io.close(); }
}

module.exports = {hash, identify, samePath, environment, childIO, capture, parse};
