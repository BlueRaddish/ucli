'use strict';
// Exercise the actual navigation module with disposable state and a doubled
// Quick Pick boundary. The editor harness covers the real workbench commands.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createNavigation} = require('../extension/navigation');

function harness(t) {
  const roots = [{id:'a', name:'same', path:'C:/one/same'}, {id:'b', name:'same', path:'C:/two/same'}];
  const panes = [
    {id:'shell-A', name:'Build', kind:'cli', status:'Terminal open', projectId:'a'},
    {id:'shell-B', name:'Build', kind:'cli', status:'Terminal open', projectId:'b'},
    {id:'old', kind:'cli', status:'Terminal closed', projectId:'a'},
    {id:'chat-A', kind:'agent', projectId:'a'},
    {id:'web-A', kind:'web', projectId:'a'}
  ];
  const messages = {a:[], b:[]};
  const calls = [], notices = [], subscriptions = [];
  const state = {current:'a', activePane:null, roots, panes, calls, notices, messages};
  const ui = {
    showInformationMessage(message) { notices.push(message); return new Promise(() => {}); },
    showQuickPick(items, options) {
      state.items = items;
      state.options = options;
      return state.pick?.(items);
    },
    createQuickPick() {
      const picker = {
        selectedItems: [], activeItems: [],
        onDidHide(cb) { this.cancel = cb; },
        onDidChangeValue(cb) { this.change = cb; },
        onDidAccept(cb) { this.accept = cb; },
        show() { this.shown = true; },
        dispose() { this.disposed = true; this.cancel(); }
      };
      state.picker = picker;
      return picker;
    }
  };
  const projects = {
    current: () => roots.find(p => p.id === state.current), list: () => roots,
    async select(id) {
      await Promise.resolve();
      state.current = id;
      calls.push(['project', id]);
    }
  };
  const nav = createNavigation({subscriptions}, {
    projects, inventory: () => state,
    async focus(id) {
      if (state.fail === id) throw new Error('Terminal disappeared');
      await Promise.resolve();
      if (!state.omitActive) state.activePane = id;
      calls.push(['focus', id]);
    },
    history: id => messages[id],
    openConversation: (project, id) => calls.push(['history',project,id])
  }, ui);
  state.dispose = () => subscriptions.forEach(s => s.dispose());
  t.after(state.dispose);
  return {nav, state};
}

function conversation(text, day, id = 'same-conversation-id') {
  return {id, title:'Title should not be indexed', draft:'never index me',
    messages:[{text, savedAt:'2026-12-' + day + 'T12:00:00Z',role:'user'}]};
}

test('project jumps wrap across same-named roots, serialize rapid input and handle no open folders', async t => {
  const {nav,state} = harness(t);
  await Promise.all([nav.nextProject(), nav.nextProject(), nav.previousProject()]);
  assert.deepEqual(state.calls,[['project','b'],['project','a'],['project','b']]);
  state.roots.length = 0;
  await nav.nextProject();
  assert.match(state.notices[0],/Add a project/);
  assert.equal(state.calls.length,3);
});

test('pane cycling uses live project IDs, wraps and follows actual manual focus', async t => {
  const {nav,state} = harness(t);
  await Promise.all([nav.previousPane(), nav.nextPane(), nav.nextPane()]);
  assert.deepEqual(state.calls,[['focus','web-A'],['focus','shell-A'],['focus','chat-A']]);
  state.activePane = 'shell-A';
  await nav.previousPane();
  assert.deepEqual(state.calls.at(-1),['focus','web-A']);
  await nav.nextProject();
  await nav.nextPane();
  assert.deepEqual(state.calls.at(-1),['focus','shell-B']);
  state.panes.length = 0;
  await nav.nextPane();
  await nav.pickPane();
  assert.equal(state.notices.length,2);
  assert.equal(state.items,undefined);
});

