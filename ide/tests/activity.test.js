'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const child = require('node:child_process');
const {test} = require('node:test');
const {createActivity} = require('../extension/activity');

function context() {
  const saved = new Map();
  return {
    workspaceState:{
      get:(key, fallback) => structuredClone(saved.get(key) ?? fallback),
      update:async (key,value) => { saved.set(key,structuredClone(value)); }
    },
    subscriptions:[]
  };
}
const base = {id:'question',source:'Test agent',projectId:'alpha',paneId:'pane-A',sessionId:'session-1',
  turnId:'turn-2',state:'waiting',title:'Waiting for input'};

test('serialized replay, independent projects, read state and cold restoration', async () => {
  const ctx = context();
  let changes = 0;
  const activity = createActivity(ctx, () => { ++changes; });
  const [a,b] = await Promise.all([activity.record(base),activity.record(base)]);
  assert.deepEqual(a,b);
  assert.equal(changes,1);
  assert.equal(activity.unread('alpha'),1);
  assert.equal(activity.unread('beta'),0);
  await assert.rejects(activity.record({...base,paneId:'pane-B'}), /different event/);
  const other = {...base,id:'other',projectId:'beta',paneId:'pane-B'};
  await Promise.all([activity.record(other), activity.markRead(base.id), activity.record(base)]);
  assert.equal(activity.unread(),1);
  assert.equal(changes,3);
  const restored = createActivity(ctx);
  await restored.record(base);
  assert.deepEqual(restored.list().map(e => [e.id,e.unread]), [['other',true],['question',false]]);
  restored.list()[0].unread = false;
  assert.equal(restored.unread('beta'),1);
  await assert.rejects(restored.markRead('nonexistent'),/no longer/);
});

test('a storage failure never publishes a false update and later writes recover', async () => {
  const ctx = context();
  const write = ctx.workspaceState.update;
  ctx.workspaceState.update = async () => { throw new Error('disk full'); };
  let changes = 0;
  const activity = createActivity(ctx, () => { ++changes; });
  await assert.rejects(activity.record(base),/disk full/);
  assert.equal(activity.list().length,0);
  assert.equal(changes,0);
  ctx.workspaceState.update = write;
  await activity.record(base);
  assert.equal(changes,1);
  assert.equal(activity.unread(),1);
});

test('only project-relative file references and bounded history survive', async () => {
  const activity = createActivity(context());
  for (const file of ['../target','..\\target','C:\\outside','/root','bad:stream','a/./b'])
    await assert.rejects(activity.record({...base,file}),/project-relative/);
  await assert.rejects(activity.record({...base,state:'maybe'}),/Unsupported/);
  await activity.record(base);
  for (let i = 0; i < 320; i++) {
    await activity.record({...base,id:'e' + i,state:'log',file:'src\\file.js',line:23,detail:'abc'.repeat(700)});
  }
  assert.equal(activity.list().length,300);
  assert.equal(activity.list()[0].detail.length,1500);
  assert.equal(activity.list()[0].file,'src/file.js');
  assert.equal(activity.list()[0].line,23);
  assert.equal(activity.unread(),1);
});

function invoke(hook, body) {
  return new Promise((resolve,reject) => {
    const proc = child.spawn(hook.command, hook.args, {windowsHide:true, shell:false});
    let stdout = '', stderr = '';
    proc.stdout.on('data', chunk => { stdout += chunk; });
    proc.stderr.on('data', chunk => { stderr += chunk; });
    proc.on('error',reject);
    proc.on('close',code => resolve({code,stdout,stderr}));
    proc.stdin.end(JSON.stringify(body));
  });
}

