'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {createCapacity,HELD,STALE,UNAVAILABLE} = require('../extension/models-capacity');

const digest = 'ab'.repeat(32);
const route = {provider:'codex',name:'fixture-model',digest,checkedAt:1,
  profile:{label:'synthetic-label',home:'synthetic-home'}};
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'ucli-claim-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const dir = path.join(root,'codex-capacity-v1');
  const slot = path.join(dir,digest+'.lock');
  const last = path.join(dir,digest+'.last');
  return {root,dir,slot,last,client:createCapacity(root)};
}

function host(root,code) {
  const child = spawnSync(process.execPath,['-e',[
    "const {createCapacity,HELD,STALE} = require(process.argv[1]);",
    "const assert = require('node:assert/strict');",
    "const client = createCapacity(process.argv[2]);",
    "const route = {provider:'codex',digest:'AB'.repeat(32),name:'other',checkedAt:1};",code
  ].join('\n'),require.resolve('../extension/models-capacity'),root],{
    encoding:'utf8',windowsHide:true,timeout:10000
  });
  assert.ifError(child.error);
  assert.equal(child.status,0,child.stderr);
}

test('Codex aliases and another editor process share a single advisory reservation',async t=>{
  const {root,dir,client,slot,last} = fixture(t);
  const alias = {...route,profile:{label:'elsewhere'},name:'other'};
  assert.equal(client.reason(route),'');
  assert.equal(fs.existsSync(dir),false);
  const release = client.reserve(route);
  assert.equal(createCapacity(root).reason(alias),HELD);
  assert.throws(()=>client.reserve(alias),{message:HELD});
  host(root,'assert.equal(client.reason(route),HELD); assert.throws(()=>client.reserve(route),{message:HELD});');
  assert.equal(fs.readFileSync(path.join(slot,fs.readdirSync(slot)[0]),'utf8'),'');
  const other = {...route,digest:'cd'.repeat(32)};
  client.reserve(other)();
  assert.equal(client.reason(other),STALE);
  assert.equal(client.reason(route),HELD);
  release();
  assert.equal(fs.existsSync(slot),false);
  const when = Number(fs.readFileSync(last,'utf8'));
  assert(when > 0);
  assert.equal(client.reason({...alias,checkedAt:when}),STALE);
  assert.throws(()=>client.reserve({...alias,checkedAt:when}),{message:STALE});
  host(root,'assert.equal(client.reason(route),STALE); assert.throws(()=>client.reserve(route),{message:STALE});');
  await delay(10);
  const fresh = {...alias,checkedAt:Date.now()};
  assert.equal(client.reason(fresh),'');
  const second = client.reserve(fresh);
  release(); // A stale callback cannot release a later owner.
  assert.equal(client.reason(route),HELD);
  second();
  assert.equal(client.reason(fresh),STALE);
  assert.deepEqual(fs.readdirSync(dir).sort(),[digest+'.last',other.digest+'.last']);
  assert.match(fs.readFileSync(last,'utf8'),/^\d{13}\n$/);
});

test('definite process death invalidates readings and requires a new check before reuse',async t=>{
  const {root,client,slot} = fixture(t);
  host(root,'client.reserve(route);');
  assert(fs.existsSync(slot));
  const during = {...route,checkedAt:Date.now()};
  assert.throws(()=>client.reserve(during),{message:STALE});
  assert.equal(fs.existsSync(slot),false);
  assert.equal(createCapacity(root).reason(during),STALE);
  await delay(10);
  client.reserve({...during,checkedAt:Date.now()})();
  assert.equal(client.reason({...route,checkedAt:Date.now()+60000}),STALE);
});

test('ambiguous process state always keeps the original slot',t=>{
  const {client,slot} = fixture(t);
  const release = client.reserve(route);
  const kill = t.mock.method(process,'kill',(_pid,signal)=>{
    assert.equal(signal,0);
    throw Object.assign(new Error('fixture'),{code:'EPERM'});
  });
  const before = fs.readdirSync(slot);
  assert.equal(client.reason(route),HELD);
  assert.throws(()=>client.reserve(route),{message:HELD});
  kill.mock.restore();
  assert.deepEqual(fs.readdirSync(slot),before);
  release();
});

