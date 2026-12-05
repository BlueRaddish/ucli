'use strict';
const vscode=acquireVsCodeApi(),root=document.getElementById('board');
let model,local=vscode.getState()||{},pending=false;
const words={ready:'Ready',blocked:'Blocked',starting:'Starting',running:'Running',unknown:'Check outcome',
  review:'Needs review',skipped:'Skipped',verified:'Verified',failed:'Failed'};
function el(tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text!==undefined)node.textContent=text;
  return node;
}
function send(action,id){
  if(pending||model.busy)return;
  pending=true;
  vscode.postMessage({action,id,projectId:model.id,revision:model.revision,planId:model.plan?.id});
}
function button(text,key,fn,cls=''){
  const b=el('button',cls,text);
  b.type='button';b.dataset.key=key;b.addEventListener('click',fn);
  return b;
}
function act(text,action,id,cls=''){
  const b=button(text,action+'-'+(id||''),()=>send(action,id),cls);
  b.disabled=model.busy;
  return b;
}
function choose(s){
  local.selected=s.id;
  vscode.setState(local);
  render('detail');
  if(window.matchMedia('(max-width: 780px)').matches)document.querySelector('.detail')?.scrollIntoView({block:'start'});
}
function number(step){return model.plan.steps.indexOf(step)+1;}
function named(s){return number(s)+' · '+s.name;}
function resolve(id){return model.plan.steps.find(s=>s.id===id);}
function state(s){return el('span','state '+s.status,s.native&&s.status==='running'?'Terminal open':words[s.status]);}
function summary(plan){
  const total=plan.steps.length;
  const count=status=>plan.steps.filter(s=>s.status===status).length;
  return [count('verified')+' of '+total+' verified',count('ready')+' ready',
    count('running')+' active',count('review')+' to review',plan.paused?'Paused':plan.slots+' open slots'].join('  ·  ');
}
function entry(step){
  const b=button('','step-'+step.id,()=>choose(step),'step');
  b.setAttribute('aria-pressed',local.selected===step.id?'true':'false');
  const main=el('span','name');
  main.append(el('strong','',named(step)),el('span','muted',step.command||step.launcher||step.kind));
  b.append(main,state(step));
  if(step.after.length)b.append(el('span','inputs','After '+step.after.map(id=>number(resolve(id))).join(' + ')));
  return b;
}
function overview(plan){
  const body=el('section','overview');
  const line=el('div','bar');
  const mode=button(local.list?'Show map':'Show list','mode',()=>{
    local.list=!local.list;vscode.setState(local);render('mode');
  });
  line.append(el('h2','',local.list?'Steps':'Dependencies'),mode);
  body.append(line);
  if(local.list)plan.steps.forEach(s=>body.append(entry(s)));
  else{
    const n=Math.max(...plan.steps.map(s=>s.level));
    for(let i=0;i<=n;i++){
      const group=el('section','stage');
      group.append(el('h3','','Stage '+(i+1)));
      const row=el('div','siblings');
      plan.steps.filter(s=>s.level===i).forEach(s=>row.append(entry(s)));
      group.append(row);body.append(group);
    }
  }
  return body;
}
function details(plan,s){
  const aside=el('section','detail');
  const title=el('h2','',named(s));title.tabIndex=-1;title.dataset.key='detail';
  aside.append(state(s),title,el('div','muted',s.kind+(s.command?' · '+s.command:'')));
  if(s.kind==='Agent draft')aside.append(el('p','muted','Add saved files, committed worktree patches or questions. Preview the text before appending to Agent. Nothing is sent.'));
  if(s.launcher)aside.append(el('p','','Launcher · '+s.launcher));
  if(s.native)aside.append(el('p','muted','Independent local terminal. You choose the launcher and checkout before each start. Enter your own prompt. Native team membership and agent progress are unverified.'));
  if(s.after.length){
    aside.append(el('h3','','Required outputs'));
    for(const id of s.after){
      const dep=resolve(id);
      const b=button(named(dep),'dep-'+id,()=>choose(dep),'dependency');
      b.append(state(dep));aside.append(b);
      if(dep.status==='verified')aside.append(el('div','proof',dep.attempts.at(-1)?.proof));
    }
  }
  aside.append(el('h3','','Evidence required'),el('div','requirement',s.check));
  const controls=el('div','actions'),last=s.attempts.at(-1);
  function primary(label,action){controls.append(act(label,action,s.id,'primary'));}
  if(['ready','failed','skipped'].includes(s.status)){
    if(!s.retry)controls.append(el('p','','Five attempts used. Copy the workflow to start a new run.'));
    else if(plan.paused)controls.append(el('p','','Resume the workflow to start this step.'));
    else if(!plan.slots)controls.append(el('p','','Wait for a running command or resolve an uncertain attempt first.'));
    else primary(['failed','skipped'].includes(s.status)?'Retry step…':s.command?'Review command…':s.native?'Open review terminal…':s.kind==='Agent draft'?'Prepare handoff…':'Start check','run');
  }
  if(s.status==='skipped')controls.append(el('p','','Skipped checks block dependent steps until a retry is verified.'));
  if(s.status==='blocked')controls.append(el('p','','Verify the required outputs first.'));
  if(s.status==='review'){
    primary('Record evidence…','accept');
    controls.append(act('Verify file…','artifact',s.id),act('Mark failed…','fail',s.id),act('Skip check…','skip',s.id));
  }
  if(['starting','running','unknown'].includes(s.status)){
    if(!s.native)controls.append(el('p','','Review the original terminal before resolving a missing outcome.'));
    controls.append(act(s.native?'Review outcome…':'Resolve manually…','resolve',s.id));
  }
  if(s.live)controls.prepend(act('Show terminal','terminal',s.id));
  if(last?.event)controls.append(act('Open result','event',s.id));
  if(!last||['failed','skipped'].includes(s.status))controls.append(act('Edit step…','edit',s.id));
  if(!last&&!plan.steps.some(other=>other.after.includes(s.id)))controls.append(act('Remove…','remove',s.id,'quiet'));
  aside.append(controls);
  if(last)aside.append(el('h3','','Attempts'));
  for(const [i,a] of [...s.attempts].reverse().entries()){
    const box=el('div','attempt-row');
    box.append(el('strong','',String(s.attempts.length-i)+' · '+(a.terminalName&&a.state==='running'?'Terminal open':words[a.state])),el('div','muted',new Date(a.time).toLocaleString()));
    if(a.terminalName)box.append(el('strong','terminal-name',a.terminalName),el('div','muted',a.folder),el('div','muted',a.head?'Launch HEAD · '+a.head:'No pinned Git commit'));
    if(a.assignment&&(a.assignment!==s.name||a.requirement!==s.check))
      box.append(el('p','',a.assignment+' · '+a.requirement));
    if(a.note)box.append(el('p','',a.note));
    if(a.proof)box.append(el('div','proof',a.proof));
    aside.append(box);
  }
  return aside;
}
function render(focus){
  const scroll=window.scrollY;
  const key=focus||document.activeElement?.dataset.key;
  root.replaceChildren();
  if(model.error){root.append(el('h1','','Workflows'),el('p','warning',model.error));return;}
  const plan=model.plan;
  const heading=el('div','bar heading-workflows');
  const owner=el('div','owner');
  owner.append(el('span','eyebrow','UCLI  /  WORKFLOWS'),el('div','muted',model.path));
  const global=el('div','actions');
  global.append(act('Worktrees…','worktrees'),act('New workflow…','new'));
  global.append(act('Patch review…','patches'));
  if(plan)global.append(act('Parallel review…','reviews'));
  heading.append(owner,global);root.append(heading);
  const status=el('div',model.notice?'warning':'muted',model.notice||(model.busy?'Working…':''));
  status.setAttribute('role','status');root.append(status);
  if(!plan){
    const intro=el('section','intro');
    intro.append(el('h1','','Plan parallel work'),el('p','','Start two independent reviews, verify their findings and compare the results. Or create a workflow from a blank plan.'),
      act('Parallel agent review…','reviews',undefined,'primary'),
      el('p','muted','Choose each checkout and launcher separately. You enter the prompts in the native terminals. UCLI tracks your evidence locally.'),
      act('Start from a review plan…','sample'),
      el('p','muted','Use editable drafts and manual checks for a change and its release notes.'));
    root.append(intro);return;
  }
  const label=el('label','plan-select','Workflow');
  const select=el('select');select.dataset.key='plans';
  for(const p of model.plans){
    const option=el('option','',p.name);
    option.value=p.id;option.selected=p.id===plan.id;select.append(option);
  }
  select.disabled=model.busy;
  select.addEventListener('change',()=>send('switch',select.value));
  label.append(select);
  const planBar=el('div','bar');
  const tools=el('div','actions');
  tools.append(act('Copy as new run…','copy'),act('Delete…','delete',undefined,'quiet'));
  planBar.append(label,tools);root.append(planBar);
  const summaryBox=el('div','toolbar');
  summaryBox.append(el('strong','',summary(plan)));
  const actions=el('div','actions');
  actions.append(act('Add step…','add',undefined,'primary'));
  if(plan.steps.some(s=>(s.command||s.native)&&s.status==='ready')&&!plan.paused&&plan.slots)
    actions.append(act('Start ready tasks…','batch'));
  actions.append(act('Limit · '+plan.limit,'limit'),act(plan.paused?'Resume':'Pause','pause'));
  summaryBox.append(actions);
  if(plan.paused)summaryBox.append(el('p','','New starts paused. Existing jobs keep running.'));
  root.append(summaryBox);
  if(!plan.steps.length)root.append(el('p','','Add a first step. Steps without dependencies can start together.'));
  else{
    if(!resolve(local.selected))local.selected=plan.steps[0].id;
    const layout=el('div','layout');
    layout.append(overview(plan),details(plan,resolve(local.selected)));
    root.append(layout);
  }
  if(key)[...root.querySelectorAll('[data-key]')].find(n=>n.dataset.key===key)?.focus({preventScroll:true});
  window.scrollTo(0,scroll);
}
window.addEventListener('message',e=>{
  model=e.data;
  pending=model.busy;
  render();
});
vscode.postMessage({action:'ready'});