test('missing active IDs resume successful navigation only, including after a failed focus', async t => {
  const {nav,state} = harness(t);
  state.omitActive = true;
  delete state.activePane;
  await nav.nextPane();
  state.fail = 'chat-A';
  await assert.rejects(nav.nextPane(),/disappeared/);
  state.fail = undefined;
  await nav.nextPane();
  await nav.previousPane();
  assert.deepEqual(state.calls,[['focus','shell-A'],['focus','chat-A'],['focus','shell-A']]);
});

test('pane picker never focuses on cancellation and refuses a vanished or re-scoped pane', async t => {
  const {nav,state} = harness(t);
  await nav.pickPane();
  assert.deepEqual(state.items.map(p=>p.id),['shell-A','chat-A','web-A']);
  assert.equal(state.options.title,'Switch Pane');
  assert.equal(state.calls.length,0);
  state.pick = items => { state.panes.pop(); return items.at(-1); };
  await assert.rejects(nav.pickPane(),/no longer/);
  state.pick = items => { state.current = 'b'; return items[0]; };
  await assert.rejects(nav.pickPane(),/no longer/);
  assert.equal(state.calls.length,0);
  state.pick = items => items[0];
  await nav.pickPane();
  assert.deepEqual(state.calls,[['focus','shell-B']]);
});

test('full saved text, folder and day search disambiguates conversations without inspecting drafts', async t => {
  const {nav,state} = harness(t);
  const first = conversation('Prompt in first folder','15');
  first.messages.push({role:'assistant',text:'unsaved provider output',savedAt:'2026-12-18T11:00:00Z'});
  state.messages.a.push(first);
  const second = conversation('$(warning) a very long prompt ' + 'x'.repeat(2300) + ' requested needle','17');
  Object.defineProperty(second, 'draft', {get() {assert.fail('draft read');}});
  state.messages.b.push(second);
  const search = nav.search();
  const picker = state.picker;
  assert(picker.shown);
  assert.equal(picker.title,'Search Saved Prompts');
  assert.equal(picker.items.length,2);
  assert.equal(picker.items[0].projectId, 'b');
  assert(picker.items[0].label.startsWith('\\$(warning)'));
  assert(picker.items[0].label.length<170);
  for (const term of ['never index me','provider output','Title should not']) {
    picker.change(term);
    assert.equal(picker.items.length,0);
    picker.accept();
    assert(!picker.disposed);
  }
  picker.change('tWo  2026-12-17   NEEDLE');
  assert.equal(picker.items.length,1);
  assert.match(picker.items[0].label,/requested needle/);
  assert.equal(picker.items[0].detail,'C:/two/same');
  assert.deepEqual(state.calls,[]);
  picker.activeItems = [picker.items[0]];
  picker.accept();
  await search;
  assert(picker.disposed);
  assert.deepEqual(state.calls,[['history','b','same-conversation-id']]);
});

test('search stays bounded, filters beyond the initial page and guards stale results', async t => {
  const {nav,state} = harness(t);
  await nav.search();
  assert.match(state.notices[0],/No saved prompts/);
  for(let i=0;i<120;i++)state.messages.a.push(conversation('Query '+i,'11','id-'+i));
  const search = nav.search();
  const picker = state.picker;
  assert.equal(picker.items.length,100);
  picker.selectedItems = [picker.items[0]];
  picker.change('Query 119');
  picker.accept();
  assert(!picker.disposed,'superseded selection rejected');
  assert.equal(picker.items.length,1);
  picker.selectedItems = [picker.items[0]];
  state.messages.a.pop();
  picker.accept();
  await assert.rejects(search,/unavailable/);
  assert.deepEqual(state.calls,[]);
});

test('search cancellation, a replacement picker and extension disposal never navigate', async t => {
  const {nav,state} = harness(t);
  state.messages.a.push(conversation('Review','11'));
  const first = nav.search(), initial = state.picker;
  const second = nav.search();
  await first;
  assert(initial.disposed);
  state.picker.cancel();
  await second;
  const third = nav.search();
  state.dispose();
  await third;
  assert(state.picker.disposed);
  assert.deepEqual(state.calls,[]);
});
