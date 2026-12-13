'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {promisify} = require('node:util');
const execute = promisify(require('node:child_process').execFile);
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const {createControl, request} = require('../extension/control');

function setup(t, handler = command => command) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ucli control '));
  const context = {globalStorageUri:{fsPath:root}, subscriptions:[]};
  const workspace = {isTrusted:true};
  const control = createControl(context,handler,workspace);
  t.after(async () => {
    await control.stop();
    fs.rmSync(root,{recursive:true,force:true});
  });
  return {control, context, workspace, root};
}

async function cli(session, args, env = false) {
  const flags = env ? [] : ['--session',session.descriptor];
  const reply = await execute(process.execPath,[session.cli,...flags,...args],{
    windowsHide:true, timeout:15000, env:{...process.env,UCLI_IDE_SESSION:env ? session.descriptor : ''}
  });
  assert.equal(reply.stderr,'');
  return JSON.parse(reply.stdout);
}

test('real CLI targets one opt-in editor with a separate storage path per window', async t => {
  const {control,context,workspace} = setup(t,command => ({window:1,command}));
  const second = createControl(context,command => ({window:2,command}),workspace);
  t.after(() => second.stop());
  assert.equal(control.info().running,false);
  workspace.isTrusted = false;
  await assert.rejects(control.start(),/trusted/);
  workspace.isTrusted = true;
  const [a,b,again] = await Promise.all([control.start(),second.start(),control.start()]);
  assert.deepEqual(a,again);
  assert.deepEqual(a,control.info());
  assert.notEqual(a.descriptor,b.descriptor);
  assert.equal('token' in a,false);
  assert.deepEqual(await cli(a,['list']),{window:1,command:{action:'list'}});
  assert.deepEqual(await cli(b,['inspect','project:abc'],true),{window:2,command:{action:'inspect',id:'project:abc'}});
  assert.deepEqual(await cli(a,['focus','pane:abc']),{window:1,command:{action:'focus',id:'pane:abc'}});
  for (const kind of ['cli','agent','web']) {
    assert.deepEqual((await cli(a,['create',kind,'abc'])).command,{action:'create',kind,projectId:'abc'});
  }
  assert.deepEqual((await cli(b,['create','cli'])).command,{action:'create',kind:'cli'});
  await second.stop();
  assert.equal(fs.existsSync(b.descriptor),false);
  await assert.rejects(cli(b,['list']),/expired/);
  assert.equal((await cli(a,['list'])).window,1);
  assert.notEqual((await second.start()).descriptor,b.descriptor);
  for (const sub of context.subscriptions) sub.dispose();
  assert.equal(control.info().running,false);
  assert.equal(fs.existsSync(a.descriptor),false);
  await assert.rejects(control.start(),/trusted/);
});

test('wrong credentials, revoked trust, stale targets and unrecognized commands fail closed', async t => {
  const seen = [];
  const {control,workspace,root} = setup(t,command => {
    seen.push(command);
    if (command.id === 'closed') throw new Error('Pane has closed.');
    return command;
  });
  const session = await control.start();
  const invalid = path.join(root,'invalid.json');
  const original = JSON.parse(fs.readFileSync(session.descriptor));
  fs.writeFileSync(invalid,JSON.stringify({...original,token:'a'.repeat(64)}),{mode:0o600});
  await assert.rejects(cli({...session,descriptor:invalid},['list']),/refused/);
  fs.writeFileSync(invalid,JSON.stringify({...original,id:'127.0.0.1'}));
  await assert.rejects(cli({...session,descriptor:invalid},['list']),/Invalid or expired/);
  workspace.isTrusted = false;
  await assert.rejects(cli(session,['list']),/refused/);
  workspace.isTrusted = true;
  for (const args of [['send','echo'],['list','a'],['create','shell'],['focus'],['focus',''],['inspect','a b'],['create','agent','id','extra']]) {
    await assert.rejects(cli(session,args),/Usage/);
  }
  assert.deepEqual(seen,[]);
  await assert.rejects(cli(session,['focus','closed']),error => {
    assert.equal(error.code,1);
    assert.equal(error.stdout,'');
    assert.match(error.stderr,/Pane has closed/);
    assert.ok(!error.stderr.includes(original.token));
    return true;
  });
  assert.deepEqual(seen,[{action:'focus',id:'closed'}]);
});

