'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');

const kinds = {test:'Test', build:'Build', dev:'Dev server', agent:'Agent', other:'Other'};
const maxBytes = 65536;
const sourceFile = '.ucli/commands.json';

function text(value, field, max) {
  // The exact shell command must fit a single, visible confirmation line.
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))
    throw new Error(field + ' must be a visible single line of up to ' + max + ' characters.');
  return value;
}

function relative(value) {
  const cwd = text(value, 'Working folder', 512).replaceAll('\\', '/');
  if (cwd !== '.' && cwd.split('/').some(part => !part || /[:]|[. ]$/.test(part) || part !== part.trim()))
    throw new Error('Enter a project-relative folder such as src, or . for the root.');
  return cwd;
}

function definition(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row) ||
      Object.keys(row).some(k => !['name','command','cwd','kind'].includes(k)))
    throw new Error('Use name, command, cwd and kind fields only.');
  const {name, command, cwd = '.', kind = 'other'} = row;
  if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind))
    throw new Error('Choose test, build, dev, agent or other as the command kind.');
  return {name:text(name, 'Name', 80).trim(), command:text(command, 'Command', 1024), cwd:relative(cwd), kind};
}

function entries(rows, projectId, source) {
  if (!Array.isArray(rows) || rows.length > 64) throw new Error('Expected a commands array with at most 64 entries.');
  const names = new Set();
  return rows.map(row => {
    const item = definition(row);
    const key = item.name.toLowerCase();
    if (names.has(key)) throw new Error('Give each command a distinct name.');
    names.add(key);
    // Scope the selection to one project and one exact revision of the command.
    const id = createHash('sha256').update(JSON.stringify([projectId, source, item])).digest('hex');
    return {id, source, ...item};
  });
}

async function resolveInside(root, rel) {
  const realRoot = await fs.realpath(root);
  const target = await fs.realpath(path.join(realRoot, rel));
  const diff = path.relative(realRoot, target);
  if (path.isAbsolute(diff) || diff === '..' || diff.startsWith('..' + path.sep))
    throw new Error('The selected path leads outside this project.');
  return target;
}

async function directory(p, item) {
  const cwd = await resolveInside(p.path, item.cwd).catch(() => null);
  if (!cwd || !(await fs.stat(cwd)).isDirectory())
    throw new Error('Choose an existing folder inside this project.');
  return text(cwd, 'Working folder', 4096);
}

async function repository(p) {
  const config = await resolveInside(p.path, sourceFile);
  const stat = await fs.stat(config);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('Expected a file up to 64 KiB.');
  const file = await fs.open(config, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    const {bytesRead} = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size) throw new Error('The file changed while loading. Try again.');
    const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(buffer.subarray(0,bytesRead)));
    return entries(data?.commands, p.id, 'project');
  } finally { await file.close(); }
}

