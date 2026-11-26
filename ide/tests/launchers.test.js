'use strict';
// Real local files and junctions, with the native dialogs and tracked runner doubled.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createLaunchers} = require('../extension/launchers');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'ucli projects '));
  t.after(() => fs.rmSync(base,{recursive:true, force:true}));
  const root = path.join(base,'checkout');
  const folder = path.join(root,'source folder');
  fs.mkdirSync(folder,{recursive:true});
  const dir = path.join(root,'.ucli');
  const config = path.join(dir,'commands.json');
  const write = commands => {
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(config,typeof commands === 'string' ? commands : JSON.stringify({commands}));
  };
  const storage = new Map(), runs = [], notices = [], messages = [], picks = [], inputs = [], decisions = [];
  const context = {workspaceState:{
    get:(key, fallback) => structuredClone(storage.get(key) ?? fallback),
    update:async (key, rows) => storage.set(key,structuredClone(rows))
  }};
  const active = {id:'alpha', path:root, name:'checkout'};
  const vscode = {workspace:{isTrusted:true}, window:{
    showInputBox:async options => {
      const answer = inputs.shift();
      if (typeof answer === 'function') return answer(options);
      if (answer !== undefined) assert.equal(await options.validateInput(answer),undefined);
      return answer;
    },
    showQuickPick:async items => {
      const choose = picks.shift();
      if (!choose) return;
      const row = items.find(item => [item.action,item.kind,item.id].includes(choose));
      assert(row,'Missing quick pick ' + choose);
      return row;
    },
    showWarningMessage:async (message,options,button) => {
      notices.push({message,options,button});
      if (!options?.modal) return;
      const answer = decisions.shift();
      return typeof answer === 'function' ? answer() : answer;
    },
    showInformationMessage:async message => messages.push(message)
  }};
  const setup = () => createLaunchers(context,{project:() => ({...active}), run:async data => runs.push(data)},vscode);
  return {base,root,folder,dir,config,write,runs,notices,messages,picks,inputs,decisions,context,active,
    vscode,setup,api:setup()};
}

const example = {name:'Run suite',kind:'test',command:'echo test',cwd:'source folder'};

test('picker runs only after reviewing the exact command and absolute project directory',async t => {
  const x = fixture(t);
  assert.deepEqual(await x.api.list(),{items:[],warning:''});
  x.write([example,{name:'Build',kind:'build',command:'echo build'}, {name:'Serve',kind:'dev',command:'echo dev'},
    {name:'Agent',kind:'agent',command:'echo agent'}]);
  const {items,warning} = await x.api.list();
  assert.equal(warning,'');
  assert.deepEqual(items.map(c=>c.kind),['test','build','dev','agent']);
  assert.equal(items[1].cwd,'.');
  assert.equal(items[0].source,'project');
  assert.equal(x.runs.length,0);
  x.picks.push(items[0].id,items[0].id);
  await x.api.pick(); // Escape from the confirmation dialog
  assert.equal(x.runs.length,0);
  const preview = x.notices[0];
  assert.equal(preview.button,'Run');
  assert.equal(preview.options.modal,true);
  assert(preview.options.detail.includes(example.command));
  assert(preview.options.detail.includes(fs.realpathSync(x.folder)));
  assert(preview.options.detail.includes('.ucli/commands.json'));
  x.decisions.push('Run');
  await Promise.all([x.api.pick(),x.api.pick()]);
  assert.equal(x.notices.length,2);
  assert.deepEqual(x.runs,[{command:example.command,name:example.name,cwd:fs.realpathSync(x.folder),projectId:'alpha'}]);
  await assert.rejects(x.api.edit(items[0].id),/unavailable/);
  await assert.rejects(x.api.remove(items[0].id),/unavailable/);
});

test('personal commands survive reopening and support edit, cancellation and confirmed deletion',async t => {
  const x = fixture(t);
  x.inputs.push('Build suite','echo personal','.');
  x.picks.push('add','build');
  await x.api.pick();
  const fresh = x.setup();
  const [old] = (await fresh.list()).items;
  assert.equal(old.source,'personal');
  assert.equal(old.kind,'build');
  x.active.id = 'sibling';
  assert.equal((await fresh.list()).items.length,0);
  await assert.rejects(fresh.launch(old.id),/unavailable/);
  x.active.id = 'alpha';
  x.inputs.push('Changed',undefined);
  await fresh.edit(old.id);
  assert.deepEqual((await fresh.list()).items,[old]);
  x.picks.push('edit',old.id,'dev');
  x.inputs.push('Changed','echo changed','source folder');
  await fresh.pick();
  const [changed] = (await fresh.list()).items;
  assert.equal(changed.name,'Changed');
  assert.equal(changed.kind,'dev');
  assert.equal(changed.cwd,'source folder');
  await assert.rejects(fresh.launch(old.id),/changed/);
  await fresh.remove(changed.id);
  assert.deepEqual((await fresh.list()).items,[changed]);
  x.picks.push('delete',changed.id);
  x.decisions.push('Delete');
  await fresh.pick();
  assert.equal((await fresh.list()).items.length,0);
  assert.equal(x.runs.length,0);
  assert.equal(fs.existsSync(x.dir),false);
});

