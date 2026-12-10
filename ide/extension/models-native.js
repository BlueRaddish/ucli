'use strict';

// Deliberately metadata only. Even "--version" executes whatever the shell
// resolves, including project-local wrappers. Never invoke a discovered path.
const vscode = require('vscode');
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const path = require('node:path');

const ui = vscode.window;
const agents = [
  {label:'Codex',command:'codex'},
  {label:'Claude Code',command:'claude'},
  {label:'Antigravity',command:'agy'},
  {label:'Meta Muse Code',command:'muse',discoveryOnly:true}
];
const windows = process.platform === 'win32';
const extensions = windows ? ['.exe','.com','.cmd','.bat','.ps1'] : [''];
const normalize = value => windows ? path.normalize(value).toLowerCase() : path.normalize(value);
let checking = false;
let snapshot;
function launcherStatus(){
  if(!snapshot)return;
  try{if(JSON.stringify(allowed())===snapshot.roots)return snapshot.rows;}catch{}
}

function allowed() {
  const roots = vscode.workspace.workspaceFolders || [];
  if (!vscode.workspace.isTrusted || vscode.env.remoteName ||
      !roots.length || roots.some(folder => folder.uri.scheme !== 'file'))
    throw new Error('Open a trusted local folder to check native launcher availability.');
  return roots.map(folder => normalize(folder.uri.fsPath));
}

function locations(roots) {
  const unique = new Map();
  let skipped = 0;
  for (let dir of (process.env.PATH || '').split(path.delimiter)) {
    if (windows && dir.startsWith('"') && dir.endsWith('"')) dir = dir.slice(1,-1);
    if (!path.isAbsolute(dir) || /[\p{Cc}\p{Cf}]/u.test(dir) ||
        (windows && !/^[A-Za-z]:[\\/][^:]*$/.test(dir)) || /^[/\\]{2}/.test(dir)) {
      skipped++;
      continue;
    }
    dir = path.normalize(dir);
    const key = normalize(dir);
    if (unique.has(key)) continue;
    if (unique.size >= 128 || roots.some(root => {
      const diff = path.relative(root,key);
      return !path.isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + path.sep);
    })) {
      skipped++;
      continue;
    }
    unique.set(key,dir);
  }
  return {dirs:[...unique.values()],skipped};
}

async function discover(roots,token) {
  const {dirs,skipped} = locations(roots);
  const found = agents.map(() => []);
  let next = 0, unreadable = 0;
  // No directory listings, recursive walk, shell, registry, version probe,
  // credential inspection or process enumeration. Probe fixed filenames only.
  async function worker() {
    while (!token.isCancellationRequested && next < dirs.length) {
      const order = next++;
      for (const [i,agent] of agents.entries()) {
        for (const ext of extensions) {
          if (token.isCancellationRequested) return;
          const candidate = path.join(dirs[order],agent.command + ext);
          try {
            const stat = await fs.lstat(candidate);
            let type;
            if (stat.isSymbolicLink()) type = 'Link · target unchecked';
            else if (!stat.isFile()) continue;
            else if (!windows) {
              await fs.access(candidate,constants.X_OK);
              type = 'Executable candidate';
            } else type = ['.cmd','.bat','.ps1'].includes(ext) ? 'Script candidate' : 'Executable candidate';
            found[i].push({candidate,type,order});
          } catch (e) {
            if (!['ENOENT','ENOTDIR'].includes(e.code)) unreadable++;
          }
        }
      }
    }
  }
  await Promise.all(Array.from({length:4},worker));
  return {skipped, unreadable, found:found.map(items => items.sort((a,b) => a.order - b.order))};
}

async function nativeConnections() {
  if (checking) return;
  checking = true;
  try {
    const roots = allowed();
    const action = await ui.showInformationMessage('Check native agent launchers?', {
      modal:true, detail:'Look for codex, claude, agy and muse filenames in up to 128 absolute editor PATH directories. This includes any mounted drives on PATH. Matching paths stay in this window. No programs will run. No credentials or versions will be read.'
    },'Check launchers');
    if (action !== 'Check launchers') return;
    const sameWorkspace = () => {
      if (JSON.stringify(allowed()) !== JSON.stringify(roots)) throw new Error('Workspace changed. Check launchers again.');
    };
    sameWorkspace();
    const report = await ui.withProgress({location:vscode.ProgressLocation.Notification,
      title:'Checking native agent launcher filenames',cancellable:true}, async (_,token) => {
      const result = await discover(roots,token);
      if (!token.isCancellationRequested) return result;
    });
    if (!report) return;
    sameWorkspace();
    const at = new Date().toLocaleString();
    snapshot={roots:JSON.stringify(roots),rows:Object.fromEntries(agents.map((a,i)=>[a.command,
      {checkedAt:Date.now(),count:report.found[i].length}]))};
    const rows = agents.map((agent,i) => {
      const hits = report.found[i];
      const description = hits.length ? hits.length + (hits.length === 1 ? ' candidate' : ' candidates') : 'No candidate found';
      return {label:agent.label,description,hits,agent,
        detail:agent.command + ' · version, account and capabilities unverified'};
    });
    const selected = await ui.showQuickPick(rows,{title:'Native agent launchers · ' + at,
      placeHolder:'Choose an agent to inspect matches and limits. Nothing has been launched.'});
    if (!selected) return;
    sameWorkspace();
    const {agent,hits} = selected;
    const detail = [
      'Checked ' + at + ' · editor PATH · ' + agent.command,
      hits.length ? hits.slice(0,8).map(h => h.type + '\n' + h.candidate).join('\n\n') :
        'Check installation and editor PATH. Restart the editor after changing PATH.',
      hits.length > 8 ? 'Additional matches · ' + (hits.length - 8) : '',
      'Skipped PATH entries · ' + report.skipped + ' · unsuccessful metadata checks apart from missing files · ' + report.unreadable,
      'Version, account, subscription and execution support remain unverified. The terminal may resolve aliases, wrappers or a different command. Confirm your shell configuration before launching.'
    ].filter(Boolean).join('\n\n');
    if(agent.discoveryOnly)return ui.showInformationMessage(agent.label+' · '+selected.description,
      {modal:true,detail:detail+'\n\nFilename discovery only. No integrated connection or launch adapter.'});
    const launch = await ui.showInformationMessage(agent.label + ' · ' + selected.description,
      {modal:true,detail}, 'Open native launch picker…');
    if (launch === 'Open native launch picker…') {
      sameWorkspace();
      await vscode.commands.executeCommand('ucli.openAgent');
    }
  } finally { checking = false; }
}

module.exports = {nativeConnections,launcherStatus};
