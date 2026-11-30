'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const vscode=require('vscode');
const {localTime,effectiveDue,watchItems}=require('./assistant-store');
const {MAX_DURATION,validProject,read,write,owner,files,stopRequested}=require('./assistant-worker');
const ui=vscode.window;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const watches=new WeakMap();
function syncWatch(context){watches.get(context)?.();}
const label=s=>s.replaceAll('$(','\\$(').replace(/[\x00-\x1f]/g,' ');

function createWatch(context,{project,projects,refresh=()=>{}}){
  const root=context.storageUri?.scheme==='file'&&!context.storageUri.authority?
    path.join(context.storageUri.fsPath,'reminder-watch-v1'):undefined;
  let stopped=false,active,work=Promise.resolve(),busy=false;
  const tasks=id=>watchItems(context.workspaceState,id);
  const locate=id=>projects.list().find(p=>p.id===id);
  function plan(state) {
    return {lease:state.lease,projectId:state.projectId,
      tasks:tasks(state.projectId).map(t=>({id:t.id,due:effectiveDue(t)}))};
  }
  async function inspect(){
    if(!root)return;
    const state=await owner(root);
    if(!state)return;
    const loc=files(root,state.lease);
    const report=await read(loc.status);
    if(report&&(report.lease!==state.lease||report.projectId!==state.projectId||!Array.isArray(report.receipts)))
      throw new Error('Reminder watch identity mismatch. No actions taken.');
    const requested=await stopRequested(loc.stop);
    const age=Date.now()-(report?.at||state.started);
    const stateLabel=report?.phase==='stopped'?'Stopped':
      state.until<=Date.now()||report?.phase==='expired'?'Expired':
      age>20000||age<0?'Heartbeat unavailable':
      requested?'Stop requested':report?.phase==='running'?'Running':'Starting';
    return {state,loc,report,requested,stateLabel};
  }
  function sync(){
    if(!active||stopped)return;
    const target=active;
    work=work.then(async()=>{
      if(stopped||active!==target)return;
      const current=await inspect();
      if(current?.state.lease!==target.lease||current.requested||['Expired','Stopped'].includes(current.stateLabel)){
        active=undefined;return;
      }
      if(!locate(target.projectId)||!vscode.workspace.isTrusted){
        await requestStop(current);return;
      }
      const next=plan(target);
      if(JSON.stringify(next)!==JSON.stringify(await read(current.loc.plan)))
        await write(current.loc.plan,next);
    }).catch(()=>{
      active=undefined;
      if(!stopped)void ui.showWarningMessage('Reminder watch sync failed. Open Reminder Watch to review its last snapshot.');
    });
  }
  function ensure(id){
    if(!vscode.workspace.isTrusted||vscode.env.remoteName||project()?.id!==id||!validProject(id)||!locate(id))
      throw new Error('Open the intended trusted local project to start a reminder watch.');
  }
  async function requestStop(current) {
    if((await owner(root))?.lease!==current.state.lease)throw new Error('The watch changed. Reopen its status.');
    try{await fs.writeFile(current.loc.stop,'stop',{flag:'wx',mode:0o600});}
    catch(error){if(error.code!=='EEXIST')throw error;}
    if(active?.lease===current.state.lease)active=undefined;
  }
  async function stop(current){
    await requestStop(current);
    for(let n=0;n<12;n++){
      const latest=await inspect();
      if(latest?.state.lease!==current.state.lease)break;
      if(['Stopped','Expired'].includes(latest.stateLabel)){
        refresh();void ui.showInformationMessage('Local reminder watch '+latest.stateLabel.toLowerCase()+'.');return;
      }
      await delay(500);
    }
    void ui.showWarningMessage('Stop requested. No matching exit receipt yet. No PID was terminated.');
  }
  async function start(previous) {
    const p=project();
    ensure(p?.id);
    const selected=await ui.showOpenDialog({canSelectFiles:true,canSelectFolders:false,canSelectMany:false,
      title:'Choose an installed Node.js executable you trust',openLabel:'Review reminder watch'});
    if(!selected?.length)return;
    if(selected[0].scheme!=='file'||selected[0].authority)throw new Error('Choose a local Node executable.');
    const node=await fs.realpath(selected[0].fsPath);
    if(node.startsWith('\\\\')||!path.isAbsolute(node))throw new Error('Choose a local absolute path to Node.');
    if(path.basename(node).toLowerCase()!==(process.platform==='win32'?'node.exe':'node'))
      throw new Error('Choose the Node.js executable directly.');
    const script=path.join(__dirname,'assistant-worker.js');
    if(script.startsWith('\\\\')||root.startsWith('\\\\'))throw new Error('Use local extension storage.');
    const detail=[p.path,tasks(p.id).length+' dated reminders · Only IDs and timestamps are copied.',
      'A separate local process will check deadlines every five seconds, including after editor exit. '+
      'Review receipts here when you return. No notifications outside the IDE, agents, network or automatic sign-in.',
      'Use Reminder Watch to stop it early. A new watch replaces previous receipts.',
      'Runtime · '+node,'Script · '+script,'Storage · '+root].join('\n\n');
    if(await ui.showWarningMessage('Start a 24-hour reminder watch for '+p.name+'?',
      {modal:true,detail},'Start watch')!=='Start watch')return;
    ensure(p.id);
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const current=await inspect();
    if(current?.state.lease!==previous?.state.lease||current&&!['Stopped','Expired'].includes(current.stateLabel)&&
      !(current.requested&&current.stateLabel==='Heartbeat unavailable'))
      throw new Error('A watch may already be active. Review status and stop it before starting again.');
    const started=Date.now();
    const state={lease:randomUUID(),projectId:p.id,started,until:started+MAX_DURATION};
    const loc=files(root,state.lease);
    await write(loc.plan,plan(state));
    // Unique per-launch files fence former workers. Only the current lease
    // can publish receipts visible to this workspace, even after a crash.
    await write(path.join(root,'current.json'),state);
    if(current){
      for(const file of Object.values(current.loc))await fs.rm(file,{force:true}).catch(()=>{});
    }
    try{
      ensure(p.id);
      const env={};
      for(const key of ['SystemRoot','WINDIR','TEMP','TMP','LANG','TZ']){
        if(process.env[key])env[key]=process.env[key];
      }
      const child=spawn(node,[script,root,state.lease],
        {cwd:root,env,detached:true,windowsHide:true,shell:false,stdio:'ignore'});
      await new Promise((resolve,reject)=>{
        child.once('error',reject);
        child.once('spawn',()=>{child.unref();resolve();});
      });
      for(let n=0;n<20;n++){
        await delay(150);
        const info=await inspect();
        if(info?.state.lease!==state.lease)break;
        if(info.stateLabel==='Running'&&info.report.pid===child.pid){
          active=state;sync();refresh();
          void ui.showInformationMessage('Reminder watch active until '+localTime(state.until)+'.');return;
        }
      }
    }catch(error){
      await requestStop({loc,state});
      throw error;
    }
    await requestStop({loc,state});
    throw new Error('No matching worker heartbeat arrived. Stop requested. Check Reminder Watch.');
  }
  async function review(){
    if(!root||vscode.env.remoteName)throw new Error('Open a saved local workspace to use Reminder Watch.');
    const current=await inspect();
    const entries=[];
    if(current){
      const {state,report,requested,stateLabel}=current;
      const p=locate(state.projectId);
      const confirmed=['Stopped','Expired'].includes(stateLabel);
      const rows=tasks(state.projectId);
      const receipts=(report?.receipts||[]).map(receipt=>({
        receipt,item:rows.find(t=>t.id===receipt.id&&effectiveDue(t)===receipt.due&&!t.done)
      })).filter(r=>r.item&&r.receipt.due<=Date.now());
      entries.push({label:stateLabel,description:p?.name||'Project closed',
        detail:(p?.path||state.projectId)+' · Expires '+localTime(state.until),action:async()=>{
          const detail=[p?.path||state.projectId,'Started '+localTime(state.started),
            'Expires '+localTime(state.until),report?'PID '+report.pid+' · Last heartbeat '+localTime(report.at):'No heartbeat',
            requested?'Stop requested':'',receipts.length+' matching due reminders','Storage · '+root].filter(Boolean);
          await ui.showInformationMessage('Reminder watch · '+stateLabel,{modal:true,detail:detail.join('\n')});
        }});
      if(!confirmed&&!requested)entries.push({label:'Stop watch',action:()=>stop(current),
        detail:'Request a cooperative exit from this exact watch.'});
      if(confirmed||requested&&stateLabel==='Heartbeat unavailable')
        entries.push({label:'Start another 24-hour watch…',action:()=>start(current)});
      if(!confirmed&&!requested&&p&&vscode.workspace.isTrusted)
        entries.push({label:'Reconnect and sync deadlines',action:async()=>{
          active=state;sync();await work;
          if(active)void ui.showInformationMessage('Deadline snapshot synced. Check the heartbeat for worker status.');
        }});
      if(receipts.length)entries.push({label:'Due during watch',kind:vscode.QuickPickItemKind.Separator});
      for(const {receipt,item} of receipts){
        entries.push({label:label(item.text),description:'Due '+localTime(receipt.due),
          detail:'Observed '+localTime(receipt.at),action:async()=>{
            if(!locate(state.projectId))throw new Error('Reopen the original folder first.');
            await projects.select(state.projectId);
            if(project()?.id===state.projectId)await vscode.commands.executeCommand('ucli.reminders');
          }});
      }
    }else entries.push({label:'Start a 24-hour reminder watch…',description:'Currently off',
      detail:'Local receipts only · No model, network or sign-in startup',action:()=>start()});
    const chosen=await ui.showQuickPick(entries,{title:'Reminder Watch · '+(current?.stateLabel||'Off'),
      placeHolder:'Review status and due items in this workspace. Only one project can be watched at a time.'});
    if(chosen)await chosen.action();
  }
  async function home(){
    if(busy)return;
    busy=true;
    try{await review();}finally{busy=false;}
  }
  watches.set(context,sync);
  context.subscriptions.push({dispose(){stopped=true;watches.delete(context);}},
    vscode.workspace.onDidChangeWorkspaceFolders(sync));
  if(root&&!vscode.env.remoteName&&vscode.workspace.isTrusted){
    void inspect().then(info=>{
      if(!stopped&&info?.stateLabel==='Running'){
        active=info.state;sync();
      }
    }).catch(()=>{}); // An invalid record is reported when the user opens status.
  }
  return {home};
}
module.exports={createWatch,syncWatch};