test('trust loss, project changes or edited project commands invalidate the pending preview',async t => {
  const x = fixture(t);
  x.write([example]);
  const [item] = (await x.api.list()).items;
  x.vscode.workspace.isTrusted = false;
  await assert.rejects(x.api.pick(),/Trust/);
  await assert.rejects(x.api.launch(item.id),/Trust/);
  assert.equal(x.notices.length,0);
  x.vscode.workspace.isTrusted = true;
  x.decisions.push(()=>{x.vscode.workspace.isTrusted=false;return 'Run';});
  await assert.rejects(x.api.launch(item.id),/Trust/);
  x.vscode.workspace.isTrusted = true;
  x.decisions.push(()=>{x.active.id='other';return 'Run';});
  await assert.rejects(x.api.launch(item.id),/Project changed/);
  x.active.id = 'alpha';
  x.decisions.push(()=>{x.write([{...example,command:'echo replaced'}]);return 'Run';});
  await assert.rejects(x.api.launch(item.id),/changed/);
  assert.equal(x.runs.length,0);
});

test('unsafe paths, invisible command text, malformed definitions and large projects fail closed',async t => {
  const x = fixture(t);
  x.inputs.push('Local','echo local','.');
  x.picks.push('test');
  await x.api.add();
  for (const def of ['{not json',' '.repeat(65537),[example,example],Array(65).fill(example),[{...example,kind:'unknown'}],
    [{...example,command:'echo x\nother'}],[{...example,name:'x\u202e'}],[{...example,automatic:true}],
    ...['..','../a','a\\..\\b','C:foo','C:\\','\\\\server\\share','/other','a/.. /b','a:secret'].map(cwd=>[{...example,cwd}])]) {
    x.write(def);
    const {items,warning} = await x.api.list();
    assert(warning);
    assert.equal(items.length,1);
    assert.equal(items[0].source,'personal');
  }
  for (const cwd of ['missing','.ucli/commands.json']) {
    x.write([{...example,cwd}]);
    await assert.rejects(x.api.launch((await x.api.list()).items.at(-1).id),/existing folder/);
  }
  assert.equal(x.notices.length,0);
  assert.equal(x.runs.length,0);
});

test('rejects a redirected project file and a working folder replaced during confirmation',async t => {
  const x = fixture(t);
  const outside = path.join(x.base,'outside');
  fs.mkdirSync(outside);
  const link = path.join(x.root,'link');
  fs.symlinkSync(x.folder,link,'junction');
  x.write([{...example,cwd:'link'}]);
  const [entry] = (await x.api.list()).items;
  x.decisions.push(()=>{
    fs.unlinkSync(link);
    fs.symlinkSync(outside,link,'junction');
    return 'Run';
  });
  await assert.rejects(x.api.launch(entry.id),/inside this project/);
  assert.equal(x.runs.length,0);
  fs.renameSync(x.config,path.join(outside,'commands.json'));
  fs.rmdirSync(x.dir);
  fs.symlinkSync(outside,x.dir,'junction');
  const {items,warning} = await x.api.list();
  assert.equal(items.length,0);
  assert.match(warning,/outside/);
});

test('storage failure produces no success message or execution, and the next save still works',async t => {
  const x = fixture(t);
  const original = x.context.workspaceState.update;
  x.context.workspaceState.update = async () => {throw new Error('disk full');};
  x.inputs.push('Run','echo once','.','Run','echo twice','.');
  x.picks.push('test','test');
  await assert.rejects(x.api.add(),/disk full/);
  assert.equal(x.messages.length,0);
  assert.equal((await x.api.list()).items.length,0);
  x.context.workspaceState.update = original;
  await x.api.add();
  assert.equal((await x.api.list()).items[0].command,'echo twice');
  assert.equal(x.messages.length,1);
  assert.equal(x.runs.length,0);
});
