'use strict';
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {test} = require('node:test');
const {createRecipes, safeURL} = require('../extension/recipes');

function context() {
  const disk = new Map();
  const workspaceState = {
    get:(key, fallback) => structuredClone(disk.get(key) ?? fallback),
    update:async (key, value) => { disk.set(key, JSON.parse(JSON.stringify(value))); }
  };
  return {workspaceState, disk};
}
const layout = (...panes) => ({orientation:0, activeGroup:0, groups:[{size:1, active:0, panes}]});
const agent = layout({kind:'agent'});

test('single panes, named splits and last recovery are isolated by project across restart', async () => {
  const ctx = context();
  const store = createRecipes(ctx);
  const cli = {kind:'cli', cwd:'apps/ui', slot:randomUUID()};
  const preview = {kind:'web', url:'http://localhost:8000/path', slot:randomUUID()};
  const input = {orientation:1, activeGroup:1, groups:[
    {size:0.4, active:0, panes:[cli]},
    {size:0.6, active:1, panes:[preview,{kind:'file', path:'src/index.js', line:4}]}
  ]};
  const first = await store.save('A','  Review  ',input);
  const other = await store.save('B','Review',agent);
  const one = await store.save('A','Preview',layout(preview));
  const last = await store.checkpoint('A',agent);
  assert.equal(last.id,'last');
  assert.equal(first.name,'Review');
  assert.notEqual(first.id,other.id);
  assert.deepEqual(createRecipes(ctx).get('A', first.id).layout,input);
  assert.deepEqual(store.list('A'),[one,first]);
  assert.deepEqual(store.list('B'),[other]);
  assert.equal(store.latest('B'),undefined);
  assert.equal(store.get('B',first.id),undefined);
  await assert.rejects(store.remove('B',first.id), /no longer available/);
  await assert.rejects(store.save('A','review',agent),{code:'EXISTS'});
  await assert.rejects(store.save('A','review',agent,{replace:'true'}),{code:'EXISTS'});
  const replaced = await store.save('A','Review',layout(preview,cli),{replace:true});
  assert.equal(replaced.id,first.id);
  assert.deepEqual(replaced.layout.groups[0].panes,[preview,cli]);
  const reopened = createRecipes(ctx);
  assert.deepEqual(reopened.list('A'),[replaced,one]);
  assert.deepEqual(reopened.get('A','last'),last);
  assert.deepEqual(reopened.latest('A'),last);
  assert.deepEqual(await reopened.remove('A',one.id),one);
  assert.deepEqual(await reopened.remove('A','last'),last);
  assert.equal(createRecipes(ctx).latest('A'),undefined);
  assert.deepEqual(createRecipes(ctx).list('A'),[replaced]);
  assert.deepEqual(createRecipes(ctx).list('B'),[other]);
});

test('browser recovery keeps local routes and strips remote paths and URL secrets', () => {
  assert.equal(safeURL('http://user:secret@LOCALHOST:3001/projects/dashboard?token=secret#private'),
    'http://localhost:3001/projects/dashboard');
  assert.equal(safeURL('http://[::1]:4100/view#fragment'),'http://[::1]:4100/view');
  assert.equal(safeURL('http://127.0.0.2:3100/source?token=secret'),'http://127.0.0.2:3100/source');
  assert.equal(safeURL('https://user:secret@example.org:9000/secret?token=secret#private'),
    'https://example.org:9000/');
  for (const host of ['localhost.example.org','127.0.0.1.example.org','127.example.org'])
    assert.equal(safeURL('https://'+host+'/private'), 'https://'+host+'/');
  for (const unsafe of ['javascript:alert(1)','file:///file','data:text/plain,unsafe','invalid',
    'http://localhost/'+'x'.repeat(2100),'http://localhost/\nsecret',undefined,{},null])
    assert.equal(safeURL(unsafe),'about:blank');
});

test('only restoration fields survive storage, including on load after malformed persisted data', async () => {
  const ctx = context();
  const recipes = createRecipes(ctx);
  const input = layout(
    {kind:'file',path:'src\\app.js',cwd:'secret',command:'secret'},
    {kind:'web',url:'https://a:secret@example.org/secret',cookies:['secret']},
    {kind:'agent',draft:'secret',args:['secret']},
    {kind:'inspector',log:'secret'},
    {kind:'cli',command:'secret',env:{TOKEN:'secret'},output:'secret'}
  );
  input.provider = 'secret';
  input.groups[0].terminalId = 'secret';
  const saved = await recipes.save('A','Safe',input);
  assert.deepEqual(saved.layout, layout(
    {kind:'file',path:'src/app.js'},{kind:'web',url:'https://example.org/'},
    {kind:'agent'},{kind:'inspector'},{kind:'cli',cwd:'.'}));
  const records = [...ctx.disk.values()][0];
  assert(!JSON.stringify(records).includes('secret'));
  records[0].layout.groups[0].panes[1].url = 'https://example.org/secret';
  records[0].hidden = 'secret';
  records.unshift(null,{...saved,id:randomUUID(),projectId:'B'},
    {...saved,id:randomUUID(),layout:layout({kind:'file',path:'../secret'})});
  assert.deepEqual(createRecipes(ctx).list('A'),[saved]);
});

