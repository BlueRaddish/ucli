'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function evidence(project, event, diff) {
  if (!project || !event?.file || project.id !== event.projectId || path.isAbsolute(event.file) ||
      /[:\x00-\x1f]/.test(event.file)) throw new Error('This event has no available project file.');
  const root = await fs.realpath(project.path);
  const file = await fs.realpath(path.resolve(root, event.file)).catch(() => null);
  const rel = file && path.relative(root, file);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ||
      !(await fs.stat(file)).isFile()) throw new Error('This file is missing or outside the original project.');
  const uri = vscode.Uri.file(file);
  if (diff) {
    const git = vscode.extensions.getExtension('vscode.git');
    const api = (await git?.activate())?.getAPI(1);
    const repo = api?.getRepository(uri);
    if (!repo || !vscode.workspace.isTrusted) throw new Error('Open a trusted Git checkout to view this diff.');
    const base = api.toGitUri(uri, 'HEAD');
    await vscode.workspace.openTextDocument(base).catch(() => {
      throw new Error('This file has no readable HEAD version. Open the file to review it.');
    });
    await vscode.commands.executeCommand('vscode.diff', base, uri, path.basename(file) + ' · HEAD ↔ working file');
  } else {
    const doc = await vscode.workspace.openTextDocument(uri);
    const line = Math.max(0, Math.min(doc.lineCount - 1, (Number(event.line) || 1) - 1));
    await vscode.window.showTextDocument(doc, {preview: false, selection: new vscode.Range(line,0,line,0)});
  }
}

function createInbox(context, {activity, projects, open, visible = () => true}) {
  const change = new vscode.EventEmitter();
  const alerts = () => activity.list().filter(e => visible(e) && ['waiting','failed','result','ended'].includes(e.state));
  const tree = vscode.window.createTreeView('ucli.inboxView', {treeDataProvider: {
    onDidChangeTreeData: change.event,
    getChildren: parent => parent ? [] : alerts().sort((a,b) => Number(b.unread) - Number(a.unread)),
    getTreeItem(event) {
      const item = new vscode.TreeItem(event.title);
      const project = projects.list().find(p => p.id === event.projectId);
      item.id = event.id;
      const duplicate = project && projects.list().some(p => p.id !== project.id && p.name === project.name);
      const name = duplicate ? path.join(path.basename(path.dirname(project.path)), project.name) : project?.name;
      item.description = (event.unread ? 'Unread · ' : '') + (name || 'Unavailable project');
      item.iconPath = new vscode.ThemeIcon(event.unread ? 'bell-dot' : 'history',
        event.unread ? new vscode.ThemeColor('notificationsWarningIcon.foreground') : undefined);
      item.tooltip = [project?.path, event.source, event.title, event.detail, new Date(event.at).toLocaleString()].filter(Boolean).join('\n');
      item.command = {command:'ucli.openAlert', title:'Open original activity', arguments:[event.id]};
      return item;
    }
  }});
  let jumping;
  async function next() {
    if (jumping) return jumping;
    const event = alerts().find(e => e.unread);
    if (!event) return vscode.window.showInformationMessage('UCLI inbox is clear.');
    jumping = open(event.id);
    try { await jumping; } finally { jumping = undefined; }
  }
  function refresh() {
    const value = alerts().filter(e => e.unread).length;
    tree.badge = value ? {value, tooltip:value + ' unread alerts'} : undefined;
    change.fire();
  }
  context.subscriptions.push(change, tree);
  return {refresh, next};
}

// Only commands explicitly submitted through this action are observed. Terminal output
// stays in memory and is discarded when the window closes.
function commandTracker(context, {activity, refresh}) {
  const live = new Map(), runs = new Map();
  let update;
  context.subscriptions.push({dispose(){ clearTimeout(update); }});
  function publish(run, state, title) {
    return activity.record({...run, id:crypto.randomUUID(), state, title, source:'Project command'});
  }
  context.subscriptions.push(vscode.window.onDidEndTerminalShellExecution(e => {
    const run = runs.get(e.execution);
    if (!run) return;
    runs.delete(e.execution);
    const code = e.exitCode;
    publish(run, code === 0 ? 'result' : code === undefined ? 'ended' : 'failed',
      code === undefined ? 'Command ended · exit status unknown' : 'Command exited with code ' + code)
      .catch(error => vscode.window.showErrorMessage(error.message));
  }));
  async function start(terminal, projectId, paneId, command) {
    if (!terminal.shellIntegration) throw new Error('Shell integration is unavailable. Run the command directly in the open terminal.');
    const run = {projectId, paneId, sessionId:paneId, turnId:crypto.randomUUID()};
    const execution = terminal.shellIntegration.executeCommand(command);
    const stream = execution.read();
    runs.set(execution,run);
    live.set(run.turnId,{command,output:''});
    while(live.size>20)live.delete(live.keys().next().value);
    const started = publish(run,'running','Tracking shell command');
    (async () => {
      for await (const text of stream) {
        const current = live.get(run.turnId);
        if (!current) break;
        current.output = (current.output + require('node:util').stripVTControlCharacters(text)).slice(-16000);
        if (!update) update = setTimeout(() => {update=undefined;refresh();},150);
      }
    })().catch(() => vscode.window.showWarningMessage('Output stream interrupted. Check the original terminal.'));
    await started;
    return run.turnId;
  }
  return {start, get:turn => live.get(turn)};
}
const {createNativeWork}=require('./workNative');
module.exports = {createInbox, evidence, commandTracker, createNativeWork};
