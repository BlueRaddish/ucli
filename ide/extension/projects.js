'use strict';
const vscode = require('vscode');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

const run = promisify(execFile);
// Keep inherited Git overrides from attributing the launching shell's repo to every folder.
const gitEnv = {...process.env, GIT_TERMINAL_PROMPT: '0'};
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete gitEnv[name];
const selectionKey = 'ucli.project.current.v1';

function projectID(folder) {
  const resolved = path.resolve(folder);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  return 'project-' + createHash('sha256').update(key).digest('hex').slice(0, 24);
}

// Read only local metadata. Git resolves worktree pointers, packed refs and
// branch names containing slashes. A missing Git or an unsafe repo is normal.
async function readGit(folder) {
  async function git(...args) {
    try {
      const {stdout} = await run('git', ['--no-optional-locks', '-C', folder, ...args],
        {env: gitEnv, windowsHide: true, maxBuffer: 8192, timeout: 3500});
      return stdout.trim();
    } catch { return ''; }
  }
  const branch = await git('symbolic-ref', '--short', '--quiet', 'HEAD');
  if (!branch) return {branch: '', pr: ''};
  const value = await git('config', '--local', '--get', 'branch.' + branch + '.github-pr-owner-number');
  const pr = /^([\w.-]+)#([\w.-]+)#([1-9]\d*)$/.exec(value);
  return {branch, pr: pr ? pr[1] + '/' + pr[2] + '#' + pr[3] : ''};
}

// Distinguish identical folder labels in the row itself, even outside Git.
function label(project, all) {
  const peers = all.filter(p => p.name === project.name && p.id !== project.id);
  if (!peers.length) return project.name;
  const parts = project.path.split(path.sep);
  let suffix = parts.pop();
  while (parts.length && peers.some(p => p.path === suffix || p.path.endsWith(path.sep + suffix))) {
    suffix = parts.pop() + path.sep + suffix;
  }
  return suffix;
}