function wire(session, message) {
  const {id,token} = JSON.parse(fs.readFileSync(session.descriptor));
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\ucli-ide-'+id : '/tmp/ucli-ide-'+id+'/control';
  return new Promise((resolve,reject) => {
    const client = net.createConnection(address);
    client.setEncoding('utf8');
    client.setTimeout(3000,() => client.destroy(new Error('Timed out waiting for pipe.')));
    client.on('error',reject);
    let body = '', challenged = false;
    client.on('data',data => {
      body += data;
      if (!challenged && body.includes('\n')) {
        challenged = true;
        client.write(message(token,body.trim()) + '\n');
        body = '';
      }
    });
    client.on('end',() => resolve(JSON.parse(body)));
  });
}

test('server rejects malformed, oversized, replayed and unauthorized wire messages before dispatch', async t => {
  const seen = [];
  const {control} = setup(t,command => { seen.push(command); return command; });
  const session = await control.start();
  const make = args => (token,challenge) => JSON.stringify({args,
    proof:crypto.createHmac('sha256',token).update(challenge).update(JSON.stringify(args)).digest('hex')});
  let frame;
  assert.deepEqual((await wire(session,(...values) => frame=make(['list'])(...values))).result,{action:'list'});
  for (const invalid of [() => frame, () => '{', () => 'x'.repeat(5000), make(['send','text']), make(['list','extra'])]) {
    assert.match((await wire(session,invalid)).error,/refused/);
  }
  assert.deepEqual(seen,[{action:'list'}]);
});

test('an in-flight action cannot queue another mutation or be silently retried', async t => {
  let finish, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  const seen = [];
  const {control} = setup(t,command => { seen.push(command); entered(); return pending; });
  const session = await control.start();
  const first = request(session.descriptor,['create','cli']);
  await ready;
  await assert.rejects(request(session.descriptor,['create','cli']),/in progress/);
  const interrupted = assert.rejects(first,/before retrying/);
  await control.stop();
  await interrupted;
  finish({done:true});
  assert.deepEqual(seen,[{action:'create',kind:'cli'}]);
});

test('disabling while the endpoint starts cannot publish a late descriptor', async t => {
  const {control,root} = setup(t);
  const opening = assert.rejects(control.start(),/stopped|disabled/);
  await control.stop();
  await opening;
  assert.equal(control.info().running,false);
  assert.deepEqual(fs.readdirSync(path.join(root,'control')),[]);
  const session = await control.start();
  assert.deepEqual(await cli(session,['list']),{action:'list'});
});

test('a missing or overlarge handler result never becomes CLI success', async t => {
  const {control} = setup(t,command => command.action === 'list' ? 'x'.repeat(1024*1024) : undefined);
  const session = await control.start();
  await assert.rejects(cli(session,['list']),/Response too large/);
  await assert.rejects(cli(session,['inspect','item']),/no result/);
});

test('status subcommands name their project and discovery never contacts the editor',async t=>{
  const {control}=setup(t);
  const session=await control.start(),id='project-'+'b'.repeat(24);
  const help=(await execute(process.execPath,[session.cli,'--help'],{windowsHide:true})).stdout;
  const completion=(await execute(process.execPath,[session.cli,'complete'],{windowsHide:true})).stdout.split(/\s+/);
  for(const action of ['connections','attempts','sessions','workflows','attention']){
    assert(help.includes(action));
    assert(completion.includes(action));
    assert.deepEqual(await cli(session,[action,id]),{action,id});
    await assert.rejects(request(session.descriptor,[action]));
    await assert.rejects(request(session.descriptor,[action,id,'unexpected']));
  }
});

test('review requests accept only named screens and a single project ID, completion works offline',async t=>{
  const {control}=setup(t);
  const session=await control.start();
  const sections=['connections','attempts','attention','events','sessions','workspaces','tools','workflows'];
  for(const kind of sections)assert.deepEqual(await request(session.descriptor,['review',kind,'p']),{action:'review',kind,id:'p'});
  for(const kind of ['constructor','__proto__','toString','ucli.stopModel','commands','send','tool'])
    await assert.rejects(request(session.descriptor,['review',kind,'p']));
  await assert.rejects(request(session.descriptor,['review','tools','p','extra']));
  await assert.rejects(request(session.descriptor,['review','sessions','']));
  assert.deepEqual(await cli(session,['workspaces']),{action:'workspaces'});
  await control.stop();
  const result=await execute(process.execPath,[session.cli,'complete','review','a'],{windowsHide:true});
  assert.deepEqual(result.stdout.trim().split(/\s+/),['attempts','attention']);
});
