'use strict';
const {randomUUID,randomBytes}=require('node:crypto');
const {createTrees}=require('./workflowTrees');
const {createHandoff}=require('./workflowHandoff');
const {reviews}=require('./workflowReview');
const {deliveryTemplate,design}=require('./workflowDesign');
const {spec,inputs,tools,accounts,types,problems,describeInputs}=require('./workflowPorts');
const literal=v=>v.replaceAll('$(','\\$(');
const {kinds,reviewLaunchers,MAX_STEPS,MAX_PLANS,MAX_TRIES,execution,key,item,latest,layers,validate,status,available,newStep,template,reviewTemplate,patchTemplate,copySteps,recordEvidence,reconcile}=require('./workflowCore');
function createWorkflows(context,{project,projects,appendDraft,openAlert,activity,launchers,recordTerminal,draft,conversation,imported,vscode=require('vscode')}){
  const ui=vscode.window;
  async function ask(title,prompt,value='',max=120){
    const answer=await ui.showInputBox({title,prompt,value,ignoreFocusOut:true,
      validateInput:v=>!v.trim()||v.length>max||/[\p{Cc}\p{Cf}]/u.test(v)?'Use 1–'+max+' visible characters.':undefined});
    return answer?.trim();
  }
  let panel,busy=false,last='',timer,previous='',notice='';
  const state=context.workspaceState;
  const ensure=p=>{
    if(!p||!p.id||project()?.id!==p.id||project().path!==p.path)throw new Error('Select the original project and try again.');
    if(!vscode.workspace.isTrusted)throw new Error('Trust this project before working with workflows.');
  };
  const trees=createTrees(context,ensure,vscode);
  const editor=design({ui,ask,conversation,ensure,launchers});
  const native=reviews({ui,workspace:vscode.workspace,env:vscode.env,projects,ensure,context,recordTerminal,
    location:{viewColumn:vscode.ViewColumn.Beside,preserveFocus:true}});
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
        output:spec(s).output,inputs:inputs(plan,s),issues:problems(plan,s),
        tools:spec(s).tools.map(t=>tools[t]),account:accounts[spec(s).account],
        destination:s.kind==='handoff'?spec(s).conversation||'Current Agent draft':
          s.kind==='command'?'Project terminal':s.kind==='native'?'Reviewed checkout':'Workflow evidence',
        id:s.id,name:s.name,kind:kinds[s.kind],launcher:reviewLaunchers[s.launcher],check:s.check,command:s.commandName,
        native:s.kind==='native',live:s.kind==='native'&&native.live(p,latest(s)),
        after:s.after,level:levels.get(s.id),status:status(plan,s),attempts:s.attempts.map(a=>({
          state:a.state,time:a.at,note:a.note,proof:a.proof,event:!!a.eventId,assignment:a.assignment,requirement:a.requirement,
          folder:a.folder,head:a.head,terminalName:a.terminalName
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
      if(reconcile(data,activity.list(),a=>native.live(p,a),imported))await runLocked(()=>save(p,data));
      else render();
    }catch{render();}
  }
  const handoff=createHandoff({vscode,ensure,appendDraft,draft,conversation,imported,ask});
  async function edit(p,data,plan,old){
    if(old?.attempts.length&&!['failed','skipped'].includes(status(plan,old)))throw new Error('Use a new run to change a started step.');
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
    if(type.kind==='native'){
      const choices=[{label:'Choose at launch'},...Object.entries(reviewLaunchers).map(([id,label])=>({id,label}))];
      const chosen=await ui.showQuickPick(choices.sort((a,b)=>Number(b.id===old?.launcher)-Number(a.id===old?.launcher)),
        {title,placeHolder:'Limit the launcher for this task. Check the account in the CLI before sending.'});
      if(!chosen)return;
      if(chosen.id)step.launcher=chosen.id;
    }
    if(type.kind==='command'){
      ensure(p);
      const {items,warning}=await launchers.list();
      if(!items.length)throw new Error(warning||'Add a project command first.');
      const cmd=await ui.showQuickPick(items.map(x=>({id:x.id,label:literal(x.name),name:x.name,detail:literal(x.cwd+' · '+x.command)})),
        {title,placeHolder:'Bind one command revision. Each run requires a new confirmation.'});
      if(!cmd)return;
      step.commandId=cmd.id;step.commandName=cmd.name;
    }
    if(old?.spec){
      if(old.spec.inputs.some(i=>i.from&&!step.after.includes(i.from)))throw new Error('Disconnect named inputs before removing their prerequisites.');
      step.spec=structuredClone(old.spec);
      if(old.kind!==step.kind)notice='Review tools and account settings for the new step type.';
    }
    if(old)plan.steps[plan.steps.indexOf(old)]={...step,id:old.id,attempts:old.attempts};
    else plan.steps.push(step);
    ensure(p);
    await save(p,data);
  }
  async function start(p,data,plan,s){
    ensure(p);
    if(plan.paused||!['ready','failed','skipped'].includes(status(plan,s))||s.attempts.length>=MAX_TRIES||!available(plan))
      throw new Error('This step is blocked, already started or out of attempts. Check the plan.');
    await editor.preflight(p,plan);
    const incoming=describeInputs(plan,s);
    if(s.kind==='command'&&incoming.length){
      const detail=['Inputs are for review only. The saved command receives no substitutions.',
        ...incoming,'Expected output · '+spec(s).output.name+' · '+types[spec(s).output.type]].join('\n\n');
      if(await ui.showWarningMessage('Review command inputs',{modal:true,detail},'Review command')!=='Review command')return;
    }
    if(['failed','skipped'].includes(status(plan,s))){
      const yes=await ui.showWarningMessage('Retry “'+s.name+'”?',{modal:true,
        detail:'Check earlier attempts for partial side effects. Only this step will be retried.'},'Retry step');
      if(yes!=='Retry step')return;
    }
    ensure(p);
    let review;
    if(s.kind==='native'){
      review=await native.prepare(p,plan,s);
      if(!review)return;
      ensure(p);
    }
    const a={...review?.description,state:'starting',owner:execution,at:new Date().toISOString(),
      assignment:s.name,requirement:s.check,commandId:s.commandId,output:spec(s).output.name};
    s.attempts.push(a);
    await save(p,data);
    try{
      ensure(p);
      if(s.kind==='command'){
        const target=await launchers.launch(s.commandId);
        if(!target)s.attempts.pop(); // user declined or another picker owns the launcher
        else if(target.turnId&&target.paneId)Object.assign(a,{...target,state:'running'});
        else a.state='unknown';
      }else if(review){
        await review.launch();
        a.state='running';
        a.note='Local terminal opened. Enter the assignment yourself. Native session and task progress are unverified.';
      }else if(s.kind==='handoff'){
        if(await handoff.prepare(p,plan,s,a,()=>save(p,data)))Object.assign(a,{state:'review',note:a.reused?'Earlier draft receipt reused. No text was appended.':'Draft prepared. Confirm the result before accepting.'});
        else s.attempts.pop();
      }else a.state='review';
    }catch(error){
      if(s.kind==='handoff'&&!a.delivery)s.attempts.pop();
      else {a.state='unknown';a.note='The action could not be confirmed. Check the original destination.';}
      await save(p,data);
      throw error;
    }
    await save(p,data);
  }
  async function action(p,m){
    const data=load(p),plan=current(data);
    if(m.projectId!==p.id||m.revision!==data.revision||m.planId!==plan?.id)
      throw new Error('Project or plan changed. Check the updated workflow.');
    if(reconcile(data,activity.list(),a=>native.live(p,a),imported)){
      await save(p,data);
      throw new Error('A task finished or changed state. Check the result before continuing.');
    }
    if(m.action==='worktrees')return trees(p);
    if(['new','sample','copy','reviews','patches','delivery'].includes(m.action)){
      if(data.plans.length>=MAX_PLANS)throw new Error('Remove an unused workflow before adding another.');
      const copy=m.action==='copy';
      const name=await ask('Create workflow','Name this run',copy?plan.name.slice(0,115)+' copy':m.action==='delivery'?'Reviewed delivery':m.action==='patches'?'Patch review':m.action==='sample'?'Parallel change and review':m.action==='reviews'?'Parallel agent review':'');
      if(!name)return;
      if(data.plans.some(x=>x.name===name))throw new Error('Choose a unique name for this run.');
      const steps=copy?copySteps(plan):m.action==='delivery'?deliveryTemplate():m.action==='patches'?patchTemplate():m.action==='sample'?template():m.action==='reviews'?reviewTemplate():[];
      data.current=randomUUID();
      data.plans.unshift({id:data.current,name,limit:copy?plan.limit:2,steps,paused:false});
    }else if(m.action==='switch'&&data.plans.some(x=>x.id===m.id))data.current=m.id;
    else if(!plan)return;
    else if(m.action==='check'){
      await editor.preflight(p,plan);
      notice='Plan checked · '+plan.steps.length+' steps. Connections, input types, tools and saved commands are compatible. Launch approvals still apply.';
      return;
    }
    else if(m.action==='delete'){
      if(plan.steps.some(s=>['starting','running','unknown'].includes(status(plan,s))))throw new Error('Resolve active or uncertain attempts first.');
      if(await ui.showWarningMessage('Delete “'+plan.name+'” and its evidence?',{modal:true,detail:p.path},'Delete')!=='Delete')return;
      data.plans=data.plans.filter(x=>x!==plan);
      data.current=data.plans[0]?.id;
    }else if(m.action==='pause')plan.paused=!plan.paused;
    else if(m.action==='limit'){
      const count=await ui.showQuickPick(['1','2','3','4','5','6'],{title:'Concurrent tasks · '+plan.name,placeHolder:'Active jobs keep running when the limit drops'});
      if(!count)return;
      plan.limit=Number(count);
    }else if(m.action==='add')return edit(p,data,plan);
    else if(m.action==='batch'){
      await editor.preflight(p,plan);
      const choices=plan.steps.filter(s=>['command','native'].includes(s.kind)&&status(plan,s)==='ready').map(s=>({
        label:literal(s.name),description:literal(s.commandName||kinds[s.kind]),step:s}));
      const selected=await ui.showQuickPick(choices,{canPickMany:true,title:'Start ready tasks',placeHolder:'Select up to '+available(plan)+'. Each opens its own confirmation.'});
      if(!selected?.length)return;
      if(selected.length>available(plan))throw new Error('Choose fewer tasks or increase the limit.');
      for(const {step} of selected){
        await start(p,data,plan,step);
        if(status(plan,step)!=='running')break;
      }
      return;
    }else{
      const s=item(plan,m.id);
      if(!s)throw new Error('That step no longer exists.');
      const a=latest(s),mode=status(plan,s);
      if(m.action==='terminal'&&s.kind==='native')return native.focus(p,a);
      if(m.action==='run')return start(p,data,plan,s);
      if(m.action==='edit')return edit(p,data,plan,s);
      if(['addInput','setInput','dropInput','connect','output','policy'].includes(m.action)){
        if(!await editor.configure(p,plan,s,m))return;
      }else if(m.action==='remove'&&!a&&!plan.steps.some(other=>other.after.includes(s.id))){
        if(await ui.showWarningMessage('Remove “'+s.name+'”?',{modal:true},'Remove')!=='Remove')return;
        plan.steps=plan.steps.filter(x=>x!==s);
      }else if(m.action==='event'&&a?.eventId){
        if(!activity.list().some(e=>e.projectId===p.id&&e.id===a.eventId&&e.paneId===a.paneId&&e.turnId===a.turnId))
          throw new Error('Original event is no longer available.');
        return openAlert(a.eventId);
      }else if(m.action==='resolve'&&['unknown','running','starting'].includes(mode)){
        const reviewer=s.kind==='native';
        const detail=reviewer?[a.terminalName,a.folder,a.head,'Check that the review task is finished. A terminal alone does not establish an agent result.'].filter(Boolean).join('\n'):
          'Confirm that it is no longer running. UCLI cannot cancel this process or verify its outcome from here.';
        const choice=reviewer?'I checked the review':'I checked, it stopped';
        if(await ui.showWarningMessage('Have you checked the original job?',{modal:true,detail},choice)!==choice)return;
        if(reconcile(data,activity.list(),a=>native.live(p,a),imported)){
          await save(p,data);
          throw new Error('A task outcome arrived. Review the recorded result.');
        }
        a.state='review';a.note='Owner checked the original job manually.';
      }else if(mode==='review'&&['accept','fail','skip','artifact'].includes(m.action)){
        const prompt={accept:'Record evidence · ',fail:'Reason for failure · ',skip:'Reason to skip · '};
        const output=spec(s).output;
        const hint=m.action==='accept'&&s.spec?output.name+' · '+types[output.type]+' · ':'';
        const proof=m.action==='artifact'?await handoff.evidence(p):await ask(s.name,hint+prompt[m.action]+s.check,'',800);
        if(!proof)return;
        recordEvidence(plan,s,m.action==='skip'?'skipped':m.action!=='fail',proof,m.action==='artifact');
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
    web.onDidReceiveMessage(m=>m.action==='ready'?render(true):runLocked(p=>action(p,m)));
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
  function overview(){
    return load(project()).plans.map(plan=>({id:plan.id,paused:!!plan.paused,limit:plan.limit,
      steps:plan.steps.map(s=>({id:s.id,kind:s.kind,after:s.after,state:status(plan,s)}))}));
  }
  return {overview,home,worktrees:()=>runLocked(trees),handoff:()=>runLocked(p=>handoff.prepare(p))};
}
module.exports={createWorkflows};