function createProjects(context, {onSelect, unread = () => 0, latest = () => ''}) {
  const changed = new vscode.EventEmitter();
  const metadata = new vscode.EventEmitter();
  let rows = [], active, adding, disposed = false, queue = Promise.resolve(), pending = Promise.resolve();
  const list = () => rows.map(p => ({...p, ports: [...p.ports]}));
  const current = () => list().find(p => p.id === active);
  const refresh = () => changed.fire();
  function readFolders() {
    const prior = new Map(rows.map(p => [p.id, p]));
    rows = (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => {
      const id = projectID(f.uri.fsPath);
      return {branch: '', pr: '', ports: [], ...prior.get(id), id, name: f.name, path: f.uri.fsPath};
    });
  }
  readFolders();
  const saved = context.workspaceState.get(selectionKey);
  active = rows.some(p => p.id === saved) ? saved : rows[0]?.id;

  function reloadGit() {
    const batch = rows;
    // Collapse overlapping watcher events and bound concurrent Git processes.
    const task = pending.then(async () => {
      let index = 0;
      const valid = () => !disposed && batch === rows && pending === task;
      async function worker() {
        while (valid() && index < batch.length) {
          const project = batch[index++];
          const info = vscode.workspace.isTrusted ? await readGit(project.path) : {branch: '', pr: ''};
          if (valid()) Object.assign(project, info);
        }
      }
      await Promise.all([worker(), worker()]);
      if (valid()) { refresh(); metadata.fire(); }
    });
    pending = task;
    return task;
  }

  function notePort(id, port) {
    const project = rows.find(p => p.id === id);
    if (!project || !Number.isInteger(port) || port < 1 || port > 65535) return;
    // Recently opened previews are hints, never evidence of a listening server.
    if (project.ports[0] === port) return;
    project.ports = [port, ...project.ports.filter(p => p !== port)].slice(0, 8);
    refresh();
    metadata.fire();
  }

  function describe(project) {
    const count = unread(project.id);
    const last = String(latest(project.id) || '').replace(/\s+/g, ' ').slice(0, 120);
    const text = [count ? count + ' unread' : '', project.branch, project.pr,
      project.ports.map(p => ':' + p).join(' '), last].filter(Boolean).join(' · ');
    return {count, text, last};
  }
  const tree = {
    onDidChangeTreeData: changed.event,
    getChildren: parent => parent ? [] : list(),
    getTreeItem(project) {
      const selected = active === project.id;
      const {count, text, last} = describe(project);
      const item = new vscode.TreeItem(label(project, rows));
      item.id = project.id;
      item.iconPath = new vscode.ThemeIcon(selected ? 'check' : count ? 'bell-dot' : 'folder');
      item.description = text;
      item.tooltip = [project.path, selected ? 'Current project' : 'Switch project',
        project.branch && 'Branch: ' + project.branch, project.pr && 'PR: ' + project.pr,
        project.ports.length && 'Recent previews: ' + project.ports.join(', '),
        count && count + ' unread', last].filter(Boolean).join('\n');
      item.accessibilityInformation = {label: item.tooltip.replaceAll('\n', ', ')};
      item.command = {command: 'ucli.selectProject', title: 'Switch Project', arguments: [project.id]};
      return item;
    }
  };

  async function switchTo(id) {
    if (!rows.some(p => p.id === id) && !(id === undefined && !rows.length)) {
      throw new Error('That project is no longer open. Choose a current project.');
    }
    if (active === id) return current();
    const previous = active;
    await context.workspaceState.update(selectionKey, id);
    try {
      // Membership can change while the editor is saving the selection.
      if (id && !rows.some(p => p.id === id)) {
        throw new Error('That project closed during the switch.');
      }
      active = id;
      await onSelect(id, previous);
    } catch (error) {
      if (rows.some(p => p.id === previous)) {
        active = previous;
        await context.workspaceState.update(selectionKey, previous);
      }
      throw error;
    } finally { refresh(); }
    return current();
  }
  function enqueue(id) {
    const next = queue.then(() => switchTo(id));
    queue = next.catch(() => {});
    return next;
  }
  async function select(id) {
    if (id === undefined) {
      if (!rows.length) return add();
      const choice = await vscode.window.showQuickPick(rows.map(p => ({
        id: p.id, label: label(p, rows), detail: p.path,
        description: [active === p.id && 'Current', describe(p).text].filter(Boolean).join(' · ')
      })), {title: 'Switch Project', matchOnDescription: true, matchOnDetail: true});
      if (!choice) return;
      id = choice.id;
    }
    return enqueue(id);
  }
  async function add() {
    const chosen = await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Add Project'
    });
    if (!chosen?.length) return;
    const uri = chosen[0];
    if (uri.scheme !== 'file') throw new Error('Choose a local project folder.');
    const id = projectID(uri.fsPath);
    if (rows.some(p => p.id === id)) return select(id);
    if (adding) throw new Error('Another folder is still being added.');
    adding = id;
    // Code-OSS may reload the extension host when converting a window into a
    // multi-root workspace. Only the folder-change event confirms membership.
    try {
      if (!vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length || 0, 0, {uri})) {
        throw new Error('The editor could not add this folder. Try Add Folder to Workspace.');
      }
    } catch (error) { adding = undefined; throw error; }
  }

  function foldersChanged() {
    readFolders();
    const requested = adding;
    adding = undefined;
    const next = rows.find(p => p.id === requested) || current() || rows[0];
    refresh();
    reloadGit();
    if (next?.id !== active) enqueue(next?.id).catch(error => vscode.window.showErrorMessage(error.message));
  }

  context.subscriptions.push(changed, metadata, {dispose() { disposed = true; }},
    vscode.window.registerTreeDataProvider('ucli.projects', tree),
    vscode.workspace.onDidChangeWorkspaceFolders(foldersChanged),
    vscode.workspace.onDidGrantWorkspaceTrust(reloadGit),
    vscode.window.onDidChangeWindowState(state => { if (state.focused) reloadGit(); }));
  const watcher = vscode.workspace.createFileSystemWatcher('**/.git/{HEAD,config}');
  context.subscriptions.push(watcher, watcher.onDidChange(reloadGit), watcher.onDidCreate(reloadGit),
    watcher.onDidDelete(reloadGit));
  reloadGit();
  return {list, current, select, add, refresh, notePort, ready: () => pending, onChange: metadata.event};
}

module.exports = {createProjects};