test('queued mutations take snapshots, publish only after acknowledgment and recover after write failure', async () => {
  const ctx = context();
  const store = createRecipes(ctx);
  const original = await store.save('A','Old',agent);
  const update = ctx.workspaceState.update;
  let resume;
  const blocked = new Promise(resolve => { resume = resolve; });
  ctx.workspaceState.update = async (key, rows) => {
    ctx.workspaceState.update = update;
    await blocked;
    throw new Error('disk full');
  };
  const failed = store.remove('A',original.id);
  const mutable = layout({kind:'file',path:'saved.txt'});
  const write = store.save('A','New',mutable);
  mutable.groups[0].panes[0].path = 'other.txt';
  const concurrent = store.save('A','new',agent);
  const checkpoint = store.checkpoint('A',agent);
  await Promise.resolve();
  assert.deepEqual(store.list('A'),[original]);
  assert.equal(store.latest('A'),undefined);
  resume();
  await assert.rejects(failed,/disk full/);
  const saved = await write;
  await assert.rejects(concurrent,{code:'EXISTS'});
  await checkpoint;
  assert.equal(saved.layout.groups[0].panes[0].path,'saved.txt');
  saved.layout.groups[0].panes[0].path = 'mutated.txt';
  store.list('A').pop().name = 'Changed';
  store.latest('A').layout.groups[0].panes.length = 0;
  store.get('A',saved.id).name = 'Changed';
  assert.equal(store.get('A',saved.id).layout.groups[0].panes[0].path,'saved.txt');
  assert.equal(store.get('A',saved.id).name,'New');
  assert.deepEqual(store.list('A').at(-1),original);
  assert.deepEqual(store.latest('A').layout,agent);
  assert.deepEqual(createRecipes(ctx).list('A'),store.list('A'));
});

test('invalid layouts and paths never overwrite the last usable checkpoint', async () => {
  const ctx = context();
  const store = createRecipes(ctx);
  const good = await store.checkpoint('A',agent);
  const slot = randomUUID();
  for (const invalid of [
    undefined, {}, layout(), layout({kind:'command'}), layout({kind:'cli',slot:'a'}),
    layout({kind:'cli',slot},{kind:'web',slot}),layout({kind:'file',path:'a',line:0}),
    {...agent,orientation:2},{...agent,activeGroup:1},
    {...agent,groups:[{...agent.groups[0],active:-1}]},
    {...agent,groups:[{...agent.groups[0],size:NaN}]},
    {...agent,groups:Array(10).fill(agent.groups[0])},layout(...Array(65).fill({kind:'agent'}))
  ]) await assert.rejects(store.checkpoint('A',invalid));
  for (const bad of ['', '..','x/../../file','..\\file','/outside','C:\\other','\\\\server\\share',
    'file:stream','NUL.txt','.. /secret','x/.','x//y','x\0hidden','a'.repeat(1025)]) {
    await assert.rejects(store.checkpoint('A',layout({kind:'file',path:bad})),/inside this project/);
    await assert.rejects(store.checkpoint('A',layout({kind:'cli',cwd:bad})),/inside this project/);
  }
  for (const name of ['','  ','x\nother','y'.repeat(81)]) await assert.rejects(store.save('A',name,agent));
  await assert.rejects(store.save(undefined,'Invalid',agent));
  assert.deepEqual(store.list(undefined),[]);
  assert.deepEqual(createRecipes(ctx).latest('A'),good);
  assert.deepEqual(store.list('A'),[]);
});

test('limits do not evict saved recipes or block checkpointing, replacement or removal', async () => {
  const store = createRecipes(context());
  const split = {...agent,groups:[...agent.groups,{size:1,active:0,panes:[]}]};
  const entries = await Promise.all(Array.from({length:32},(_,i) => store.save('A','Name '+i,agent)));
  await assert.rejects(store.save('A','Extra',agent),/32/);
  await store.checkpoint('A',split);
  await store.save('A','Name 1',split,{replace:true});
  assert.equal(store.list('A')[0].id,entries[1].id);
  assert.equal(store.list('A').length,32);
  await store.remove('A',entries[1].id);
  await store.save('A','Extra',agent);
  assert.equal(store.list('A').length,32);
});