test('per-launch native hook helper uses real IPC, redacts payloads and expires with the pane', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ucli synthetic & activity '));
  const savedPath = process.env.PATH;
  const cwd = path.join(home, 'test folder');
  const file = path.join(cwd, 'example file.js');
  const activity = createActivity(context());
  t.after(() => {
    activity.dispose();
    process.env.PATH = savedPath;
    fs.rmSync(home,{recursive:true,force:true});
  });
  fs.mkdirSync(cwd);
  fs.writeFileSync(file, 'synthetic content');
  const bin = path.join(home,process.platform === 'win32' ? 'claude.exe' : 'claude');
  fs.writeFileSync(bin, 'This fixture must never execute.', {mode:0o755});
  process.env.PATH = [home,path.dirname(process.execPath)].join(path.delimiter);
  const options = {projectId:'alpha',paneId:'pane-A',cwd};
  const launch = await activity.prepareClaude(options);
  assert.equal(launch.shellPath,bin);
  assert.equal(launch.shellArgs[0],'--settings');
  await assert.rejects(activity.prepareClaude(options),/already attached/);
  const config = JSON.parse(fs.readFileSync(launch.shellArgs[1],'utf8'));
  assert.deepEqual(Object.keys(config),['hooks']);
  const native = {cwd,session_id:'session-1',prompt_id:'turn-1',prompt:'private question',
    message:'private permission',last_assistant_message:'private answer',transcript_path:'private transcript'};
  async function emit(hook_event_name, extra={}) {
    const hook = config.hooks[hook_event_name][0].hooks[0];
    assert.deepEqual(await invoke(hook,{...native,hook_event_name,...extra}),{code:0,stdout:'',stderr:''});
  }
  await emit('UserPromptSubmit');
  assert.equal(activity.list()[0].state,'running');
  await emit('Notification',{notification_type:'permission_prompt'});
  await emit('Notification',{notification_type:'permission_prompt'});
  assert.equal(activity.unread(),1);
  assert.equal(activity.list()[0].turnId,'turn-1');
  const alert = activity.list()[0];
  await activity.markRead(alert.id);
  await emit('Notification',{notification_type:'permission_prompt'});
  assert.equal(activity.unread(),0);
  await emit('PostToolUse',{tool_name:'Edit',tool_input:{file_path:file,new_string:'private code'},tool_use_id:'tool-1'});
  assert.equal(activity.list()[0].file,'example file.js');
  const outside = path.join(home,'private document');
  fs.writeFileSync(outside,'outside');
  await emit('PostToolUse',{tool_name:'Write',tool_input:{file_path:outside},tool_use_id:'tool-2'});
  assert.equal(activity.list()[0].file,undefined);
  await emit('PostToolUse',{tool_name:'Bash',tool_input:{command:'private shell command'},tool_use_id:'tool-3'});
  await emit('Stop');
  await emit('Stop');
  await emit('Notification',{notification_type:'auth_success'});
  assert.equal(activity.list().length,6);
  assert.equal(activity.list()[0].state,'ended');
  assert.equal(activity.unread('alpha'),1);
  assert.equal(activity.unread('beta'),0);
  assert.ok(!JSON.stringify(activity.list()).includes('private'));
  await emit('UserPromptSubmit',{prompt_id:'turn-2'});
  await emit('Notification',{notification_type:'permission_prompt',prompt_id:'turn-2'});
  assert.equal(activity.unread(),2);
  const helper = config.hooks.Notification[0].hooks[0];
  // Late alerts from the previous turn and forged hook traffic do not publish.
  await emit('Notification',{notification_type:'idle_prompt'});
  const forged = {...helper,args:[...helper.args.slice(0,-1),'wrong']};
  const rejected = await invoke(forged,{...native,hook_event_name:'Stop',prompt_id:'turn-2'});
  assert.equal(rejected.code,1);
  assert.equal(activity.unread(),2);
  activity.closePane('pane-A');
  assert.equal(fs.existsSync(launch.shellArgs[1]),false);
  const expired = await invoke(helper,{...native,hook_event_name:'Notification',notification_type:'idle_prompt'});
  assert.equal(expired.code,1);
  assert.equal(expired.stdout,'');
  assert.ok(!expired.stderr.includes('private'));
  assert.equal(activity.unread(),2);
});
