'use strict';
const vscode=require('vscode');
const {randomUUID,randomBytes}=require('node:crypto');
const {createTrees}=require('./workflowTrees');
const ui=vscode.window;
const kinds={manual:'Manual check',command:'Project command',handoff:'Agent draft'};
const MAX_STEPS=40, MAX_PLANS=24, MAX_TRIES=5;
const execution=randomUUID();
const key=p=>'ucli.workflows.v1.'+p.id;
const item=(plan,id)=>plan.steps.find(s=>s.id===id);
const latest=s=>s.attempts.at(-1);
const literal=v=>v.replaceAll('$(','\\$(');

function layers(plan){
  const levels=new Map(),visiting=new Set();
  function depth(id){
    if(levels.has(id))return levels.get(id);
    const step=item(plan,id);
    if(!step||visiting.has(id))throw new Error('Each dependency needs an existing, non-circular path.');
    visiting.add(id);
    const level=Math.max(0,...step.after.map(x=>depth(x)+1));
    visiting.delete(id);levels.set(id,level);
    return level;
  }
  plan.steps.forEach(s=>depth(s.id));
  return levels;
}
function validate(data,p){
  if(!data||data.project!==p.id||!Array.isArray(data.plans)||data.plans.length>MAX_PLANS)
    throw new Error('Workflow storage does not match the current project.');
  const ids=new Set();
  function unique(id){
    if(typeof id!=='string'||!id||ids.has(id))throw new Error('Ambiguous workflow ID.');
    ids.add(id);
  }
  for(const plan of data.plans){
    unique(plan.id);
    if(!Number.isInteger(plan.limit)||plan.limit<1||plan.limit>6||!Array.isArray(plan.steps)||plan.steps.length>MAX_STEPS)
      throw new Error('Invalid workflow limits.');
    for(const s of plan.steps){
      unique(s.id);
      if(!Object.hasOwn(kinds,s.kind)||!Array.isArray(s.after)||!Array.isArray(s.attempts)||
         s.attempts.length>MAX_TRIES||(s.kind==='command'&&!/^[a-f0-9]{64}$/.test(s.commandId))||
         s.attempts.some(a=>!['starting','running','review','unknown','failed','verified'].includes(a.state)))
        throw new Error('Unsupported workflow step. The saved plan has been kept.');
    }
    layers(plan);
  }
  return data;
}
function status(plan,s){
  const a=latest(s);
  if(a&&a.state!=='failed')return a.state;
  if(s.after.some(id=>latest(item(plan,id))?.state!=='verified'))return 'blocked';
  if(a)return 'failed';
  return 'ready';
}
function available(plan){
  const active=plan.steps.filter(s=>['starting','unknown','running'].includes(status(plan,s))).length;
  return Math.max(0,plan.limit-active);
}
function newStep(name,kind,after,check){
  return {id:randomUUID(),name,kind,after,check,attempts:[]};
}
function template(){
  const goal=newStep('Define the acceptance criteria','manual',[],'Record the goal and scope');
  const edit=newStep('Prepare the change','handoff',[goal.id],'Identify the commit or patch');
  const docs=newStep('Draft release notes','handoff',[goal.id],'Record the notes for review');
  const review=newStep('Review the result','manual',[edit.id,docs.id],'Compare both outputs with the acceptance criteria');
  return [goal,edit,docs,review];
}
function reconcile(data,events){
  let changed=false;
  for(const plan of data.plans)for(const step of plan.steps){
    const a=latest(step);
    if(!a||!['starting','running','unknown'].includes(a.state))continue;
    const event=a.turnId&&a.paneId&&events.find(e=>e.projectId===data.project&&e.source==='Project command'&&
      e.turnId===a.turnId&&e.paneId===a.paneId&&['failed','result','ended'].includes(e.state));
    if(event&&event.id!==a.eventId){
      a.eventId=event.id;a.note=event.title;
      a.state=event.state==='result'?'review':event.state==='failed'?'failed':'unknown';
      changed=true;
    }else if(a.owner!==execution&&a.state!=='unknown'){
      a.state='unknown';a.note='Interrupted. Check the original job before resolving.';changed=true;
    }
  }
  return changed;
}
async function ask(title,prompt,value='',max=120){
  const answer=await ui.showInputBox({title,prompt,value,ignoreFocusOut:true,
    validateInput:v=>!v.trim()||v.length>max||/[\p{Cc}\p{Cf}]/u.test(v)?'Use 1–'+max+' visible characters.':undefined});
  return answer?.trim();
}
function createWorkflows(context,{project,projects,appendDraft,openAlert,activity,launchers}){
  let panel,busy=false,last='',timer,previous='',notice='';
  const state=context.workspaceState;
  const ensure=p=>{
    if(!p||!p.id||project()?.id!==p.id||project().path!==p.path)throw new Error('Select the original project and try again.');
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before working with workflows.');
  };
  const trees=createTrees(context,ensure);
  function load(p){
    ensure(p);
    return validate(structuredClone(state.get(key(p),{project:p.id,plans:[],revision:0})),p);
  }
  async function save(p,data){
    validate(data,p);
    // A launch may finish after the user has switched. Save its result only
    // under the original folder and never overwrite another plan revision.
    if((state.get(key(p))?.revision||0)!==data.revision)throw new Error('Plan changed. Refresh the workflow to inspect it.');
    await state.update(key(p),{...data,revision:data.revision+1});
    data.revision++;
  }
  function current(data){return data.plans.find(x=>x.id===data.current)||data.plans[0];}
  function view(p,data){
    const plan=current(data);
    const result={project:p.name,path:p.path,id:p.id,revision:data.revision,notice,busy,
      plans:data.plans.map(x=>({id:x.id,name:x.name}))};
    if(!plan)return result;
    const levels=layers(plan);
    result.plan={id:plan.id,name:plan.name,limit:plan.limit,paused:plan.paused,slots:available(plan),
      steps:plan.steps.map(s=>({
        id:s.id,name:s.name,kind:kinds[s.kind],check:s.check,command:s.commandName,
        after:s.after,level:levels.get(s.id),status:status(plan,s),attempts:s.attempts.map(a=>({
          state:a.state,time:a.at,note:a.note,proof:a.proof,event:!!a.eventId,assignment:a.assignment,requirement:a.requirement
        })),retry:s.attempts.length<MAX_TRIES
      }))};
    return result;
  }
  function render(force=false){
    if(!panel)return;
    let msg;
    try{
      const p=project();
      msg=view(p,load(p));
    }catch(e){msg={error:e.message};}
    const signature=JSON.stringify(msg);
    if(force||previous!==signature){previous=signature;panel.webview.postMessage(msg);}
  }
  async function runLocked(fn){
    if(busy)return;
    busy=true;notice='';render();
    try{const p=project();ensure(p);await fn(p);}
    catch(error){
      notice=error.message||'Operation could not be completed.';
      if(!panel?.visible||!vscode.workspace.isTrusted)void ui.showWarningMessage(notice);
    }finally{busy=false;render(true);}
  }
  async function update(){
    if(busy||!panel?.visible||!project()||!vscode.workspace.isTrusted)return;
    const p=project();
    try{
      const data=load(p);
      if(reconcile(data,activity.list()))await runLocked(()=>save(p,data));
      else render();
    }catch{render();}
  }
  async function draft(p,plan,s){
    const parts=['Project · '+p.path];
    if(s){
      parts.push('Workflow · '+plan.name,'Task · '+s.name,'Verification · '+s.check);
      for(const id of s.after){
        const dep=item(plan,id);
        parts.push(dep.name+' · '+latest(dep).proof);
      }
    }else{
      const goal=await ask('Prepare a handoff','Describe the next action or question','',1000);
      if(!goal)return false;
      parts.push(goal);
    }
    const editor=ui.activeTextEditor;
    if(editor&&!editor.selection.isEmpty&&editor.document.uri.scheme==='file'&&
       vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath===p.path){
      const selected=editor.document.getText(editor.selection);
      if(selected.length<=6000){
        const file=vscode.workspace.asRelativePath(editor.document.uri,false);
        const include=await ui.showQuickPick(['Instructions only','Include selection from '+file],{title:'Handoff scope'});
        if(!include)return false;
        if(include!=='Instructions only')parts.push(file+'\n'+selected);
      }
    }
    const text=parts.join('\n\n');
    if(text.length>10000)throw new Error('Shorten the handoff before attaching it.');
    ensure(p);
    const ok=await ui.showInformationMessage('Append this handoff to the current Agent draft?',{
      modal:true,detail:text+'\n\nReview the destination and model separately in Agent. Nothing will be sent.'},'Append to draft');
    if(ok!=='Append to draft')return false;
    ensure(p);
    await appendDraft(text,p.id);
    return true;
  }
  async function edit(p,data,plan,old){
    if(old?.attempts.length&&status(plan,old)!=='failed')throw new Error('Use a new run to change a started step.');
    if(!old&&plan.steps.length>=MAX_STEPS)throw new Error('This plan already has 40 steps.');
    const title=(old?'Edit step':'Add step')+' · '+plan.name;
    const name=await ask(title,'Name the output or decision',old?.name);if(!name)return;
    const type=await ui.showQuickPick(Object.entries(kinds).map(([kind,label])=>({kind,label})).sort((a,b)=>
      Number(b.kind===old?.kind)-Number(a.kind===old?.kind)),{title,placeHolder:'Choose how to do this step'});
    if(!type)return;
    // Exclude downstream nodes in the editor. Validate the full graph again on save.
    const dependents=new Set(old?[old.id]:[]);
    for(let i=0;i<plan.steps.length;i++)for(const other of plan.steps)
      if(other.after.some(id=>dependents.has(id)))dependents.add(other.id);
    const options=plan.steps.filter(s=>!dependents.has(s.id)).map(s=>({
      label:(plan.steps.indexOf(s)+1)+' · '+literal(s.name),description:kinds[s.kind],picked:old?.after.includes(s.id),id:s.id
    }));
    const deps=options.length?await ui.showQuickPick(options,{canPickMany:true,title,placeHolder:'Select required outputs, or leave empty to run independently'}):[];
    if(!deps)return;
    const check=await ask(title,'What evidence is needed before the next step?',old?.check,400);
    if(!check)return;
    const step=newStep(name,type.kind,deps.map(x=>x.id),check);
    if(type.kind==='command'){
      ensure(p);
      const {items,warning}=await launchers.list();
      if(!items.length)throw new Error(warning||'Add a project command first.');
      const cmd=await ui.showQuickPick(items.map(x=>({id:x.id,label:literal(x.name),name:x.name,detail:literal(x.cwd+' · '+x.command)})),
        {title,placeHolder:'Bind one command revision. Each run requires a new confirmation.'});
      if(!cmd)return;
      step.commandId=cmd.id;step.commandName=cmd.name;
    }
    if(old)plan.steps[plan.steps.indexOf(old)]={...step,id:old.id,attempts:old.attempts};
    else plan.steps.push(step);
    ensure(p);
    await save(p,data);
  }
  async function start(p,data,plan,s){
    ensure(p);
    if(plan.paused||!['ready','failed'].includes(status(plan,s))||s.attempts.length>=MAX_TRIES||!available(plan))
      throw new Error('This step is blocked, already started or out of attempts. Check the plan.');
    if(s.kind==='command'){
      const {items}=await launchers.list();
      if(!items.some(x=>x.id===s.commandId))throw new Error('Command changed. Edit this step to review the new definition.');
    }
    if(status(plan,s)==='failed'){
      const yes=await ui.showWarningMessage('Retry “'+s.name+'”?',{modal:true,
        detail:'Check earlier attempts for partial side effects. Only this step will be retried.'},'Retry step');
      if(yes!=='Retry step')return;
    }
    ensure(p);
    const a={state:'starting',owner:execution,at:new Date().toISOString(),
      assignment:s.name,requirement:s.check,commandId:s.commandId};
    s.attempts.push(a);
    await save(p,data);
    try{
      ensure(p);
      if(s.kind==='command'){
        const target=await launchers.launch(s.commandId);
        if(!target)s.attempts.pop(); // user declined or another picker owns the launcher
        else if(target.turnId&&target.paneId)Object.assign(a,{...target,state:'running'});
        else a.state='unknown';
      }else if(s.kind==='handoff'){
        if(await draft(p,plan,s))Object.assign(a,{state:'review',note:'Draft prepared. Confirm the result before accepting.'});
        else s.attempts.pop();
      }else a.state='review';
    }catch(error){
      a.state='unknown';a.note='The action could not be confirmed. Check the original destination.';
      await save(p,data);
      throw error;
    }
    await save(p,data);
  }
  async function action(p,m){
    const data=load(p),plan=current(data);
    if(m.projectId!==p.id||m.revision!==data.revision||m.planId!==plan?.id)
      throw new Error('Project or plan changed. Check the updated workflow.');
    if(reconcile(data,activity.list())){
      await save(p,data);
      throw new Error('A command finished or changed state. Check the result before continuing.');
    }
    if(m.action==='worktrees')return trees(p);
    if(['new','sample','copy'].includes(m.action)){
      if(data.plans.length>=MAX_PLANS)throw new Error('Remove an unused workflow before adding another.');
      const copy=m.action==='copy';
      const name=await ask('Create workflow','Name this run',copy?plan.name.slice(0,115)+' copy':m.action==='sample'?'Parallel change and review':'');
      if(!name)return;
      if(data.plans.some(x=>x.name===name))throw new Error('Choose a unique name for this run.');
      let steps=m.action==='sample'?template():[];
      if(copy){
        const ids=new Map(plan.steps.map(s=>[s.id,randomUUID()]));
        steps=plan.steps.map(s=>({...s,id:ids.get(s.id),after:s.after.map(id=>ids.get(id)),attempts:[]}));
      }
      data.current=randomUUID();
      data.plans.unshift({id:data.current,name,limit:copy?plan.limit:2,steps,paused:false});
    }else if(m.action==='switch'&&data.plans.some(x=>x.id===m.id))data.current=m.id;
    else if(!plan)return;
    else if(m.action==='delete'){
      if(plan.steps.some(s=>['starting','running','unknown'].includes(status(plan,s))))throw new Error('Resolve active or uncertain attempts first.');
      if(await ui.showWarningMessage('Delete “'+plan.name+'” and its evidence?',{modal:true,detail:p.path},'Delete')!=='Delete')return;
      data.plans=data.plans.filter(x=>x!==plan);
      data.current=data.plans[0]?.id;
    }else if(m.action==='pause')plan.paused=!plan.paused;
    else if(m.action==='limit'){
      const count=await ui.showQuickPick(['1','2','3','4','5','6'],{title:'Concurrent commands · '+plan.name,placeHolder:'Active jobs keep running when the limit drops'});
      if(!count)return;
      plan.limit=Number(count);
    }else if(m.action==='add')return edit(p,data,plan);
    else if(m.action==='batch'){
      const choices=plan.steps.filter(s=>s.kind==='command'&&status(plan,s)==='ready').map(s=>({
        label:literal(s.name),description:literal(s.commandName),step:s}));
      const selected=await ui.showQuickPick(choices,{canPickMany:true,title:'Start ready commands',placeHolder:'Select up to '+available(plan)+'. Each opens its own confirmation.'});
      if(!selected?.length)return;
      if(selected.length>available(plan))throw new Error('Choose fewer commands or increase the limit.');
      for(const {step} of selected){
        await start(p,data,plan,step);
        if(status(plan,step)!=='running')break;
      }
      return;
    }else{
      const s=item(plan,m.id);
      if(!s)throw new Error('That step no longer exists.');
      const a=latest(s),mode=status(plan,s);
      if(m.action==='run')return start(p,data,plan,s);
      if(m.action==='edit')return edit(p,data,plan,s);
      if(m.action==='remove'&&!a&&!plan.steps.some(other=>other.after.includes(s.id))){
        if(await ui.showWarningMessage('Remove “'+s.name+'”?',{modal:true},'Remove')!=='Remove')return;
        plan.steps=plan.steps.filter(x=>x!==s);
      }else if(m.action==='event'&&a?.eventId){
        if(!activity.list().some(e=>e.projectId===p.id&&e.id===a.eventId&&e.paneId===a.paneId&&e.turnId===a.turnId))
          throw new Error('Original event is no longer available.');
        return openAlert(a.eventId);
      }else if(m.action==='resolve'&&['unknown','running','starting'].includes(mode)){
        if(await ui.showWarningMessage('Have you checked the original job?',{modal:true,detail:
          'Confirm that it is no longer running. UCLI cannot cancel this process or verify its outcome from here.'},'I checked, it stopped')!=='I checked, it stopped')return;
        if(reconcile(data,activity.list())){
          await save(p,data);
          throw new Error('A command outcome arrived. Review the recorded result.');
        }
        a.state='review';a.note='Owner checked the original job manually.';
      }else if(mode==='review'&&['accept','fail'].includes(m.action)){
        const proof=await ask(s.name,(m.action==='accept'?'Record evidence · ':'Reason for failure · ')+s.check,'',800);
        if(!proof)return;
        a.state=m.action==='accept'?'verified':'failed';a.proof=proof;
      }else throw new Error('Edit dependent steps first, or check the current step status.');
    }
    ensure(p);
    await save(p,data);
  }
  function home(){
    if(panel){panel.reveal();render(true);return;}
    const media=vscode.Uri.joinPath(context.extensionUri,'media');
    panel=ui.createWebviewPanel('ucli.workflows','UCLI Workflows',vscode.ViewColumn.Active,{
      enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[media]});
    const web=panel.webview,nonce=randomBytes(18).toString('base64');
    const asset=name=>web.asWebviewUri(vscode.Uri.joinPath(media,name));
    web.onDidReceiveMessage(m=>{if(m.action==='ready')render(true);else runLocked(p=>action(p,m));});
    web.html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src '+web.cspSource+'; script-src \'nonce-'+nonce+'\'">'+
      '<link rel="stylesheet" href="'+asset('workbench.css')+'"><link rel="stylesheet" href="'+asset('workflows.css')+'"></head>'+
      '<body data-view="workflows"><main id="board"></main><script nonce="'+nonce+'" src="'+asset('workflows.js')+'"></script></body></html>';
    timer=setInterval(update,1800);
    panel.onDidDispose(()=>{clearInterval(timer);panel=undefined;previous='';});
    panel.onDidChangeViewState(()=>render());
    render(true);
  }
  context.subscriptions.push(projects.onChange(()=>{if(last!==project()?.id){last=project()?.id;notice='';render();}}),
    {dispose(){clearInterval(timer);panel?.dispose();}});
  return {home,worktrees:()=>runLocked(trees),handoff:()=>runLocked(p=>draft(p))};
}
module.exports={createWorkflows};
