'use strict';
// Run with node --test ide/tests/projects.test.js. The editor boundary is doubled,
// but each repository and all Git metadata probes are real and local.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');

class Signal {
  listeners = new Set();
  event = cb => {
    this.listeners.add(cb);
    return {dispose: () => this.listeners.delete(cb)};
  };
  fire(value) { for (const cb of this.listeners) cb(value); }
  dispose() { this.listeners.clear(); }
}

const folders = new Signal(), files = new Signal(), trust = new Signal(), focus = new Signal();
let provider, picked, open, rejected = false;
const local = dir => ({name: path.basename(dir), uri: {scheme: 'file', fsPath: dir}});
const vscode = {
  EventEmitter: Signal,
  TreeItem: class { constructor(label) { this.label = label; } },
  ThemeIcon: class { constructor(id) { this.id = id; } },
  workspace: {
    isTrusted: true, workspaceFolders: [], onDidChangeWorkspaceFolders: folders.event,
    onDidGrantWorkspaceTrust: trust.event,
    createFileSystemWatcher: () => ({onDidChange: files.event, onDidCreate: files.event,
      onDidDelete: files.event, dispose() {}}),
    updateWorkspaceFolders(index, count, {uri}) {
      if (rejected) return false;
      this.workspaceFolders.splice(index, count, local(uri.fsPath));
      folders.fire();
      return true;
    }
  },
  window: {
    registerTreeDataProvider(name, tree) {
      assert.equal(name, 'ucli.projects');
      provider = tree;
      return {dispose() {}};
    },
    onDidChangeWindowState: focus.event,
    showQuickPick: async choices => choices[picked],
    showOpenDialog: async () => open,
    showErrorMessage: message => assert.fail(message)
  }
};
const load = Module._load;
let createProjects;
try {
  Module._load = function (name, ...rest) {
    return name === 'vscode' ? vscode : load.call(this, name, ...rest);
  };
  ({createProjects} = require('../extension/projects'));
} finally { Module._load = load; }

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ucli-roots-'));
  const dirs = ['one', 'two', 'three'].map(d => path.join(root, d, 'same name'));
  for (const d of dirs) fs.mkdirSync(d, {recursive: true});
  vscode.workspace.workspaceFolders = dirs.slice(0, 2).map(local);
  vscode.workspace.isTrusted = true;
  open = picked = undefined;
  rejected = false;
  const state = new Map();
  const context = {subscriptions: [], workspaceState: {
    get: key => state.get(key), update: async (key, value) => state.set(key, value)
  }};
  function close() {
    for (const s of context.subscriptions.splice(0)) s.dispose();
  }
  t.after(() => { close(); fs.rmSync(root, {recursive: true, force: true}); });
  return {dirs, context, state, close};
}

test('same-named roots have stable targets, distinct visible labels and local checkout context', async t => {
  const {dirs, context, close} = setup(t);
  const git = (...args) => execFileSync('git', ['-C', dirs[1], ...args], {windowsHide: true});
  git('init', '--quiet', '-b', 'topic/one');
  git('config', '--local', 'branch.topic/one.github-pr-owner-number', 'org#app#17');
  const options = {onSelect: async () => {}, unread: id => Number(id === b.id),
    latest: id => id === b.id ? 'Review\nchanges' : ''};
  const tabs = createProjects(context, options);
  await tabs.ready();
  const [a, b] = tabs.list();
  assert.notEqual(a.id, b.id);
  assert.equal(a.branch, '');
  assert.equal(b.branch, 'topic/one');
  assert.equal(b.pr, 'org/app#17');
  for (const port of [3000, -1, 90000, '8888', 3000, 8080]) tabs.notePort(b.id, port);
  const items = provider.getChildren().map(p => provider.getTreeItem(p));
  assert.notEqual(items[0].label, items[1].label);
  assert.equal(items[0].iconPath.id, 'check');
  assert.match(items[1].description, /1 unread.*topic\/one.*org\/app#17.*:8080 :3000.*Review changes/);
  assert.equal(items[1].command.arguments[0], b.id);
  assert.ok(items[1].tooltip.includes(dirs[1]));
  tabs.list()[1].ports.length = 0;
  assert.deepEqual(tabs.list()[1].ports, [8080, 3000]);
  git('symbolic-ref', 'HEAD', 'refs/heads/other');
  files.fire();
  await tabs.ready();
  assert.equal(tabs.list()[1].branch, 'other');
  assert.equal(tabs.list()[1].pr, '');
  await tabs.select(b.id);
  close();
  vscode.workspace.workspaceFolders.reverse();
  const next = createProjects(context, options);
  await next.ready();
  assert.equal(next.current().path, dirs[1]);
  assert.equal(next.current().id, b.id);
  assert.deepEqual(next.current().ports, []);
});

test('rapid switches run serially, rejected changes roll back and stale IDs never retarget', async t => {
  const {context, state} = setup(t);
  const seen = [];
  let fail = false;
  const tabs = createProjects(context, {onSelect: async (next, previous) => {
    seen.push([next, previous]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tabs.current().id, next);
    if (fail) throw new Error('rejected');
  }});
  await tabs.ready();
  const [a, b] = tabs.list();
  await Promise.all([tabs.select(b.id), tabs.select(a.id)]);
  assert.deepEqual(seen, [[b.id, a.id], [a.id, b.id]]);
  fail = true;
  await assert.rejects(tabs.select(b.id), /rejected/);
  assert.equal(tabs.current().id, a.id);
  assert.deepEqual([...state.values()], [a.id]);
  fail = false;
  vscode.workspace.workspaceFolders.pop();
  folders.fire();
  await tabs.ready();
  await assert.rejects(tabs.select(b.id), /no longer open/);
  assert.equal(tabs.current().id, a.id);
  assert.equal(seen.length, 3);
});

test('folder picker, existing root, failed add, new root and removal use actual membership', async t => {
  const {dirs, context} = setup(t);
  const tabs = createProjects(context, {onSelect: async () => {}});
  await tabs.ready();
  await tabs.select();
  await tabs.add();
  assert.equal(tabs.current().path, dirs[0]);
  picked = 1;
  await tabs.select();
  assert.equal(tabs.current().path, dirs[1]);
  open = [local(dirs[0]).uri];
  await tabs.add();
  assert.equal(tabs.current().path, dirs[0]);
  assert.equal(tabs.list().length, 2);
  open = [local(dirs[2]).uri];
  rejected = true;
  await assert.rejects(tabs.add(), /could not add/);
  assert.equal(tabs.list().length, 2);
  rejected = false;
  await tabs.add();
  await tabs.ready();
  assert.equal(tabs.current().path, dirs[2]);
  vscode.workspace.workspaceFolders.pop();
  folders.fire();
  await tabs.ready();
  assert.equal(tabs.current().path, dirs[0]);
});

test('untrusted and foreign folders do not expose Git data or become local targets', async t => {
  const {dirs, context} = setup(t);
  execFileSync('git', ['-C', dirs[0], 'init', '--quiet', '-b', 'topic'], {windowsHide: true});
  vscode.workspace.isTrusted = false;
  vscode.workspace.workspaceFolders.push({name: 'other', uri: {scheme: 'vscode-remote'}});
  const tabs = createProjects(context, {onSelect: async () => {}});
  await tabs.ready();
  assert.equal(tabs.list().length, 2);
  assert.equal(tabs.current().branch, '');
  vscode.workspace.isTrusted = true;
  trust.fire();
  await tabs.ready();
  assert.equal(tabs.current().branch, 'topic');
});