function createLaunchers(context, {project, run}, vscode = require('vscode')) {
  const {workspaceState} = context, ui = vscode.window;
  const key = p => 'ucli.launchers.v1.' + p.id;
  const personal = p => entries(workspaceState.get(key(p), []), p.id, 'personal');
  let busy = false;

  function active(expected) {
    const p = project();
    if (!p?.id || !path.isAbsolute(p.path)) throw new Error('Open a local project first.');
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before using project commands.');
    if (expected && (p.id !== expected.id || p.path !== expected.path))
      throw new Error('Project changed. Reopen Project Commands to continue.');
    return p;
  }

  async function list(p = active()) {
    active(p);
    const items = personal(p);
    let warning = '';
    try { items.push(...await repository(p)); }
    catch (err) {
      if (err.code !== 'ENOENT') {
        // JSON parser diagnostics can contain arbitrary text from the project file.
        const reason = err instanceof SyntaxError || err.code ? 'Check its format and permissions.' : err.message;
        warning = 'Ignored ' + sourceFile + '. ' + reason;
      }
    }
    active(p);
    return {items, warning};
  }

  function lookup(rows, id) {
    const row = rows.find(r => r.id === id);
    if (!row) throw new Error('Command unavailable or changed. Choose it again from Project Commands.');
    return row;
  }

  async function launch(p, id) {
    const item = lookup((await list(p)).items, id);
    const cwd = await directory(p, item);
    active(p);
    const origin = item.source === 'project' ? 'Project file · ' + sourceFile : 'Personal command';
    const answer = await ui.showWarningMessage('Run “' + item.name + '” in a new shell?', {
      modal:true, detail:[origin, 'Working folder', cwd, 'Shell command', item.command].join('\n\n')
    }, 'Run');
    if (answer !== 'Run') return;
    const confirmed = lookup((await list(p)).items, id);
    if (await directory(p, confirmed) !== cwd) throw new Error('The working folder changed. Review this command again.');
    active(p);
    return run({name:item.name, command:item.command, cwd, projectId:p.id});
  }

  async function save(p, items) {
    active(p);
    const rows = items.map(({name,command,cwd,kind}) => ({name,command,cwd,kind}));
    entries(rows, p.id, 'personal');
    await workspaceState.update(key(p), rows);
  }

  async function form(p, id) {
    const old = id === undefined ? undefined : lookup(personal(p), id);
    const title = (old ? 'Edit' : 'Add') + ' personal command · ' + p.name;
    const ask = async (field, prompt, value, check) => {
      active(p);
      const result = await ui.showInputBox({title, prompt, value, placeHolder:field, validateInput:async input => {
        try { await check(input); } catch (error) { return error.message; }
      }});
      if (result !== undefined) await check(result);
      return result;
    };
    const name = await ask('Name', 'Name this command', old?.name, value => {
      const lower = text(value, 'Name', 80).trim().toLowerCase();
      if (personal(p).some(i => i.id !== id && i.name.toLowerCase() === lower))
        throw new Error('Choose a different personal command name.');
    });
    if (name === undefined) return;
    const command = await ask('Shell command', 'Saved locally in plain text. Leave secrets out.', old?.command,
      value => text(value, 'Command', 1024));
    if (command === undefined) return;
    const cwd = await ask('Working folder', 'Folder relative to ' + p.path, old?.cwd ?? '.',
      value => directory(p,{cwd:relative(value)}));
    if (cwd === undefined) return;
    active(p);
    const options = Object.entries(kinds).map(([kind,label]) => ({label,kind}));
    if (old) options.sort((a,b) => Number(b.kind === old.kind) - Number(a.kind === old.kind));
    const choice = await ui.showQuickPick(options, {title, placeHolder:'Choose a category to save without running'});
    if (!choice) return;
    const next = definition({name,command,cwd,kind:choice.kind});
    const items = personal(p);
    if (old) items[items.indexOf(lookup(items,id))] = next;
    else items.push(next);
    await save(p,items);
    void ui.showInformationMessage('Saved “' + next.name + '” in ' + p.name + '.');
  }

  async function remove(p, id) {
    const item = lookup(personal(p), id);
    const choice = await ui.showWarningMessage('Delete “' + item.name + '” from your personal commands?',
      {modal:true, detail:p.path + '\n\n' + item.command}, 'Delete');
    if (choice !== 'Delete') return;
    const items = personal(p);
    lookup(items,id);
    await save(p,items.filter(r => r.id !== id));
  }

  async function pick(p) {
    const {items,warning} = await list(p);
    if (warning) void ui.showWarningMessage(warning);
    const rows = items.map(item => ({id:item.id, source:item.source, label:item.name,
      description:kinds[item.kind] + ' · ' + (item.source === 'personal' ? 'Personal' : sourceFile),
      detail:item.cwd + '  ·  ' + item.command}));
    const own = rows.filter(r => r.source === 'personal');
    rows.push({label:'$(add) Add personal command…', action:'add'});
    if (own.length) rows.push({label:'$(edit) Edit personal command…',action:'edit'},
      {label:'$(trash) Delete personal command…',action:'delete'});
    const options = {title:'Project Commands · ' + p.name, matchOnDescription:true, matchOnDetail:true};
    const chosen = await ui.showQuickPick(rows,{...options,placeHolder:'Choose a command to review before running'});
    if (!chosen) return;
    active(p);
    if (chosen.id) return launch(p,chosen.id);
    if (chosen.action === 'add') return form(p);
    const deleting = chosen.action === 'delete';
    const item = await ui.showQuickPick(own,{...options,placeHolder:'Choose a command to ' + (deleting?'delete':'edit')});
    if (!item) return;
    active(p);
    return deleting ? remove(p,item.id) : form(p,item.id);
  }

  // Repeated palette activation must not open a second preview or launch twice.
  const once = task => async (...args) => {
    if (busy) return;
    busy = true;
    try { return await task(active(), ...args); }
    finally { busy = false; }
  };
  return {list:() => list(), pick:once(pick), add:once(p => form(p)), edit:once(form), remove:once(remove), launch:once(launch)};
}

module.exports = {createLaunchers};
