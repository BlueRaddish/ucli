'use strict';

// Use the same stable IDs as the project switcher and local control bridge.
// Quick Pick keeps keyboard selection native and never opens on preview.
const kinds = {cli: 'CLI', agent: 'Agent', web: 'Web', browser:'Isolated browser'};
const clean = text => String(text || '').replace(/[\s\x00-\x1f\x7f]+/g, ' ').trim();
const literal = text => clean(text).replaceAll('$(', '\\$(');

function adjacent(items, id, direction) {
  const i = items.findIndex(item => item.id === id);
  if (i < 0) return direction > 0 ? items[0] : items.at(-1);
  return items[(i + direction + items.length) % items.length];
}

function promptIndex(projects, history) {
  const rows = [];
  for (const project of projects) {
    const folder = clean(project.path);
    for (const conversation of history(project.id)) {
      for (const message of conversation.messages) {
        if (message.role && message.role !== 'user') continue;
        const text = clean(message.text);
        if (!text) continue;
        const stamp = message.savedAt || conversation.updated || '';
        const date = stamp.slice(0, 10);
        // Only saved text and explicit folder/date metadata enter the transient index.
        rows.push({projectId: project.id, conversationId: conversation.id, stamp, date, folder,
          name: project.name, text, body: text.toLowerCase(),
          scope: (project.name + ' ' + folder + ' ' + date).toLowerCase()});
      }
    }
  }
  return rows.sort((a, b) => b.stamp.localeCompare(a.stamp));
}

function searchItems(rows, value) {
  const terms = clean(value).toLowerCase().split(' ');
  const items = [];
  for (const row of rows) {
    if (!terms.every(t => row.body.includes(t) || row.scope.includes(t))) continue;
    const match = terms.find(t => row.body.includes(t));
    const start = match ? Math.max(0, row.body.indexOf(match) - 40) : 0;
    const end = start + 160;
    items.push({
      projectId: row.projectId, conversationId: row.conversationId,
      label: (start ? '…' : '') + literal(row.text.slice(start, end)) + (row.text.length > end ? '…' : ''),
      description: [literal(row.name), row.date].filter(Boolean).join(' · '),
      detail: literal(row.folder), alwaysShow: true
    });
    if (items.length === 100) break;
  }
  return items;
}

function createNavigation(context, {projects, inventory, focus, history, openConversation}, ui = require('vscode').window) {
  // Queue arrows so two quick presses advance two targets even during tab moves.
  let queue = Promise.resolve(), closeSearch;
  const last = new Map();
  context.subscriptions.push({dispose() { closeSearch?.(); }});
  // Dismissing an empty-state notification must never gate the next shortcut.
  function inform(message) { void ui.showInformationMessage(message); }
  function enqueue(work) {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  }
  function cycleProject(direction) {
    return enqueue(() => {
      const next = adjacent(projects.list(), projects.current()?.id, direction);
      if (!next) return inform('Add a project folder to switch projects.');
      return projects.select(next.id);
    });
  }

  function currentPanes() {
    const {current, panes, activePane} = inventory();
    const live = panes.filter(p => current && p.projectId === current &&
      Object.hasOwn(kinds, p.kind) && p.status !== 'Terminal closed');
    return {current, live, active: activePane === undefined ? last.get(current) : activePane};
  }
  async function show(projectId, id) {
    const {current, live} = currentPanes();
    if (current !== projectId || !live.some(p => p.id === id))
      throw new Error('That pane is no longer in the current project. Choose an open pane.');
    await focus(id);
    last.set(projectId, id);
  }
  function cyclePane(direction) {
    return enqueue(() => {
      const {current, live, active} = currentPanes();
      const next = adjacent(live, active, direction);
      if (!next) return inform('Open CLI, Agent or Web in this project first.');
      return show(current, next.id);
    });
  }
  async function pickPane() {
    const {current, live, active} = currentPanes();
    if (!live.length) return inform('Open CLI, Agent or Web in this project first.');
    const chosen = await ui.showQuickPick(live.map(pane => ({
      id: pane.id, label: literal(pane.name || kinds[pane.kind]),
      description: [pane.id === active && 'Current', pane.name && pane.name !== kinds[pane.kind] && kinds[pane.kind],
        pane.status, pane.id.slice(0, 8)].filter(Boolean).join(' · '),
      detail: pane.id
    })), {title: 'Switch Pane', placeHolder: 'Choose an open pane in this project',
      matchOnDescription: true, matchOnDetail: true});
    if (chosen) return enqueue(() => show(current, chosen.id));
  }

  async function search() {
    closeSearch?.();
    const rows = promptIndex(projects.list(), history);
    if (!rows.length) return inform('No saved prompts in open projects. Use Save prompt in Agent first.');
    const picker = ui.createQuickPick();
    picker.title = 'Search Saved Prompts';
    picker.placeholder = 'Text, project or YYYY-MM-DD · up to 100 recent matches · saved prompts only';
    picker.items = searchItems(rows, '');
    const selection = await new Promise(resolve => {
      function finish(item) {
        if (closeSearch !== cancel) return;
        closeSearch = undefined;
        picker.dispose();
        resolve(item);
      }
      const cancel = () => finish();
      closeSearch = cancel;
      picker.onDidHide(cancel);
      picker.onDidChangeValue(value => { picker.items = searchItems(rows, value); });
      picker.onDidAccept(() => {
        const item = picker.selectedItems[0] || picker.activeItems[0];
        if (item && picker.items.includes(item)) finish(item);
      });
      picker.show();
    });
    if (!selection) return;
    const {projectId, conversationId} = selection;
    return enqueue(() => {
      if (!projects.list().some(p => p.id === projectId) ||
          !history(projectId).some(c => c.id === conversationId))
        throw new Error('The saved conversation is unavailable. Search the open projects again.');
      return openConversation(projectId, conversationId);
    });
  }

  return {
    nextProject: () => cycleProject(1), previousProject: () => cycleProject(-1),
    nextPane: () => cyclePane(1), previousPane: () => cyclePane(-1), pickPane, search
  };
}

module.exports = {createNavigation};
