'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');

// Only the explicitly copied settings snapshot is eligible for Settings Sync.
// Pairing IDs, labels and account metadata live in workspaceState, never here.
const LOCAL='ucli.devices.preferences.v1';
const SYNC='ucli.devices.syncSnapshot.v1';
const routes=Object.freeze({
  paired:'Paired tab alerts',
  desktop:'Desktop alert and shared inbox',
  inbox:'Shared inbox only',
  automatic:'Recent tab or desktop'
});
const defaultPreferences=Object.freeze({version:1,route:'paired',unreadFirst:false});
function preferences(value){
  if(!value||value.version!==1||typeof value.route!=='string'||!Object.hasOwn(routes,value.route)||
     typeof value.unreadFirst!=='boolean'||Object.keys(value).some(key=>!['version','route','unreadFirst'].includes(key)))
    throw new Error('Unsupported device preferences. Only delivery and inbox order are accepted.');
  return {version:1,route:value.route,unreadFirst:value.unreadFirst};
}
function describe(value){
  const pref=preferences(value);
  return routes[pref.route]+' · '+(pref.unreadFirst?'Unread first':'Newest first');
}
function preferenceFile(uri){
  if(uri?.scheme!=='file'||uri.authority||!path.isAbsolute(uri.fsPath)||/^[/\\]{2}/.test(uri.fsPath)||!uri.fsPath.endsWith('.json'))
    throw new Error('Select a local JSON file.');
  return uri.fsPath;
}
async function syncAvailable(context,env){
  if(typeof context.globalState?.setKeysForSync!=='function'||!env.appRoot)return false;
  try{
    const product=JSON.parse(await fs.readFile(path.join(env.appRoot,'product.json'),'utf8'));
    const store=product['configurationSync.store']||product.configurationSync?.store;
    return typeof store?.url==='string'&&store.url.startsWith('https://');
  }catch{return false;}
}
const literal=text=>String(text).replaceAll('$(','\\$(');
const accountId=(p,id)=>createHash('sha256').update(JSON.stringify(['github',p.id,id])).digest('hex');
const key=p=>'ucli.devices.owner.v1.'+p.id;
function createProfile(context,{vscode,ensure,confirm}){
  const ui=vscode.window,global=context.globalState,local=context.workspaceState;
  const checked=new Set();
  const auth=vscode.authentication;
  // A provider change invalidates our observation. Never query accounts from
  // an event, startup, normal pairing, sync or a background worker.
  if(auth?.onDidChangeSessions)context.subscriptions.push(auth.onDidChangeSessions(e=>{
    if(e.provider?.id==='github')checked.clear();
  }));
  const current=()=>preferences(global.get(LOCAL,defaultPreferences));
  const identity=p=>local.get(key(p));
  const ownerLabel=(p,id)=>{
    const link=identity(p);
    if(!link||!link.devices?.includes(id))return '';
    return 'GitHub label · '+literal(link.label)+(checked.has(link.fingerprint)?'':' · saved, unchecked');
  };
  async function link(p){
    if(typeof auth?.getAccounts!=='function')throw new Error('This editor cannot list GitHub accounts. Pairing still works independently.');
    if(!await confirm(p,'List existing GitHub accounts?',[
      'The editor will provide GitHub account labels and IDs. No sign-in, authorization session or token is requested.',
      'Choose a label for this project. A label cannot pair a device, grant model access or enable cloud execution.'],'List accounts'))return;
    async function accounts(){
      ensure(p);
      let rows;
      try{rows=await auth.getAccounts('github');}
      catch{throw new Error('The GitHub account provider is unavailable. Use local device controls.');}
      ensure(p);
      return rows.filter(a=>typeof a?.id==='string'&&a.id.trim()&&a.id.length<=512&&typeof a.label==='string'&&a.label.trim()&&
        a.label.length<=160&&!/[\p{Cc}\p{Cf}]/u.test(a.label));
    }
    const available=await accounts();
    if(!available.length)throw new Error('No existing GitHub account in this editor. Pairing remains available offline.');
    const selected=await ui.showQuickPick(available.map(row=>({label:literal(row.label),name:row.label,
      description:'Local reference '+accountId(p,row.id).slice(0,8),fingerprint:accountId(p,row.id)})),
      {title:'Choose an existing GitHub identity',placeHolder:'Label only · No credentials or account grants'});
    if(!selected)return;
    const previous=identity(p),same=previous?.fingerprint===selected.fingerprint;
    if(!await confirm(p,'Use this GitHub label for device management?',[
      selected.name,p.path,'Stores the label and a project-specific account fingerprint in local workspace state.',
      previous&&!same?'Changing the label clears existing local tab tags. Pairing grants stay unchanged.':'No device data goes to GitHub.'],'Save local label'))return;
    const matches=(await accounts()).filter(a=>accountId(p,a.id)===selected.fingerprint&&a.label===selected.name);
    if(matches.length!==1||JSON.stringify(previous)!==JSON.stringify(identity(p)))throw new Error('The account or label changed. Review again.');
    ensure(p);
    await local.update(key(p),{label:selected.name,fingerprint:selected.fingerprint,devices:same?previous.devices:[]});
    checked.add(selected.fingerprint);
    void ui.showInformationMessage('Local GitHub label saved. Use Tag paired tabs to organize approved tabs.');
  }
  async function tags(p,owner,devices,status){
    const choices=devices.map(d=>({label:literal(d.name),description:d.id.slice(0,8),id:d.id,picked:owner.devices.includes(d.id)}));
    const selected=await ui.showQuickPick(choices,{title:'Tag paired tabs · '+literal(owner.label),canPickMany:true,
      placeHolder:'Only local labels will change. Unchecked tabs remain paired.'});
    if(!selected)return;
    if(!await confirm(p,'Update local device tags?',[
      owner.label,selected.map(d=>d.label+' · '+d.id.slice(0,8)).join('\n')||'Clear all tags',
      'Tags are visible when reviewing or revoking a tab. They do not change access.'],'Save tags'))return;
    const fresh=await status();
    ensure(p);
    if(JSON.stringify(identity(p))!==JSON.stringify(owner)||selected.some(row=>!fresh.devices.some(d=>d.id===row.id)))
      throw new Error('The label or paired tabs changed. Choose again.');
    await local.update(key(p),{...owner,devices:selected.map(d=>d.id)});
  }
  async function apply(p,value){
    const pref=preferences(value);
    if(!await confirm(p,'Apply these local device preferences?',[
      describe(pref),'Applies to this editor profile. Every delivery still requires its own preview.'],'Apply preferences'))return;
    await global.update(LOCAL,pref);
  }
  async function edit(p){
    const choice=await ui.showQuickPick(Object.entries(routes).map(([route,label])=>({route,label})),
      {title:'Preferred delivery',placeHolder:'Preselect one route when you share an update'});
    if(!choice)return;
    const order=await ui.showQuickPick(['Newest first','Unread first'],{title:'Shared inbox order'});
    if(order)return apply(p,{version:1,route:choice.route,unreadFirst:order==='Unread first'});
  }
  async function transfer(p,write){
    const options={filters:{'UCLI device preferences':['json']}};
    if(write){
      const pref=current();
      if(!await confirm(p,'Export only these preferences?',[describe(pref),'Creates a new local JSON file. No accounts or device records.'],'Choose new file'))return;
      const uri=await ui.showSaveDialog(options);
      if(!uri)return;
      ensure(p);
      await fs.writeFile(preferenceFile(uri),JSON.stringify(pref,null,2),{flag:'wx',mode:0o600});
      return;
    }
    const [uri]=await ui.showOpenDialog({...options,canSelectMany:false})||[];
    if(!uri)return;
    ensure(p);
    const file=preferenceFile(uri),st=await fs.lstat(file);
    if(!st.isFile()||st.size>1024)throw new Error('Select a regular preference file up to 1 KiB.');
    const handle=await fs.open(file,'r');
    let value;
    try{
      const current=await handle.stat();
      if(!current.isFile()||current.dev!==st.dev||current.ino!==st.ino||current.size!==st.size)
        throw new Error('Preference file changed.');
      const bytes=Buffer.alloc(1025);
      const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
      if(bytesRead!==st.size)throw new Error('Preference file changed.');
      value=JSON.parse(bytes.subarray(0,bytesRead).toString('utf8'));
    }catch{throw new Error('Invalid or changed preference file.');}
    finally{await handle.close();}
    return apply(p,value);
  }
  async function sync(p,action){
    if(typeof global.setKeysForSync!=='function')throw new Error('Settings Sync is unavailable.');
    const available=await syncAvailable(context,vscode.env);
    if(action==='disable'){
      if(!await confirm(p,'Stop sharing device preferences?',[
        'Removes this extension’s device snapshot from future sync registration. Existing copies can remain on other devices or the sync service.'],'Stop sharing'))return;
      await global.setKeysForSync([]);
      await global.update(SYNC,undefined);
      return;
    }
    if(!available)throw new Error('No supported Settings Sync store in this editor. Use a preference file.');
    if(action==='restore'){
      const value=global.get(SYNC);
      if(!value)throw new Error('No preference snapshot is available from the editor.');
      return apply(p,value);
    }
    const pref=current();
    if(!await confirm(p,'Share this snapshot through editor Settings Sync?',[
      describe(pref),'Only these two preferences are eligible. No messages, grants, labels or account IDs.',
      'The editor controls its own sync service, sign-in and account. Confirm that destination separately. UCLI cannot verify remote delivery.',
      'This replaces the last preference snapshot. Future local edits stay local until shared again.'],'Share snapshot'))return;
    await global.update(SYNC,pref);
    ensure(p);
    await global.setKeysForSync([SYNC]);
    void ui.showInformationMessage('Preference snapshot registered. Remote sync is unverified.');
  }
  async function menu(p,devices=[],status){
    ensure(p);
    const owner=identity(p),available=await syncAvailable(context,vscode.env);
    const options=[
      {label:owner?'Review or change GitHub label…':'Use an existing GitHub label…',id:'link',
        description:owner?literal(owner.label)+(checked.has(owner.fingerprint)?' · checked in this window':' · saved, unchecked'):'Optional · local only'},
      ...(owner&&devices.length&&status?[{label:'Tag paired tabs…',id:'tags',description:'Organize current grants without changing access'}]:[]),
      ...(owner?[{label:'Remove local GitHub label…',id:'unlink',description:'Pairing grants stay unchanged'}]:[]),
      {label:'Delivery preferences…',id:'edit',description:describe(current())},
      {label:'Export preferences…',id:'export',description:available?'Local file':'Local file · No supported sync store detected'},
      {label:'Import preferences…',id:'import',description:'Review before applying'},
      ...(available?[{label:'Share preference snapshot with Settings Sync…',id:'share'},
        {label:'Review synced snapshot…',id:'restore'}]:[]),
      ...(global.get(SYNC)!==undefined?[{label:'Stop sharing preferences…',id:'disable'}]:[])
    ];
    const choice=await ui.showQuickPick(options,{title:'Identity and settings · '+p.name,
      placeHolder:'Local pairing, GitHub labels and editor sync are independent'});
    if(!choice)return;
    ensure(p);
    if(choice.id==='link')return link(p);
    if(choice.id==='tags')return tags(p,owner,devices,status);
    if(choice.id==='unlink'){
      if(await confirm(p,'Remove this local GitHub label?',[owner.label,
        'Clears local tags. GitHub sign-in, paired tabs and settings stay unchanged.'],'Remove label')){
        if(identity(p)?.fingerprint!==owner.fingerprint)throw new Error('Label changed. Review again.');
        checked.delete(owner.fingerprint);
        await local.update(key(p),undefined);
      }
      return;
    }
    if(choice.id==='edit')return edit(p);
    if(['export','import'].includes(choice.id))return transfer(p,choice.id==='export');
    return sync(p,choice.id);
  }
  return {menu,current,ownerLabel};
}
module.exports={createProfile,preferences,syncAvailable,routes,SYNC,LOCAL};
