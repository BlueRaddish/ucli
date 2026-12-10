'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createProfile,preferences,syncAvailable,SYNC,LOCAL}=require('../extension/devices-profile');

function storage(){
  const map=new Map(),registrations=[];
  return {map,registrations,get:(k,d)=>structuredClone(map.get(k)??d),
    async update(k,v){if(v===undefined)map.delete(k);else map.set(k,structuredClone(v));},
    setKeysForSync(keys){registrations.push(keys);}};
}
async function fixture(t){
  const base=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(base,'ucli-device-profile-'));
  t.after(async()=>{
    assert.equal(path.dirname(root),base);
    assert.match(path.basename(root),/^ucli-device-profile-[a-zA-Z0-9]+$/);
    await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const p={id:'project-synthetic',name:'Demo',path:root};
  const file=path.join(root,'prefs.json'),manifest=path.join(root,'product.json');
  const local=storage(),global=storage();
  const state={p,root,file,manifest,local,global,approved:true,inspections:0,confirmations:[],rows:[],
    accounts:[{id:'synthetic-account-ID',label:'Example user'}]};
  const authentication={
    onDidChangeSessions(fn){state.changed=fn;return {dispose(){}};},
    async getAccounts(provider){assert.equal(provider,'github');state.inspections++;return state.accounts;},
    async getSession(){assert.fail('No credential/session request is allowed.');}
  };
  const ui={
    async showQuickPick(rows,options){
      state.rows=rows;
      const id=state.clicks.shift();
      if(!id)return;
      const row=rows.find(x=>x.id===id||x.route===id||x.label===id||x===id);
      assert.ok(row,'missing '+id+' in '+options.title);
      return options.canPickMany?[row]:row;
    },
    async showInformationMessage(){},async showSaveDialog(){return {scheme:'file',fsPath:file};},
    async showOpenDialog(){return [{scheme:'file',fsPath:file}];}
  };
  const context={workspaceState:local,globalState:global,subscriptions:[]};
  const env={appRoot:root};
  async function confirm(q,title,lines,action){
    assert.equal(q,p);
    state.confirmations.push({title,lines,action});
    await state.during?.(action);
    return state.approved;
  }
  const ensure=q=>{assert.equal(q,p);if(state.switched)throw new Error('Wrong project');};
  const profile=createProfile(context,{vscode:{env,authentication,window:ui},confirm,ensure});
  const devices=[{name:'Private tab',id:'device-123'}];
  state.profile=profile;
  state.menu=async(...clicks)=>{
    state.clicks=clicks;
    await profile.menu(p,devices,async()=>({devices:state.removed?[]:devices}));
  };
  state.enable=()=>fs.writeFile(manifest,JSON.stringify({'configurationSync.store':{url:'https://fixture.invalid/'}}));
  state.hasSync=()=>syncAvailable(context,env);
  return state;
}
test('identity is opt-in, never asks for a session and tagging does not pair or authorize a tab',async t=>{
  const s=await fixture(t);
  await s.menu();
  assert.equal(s.inspections,0);
  assert.ok(!s.rows.some(r=>r.id==='tags'));
  s.approved=false;await s.menu('link');
  assert.equal(s.inspections,0);
  s.approved=true;await s.menu('link','Example user');
  assert.equal(s.inspections,2);
  assert.ok(!JSON.stringify([...s.local.map]).includes('synthetic-account-ID'));
  assert.equal(s.global.map.size,0);
  assert.equal(s.profile.ownerLabel(s.p,'device-123'),'');
  await s.menu('tags','device-123');
  assert.match(s.profile.ownerLabel(s.p,'device-123'),/Example user/);
  assert.equal(s.profile.ownerLabel({...s.p,id:'other'},'device-123'),'');
  s.changed({provider:{id:'github'}});
  assert.match(s.profile.ownerLabel(s.p,'device-123'),/unchecked/);
  s.removed=true;await assert.rejects(s.menu('tags','device-123'),/tabs changed/);
  await s.menu('unlink');
  assert.equal(s.local.map.size,0);
  assert.equal(s.inspections,2);
});
test('provider changes, canceled saves, missing accounts and project switches do not create links',async t=>{
  const s=await fixture(t);
  s.during=action=>{if(action==='Save local label')s.accounts=[];};
  await assert.rejects(s.menu('link','Example user'),/account or label changed/);
  await assert.rejects(s.menu('link'),/No existing/);
  s.accounts=[{id:'fake',label:'Test'}];
  s.during=action=>{if(action==='Save local label')s.approved=false;};
  await s.menu('link','Test');
  s.approved=true;s.during=()=>{s.switched=true;};
  await assert.rejects(s.menu('link'),/Wrong project/);
  assert.equal(s.local.map.size,0);
});
test('unsupported host preserves offline preference files with strict import schema and no overwrite',async t=>{
  const s=await fixture(t);
  await fs.writeFile(s.manifest,JSON.stringify({extensionSyncedKeys:{}}));
  assert.equal(await s.hasSync(),false);
  await s.menu();
  assert.equal(s.rows.some(r=>r.id==='share'),false);
  await s.menu('edit','inbox','Unread first');
  const expected={version:1,route:'inbox',unreadFirst:true};
  assert.deepEqual(s.profile.current(),expected);
  await s.menu('export');
  assert.deepEqual(JSON.parse(await fs.readFile(s.file,'utf8')),expected);
  await assert.rejects(s.menu('export'),{code:'EEXIST'});
  await s.global.update(LOCAL,undefined);
  s.approved=false;await s.menu('import');
  assert.equal(s.profile.current().route,'paired');
  s.approved=true;await s.menu('import');
  assert.deepEqual(s.profile.current(),expected);
  for(const field of ['account','device','token','draft','message','path']){
    await fs.writeFile(s.file,JSON.stringify({...expected,[field]:'unexpected'}));
    await assert.rejects(s.menu('import'),/Unsupported/);
  }
  assert.throws(()=>preferences({...expected,route:'unsupported'}));
  assert.equal(s.inspections,0);assert.deepEqual(s.global.registrations,[]);
});
test('sync uses one allowlisted snapshot after approval and never applies synced values automatically',async t=>{
  const s=await fixture(t);
  await s.enable();
  assert.ok(await s.hasSync());
  await s.menu('link','Example user');await s.menu('tags','device-123');
  await s.menu('edit','automatic','Unread first');
  s.approved=false;await s.menu('share');
  assert.equal(s.global.get(SYNC),undefined);
  s.approved=true;await s.menu('share');
  assert.deepEqual(s.global.registrations,[[SYNC]]);
  assert.deepEqual(s.global.get(SYNC),{version:1,route:'automatic',unreadFirst:true});
  assert.doesNotMatch(JSON.stringify([...s.global.map]),/Example user|device-123|Demo|synthetic-account/);
  await s.global.update(SYNC,{version:1,route:'inbox',unreadFirst:false});
  assert.equal(s.profile.current().route,'automatic');
  s.approved=false;await s.menu('restore');assert.equal(s.profile.current().route,'automatic');
  s.approved=true;await s.menu('restore');assert.equal(s.profile.current().route,'inbox');
  await s.menu('disable');
  assert.deepEqual(s.global.registrations,[[SYNC],[]]);
  assert.equal(s.global.get(SYNC),undefined);
  assert.equal(s.inspections,2);
});
test('Devices exposes local preferences while offline without contacting an authentication provider or starting a worker',async t=>{
  const s=await fixture(t);
  const p={id:'project-'+'a'.repeat(24),name:'Synthetic',path:s.root};
  const recorded=[];
  const vscode={workspace:{isTrusted:true},env:{appRoot:s.root},authentication:{
    getAccounts(){assert.fail('Unexpected account query');},
    getSession(){assert.fail('Unexpected sign-in');}
  },window:{
    async showQuickPick(items,options){
      recorded.push(options.title);
      if(recorded.length===1)return items.find(row=>row.id==='settings');
      assert.ok(items.some(row=>row.id==='link'));
      assert.ok(items.some(row=>row.id==='edit'));
    },
    showOpenDialog(){assert.fail('Unexpected worker launch');}
  }};
  const Module=require('node:module'),original=Module._load;
  let createDevices;
  try{
    Module._load=function(id,...rest){if(id==='vscode')return vscode;return original.call(this,id,...rest);};
    ({createDevices}=require('../extension/devices'));
  }finally{Module._load=original;}
  const context={storageUri:{scheme:'file',fsPath:s.root},subscriptions:[],workspaceState:s.local,globalState:s.global};
  const devices=createDevices(context,{project:()=>p});
  await devices.home();
  assert.deepEqual(recorded,['Devices · Synthetic','Identity and settings · Synthetic']);
  assert.deepEqual(await fs.readdir(s.root),[]);
});