test('a complete turn between observation and rename invalidates the preflight',t=>{
  const {client,last,slot} = fixture(t);
  const rename = fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (to===slot) fs.writeFileSync(last,Date.now()+'\n');
    return rename(from,to);
  });
  assert.throws(()=>client.reserve(route),{message:STALE});
  assert.equal(fs.existsSync(slot),false);
  assert.equal(client.reason(route),STALE);
});

test('an owner arriving during acquisition keeps the slot and the loser removes only its own staging files',t=>{
  const {client,root,slot,dir} = fixture(t);
  const rename = fs.renameSync;
  let entered = false,release;
  t.mock.method(fs,'renameSync',(from,to)=>{
    if (!entered && to===slot) {
      entered = true;
      release = createCapacity(root).reserve(route);
    }
    return rename(from,to);
  });
  assert.throws(()=>client.reserve(route),{message:HELD});
  assert.deepEqual(fs.readdirSync(dir),[digest+'.lock']);
  assert.equal(client.reason(route),HELD);
  release();
  assert.equal(client.reason(route),STALE);
});

test('a failed durable release stays reserved and may finish later',t=>{
  const {client,slot} = fixture(t);
  const release = client.reserve(route);
  const sync = t.mock.method(fs,'fsyncSync',()=>{throw new Error('fixture');});
  assert.throws(release,{message:UNAVAILABLE});
  assert.equal(client.reason(route),HELD);
  sync.mock.restore();
  release();
  assert.equal(client.reason(route),STALE);
  // Crash after moving the stamped marker and before directory cleanup.
  fs.mkdirSync(slot);
  assert.equal(client.reason(route),STALE);
  assert.equal(fs.existsSync(slot),false);
});

test('malformed metadata, path redirection and invalid pool IDs fail closed',t=>{
  const {root,client,slot,last,dir} = fixture(t);
  function unavailable(scope,r=route) {
    assert.equal(scope.reason(r),UNAVAILABLE);
    assert.throws(()=>scope.reserve(r),{message:UNAVAILABLE});
  }
  for (const candidate of [undefined,'relative',path.join(root,'folder')+path.sep+'..',path.parse(root).root])
    unavailable(createCapacity(candidate));
  for (const value of [undefined,'id','..',digest+'../','z'.repeat(64),[digest]])
    unavailable(client,{...route,digest:value});
  assert.equal(fs.existsSync(dir),false);
  const target = path.join(root,'elsewhere');
  fs.mkdirSync(target);
  fs.symlinkSync(target,dir,process.platform==='win32'?'junction':'dir');
  unavailable(client);
  unavailable(createCapacity(path.join(dir,'absent','storage')));
  assert.deepEqual(fs.readdirSync(target),[]);
  fs.unlinkSync(dir);
  fs.mkdirSync(slot,{recursive:true});
  unavailable(client);
  fs.writeFileSync(path.join(slot,'bad'),'');
  unavailable(client);
  fs.unlinkSync(path.join(slot,'bad'));
  fs.rmdirSync(slot);
  fs.writeFileSync(last,'not a timestamp');
  unavailable(client);
  assert.equal(fs.readFileSync(last,'utf8'),'not a timestamp');
  fs.unlinkSync(last);
  const release = client.reserve(route);
  const owner = path.join(slot,fs.readdirSync(slot)[0]);
  fs.linkSync(owner,last);
  unavailable(client);
  assert.throws(release,{message:UNAVAILABLE});
  fs.unlinkSync(last);
  fs.writeFileSync(owner,'damaged stamp');
  assert.throws(release,{message:UNAVAILABLE});
  assert.equal(fs.existsSync(last),false);
});

test('non-Codex routes never touch storage',()=>{
  const capacity = createCapacity(undefined);
  for (const candidate of [undefined,{...route,provider:'anthropic'},{provider:'claude'},{}]) {
    assert.equal(capacity.reason(candidate),'');
    capacity.reserve(candidate)();
  }
});
