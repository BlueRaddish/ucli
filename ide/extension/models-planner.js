'use strict';

const {compare,observed,pool} = require('./models-routing');
const ollama = require('./models-ollama');

const tasks = [
  {label:'Quick answer',id:'quick',effort:'low',limit:512},
  {label:'Explain or draft',id:'balanced',effort:'medium',limit:2048},
  {label:'Review or reason through code',id:'deep',effort:'high',limit:4096}
];
const effortLabel = effort => effort == null ? 'default' : String(effort);
const supports = (route,value) => value == null || route.effort === value ||
  (Array.isArray(route.efforts) && route.efforts.includes(value));

function rank(state,policy,waiting=()=>false,now=Date.now()) {
  const {task,limit,keep}=policy;
  const seen=new Set();
  const candidates=compare(state,now,policy.reason).map(entry=>{
    const {route,remaining,latest}=entry;
    const local=!route.provider;
    let reject;
    if (policy.tools) reject='Tool execution unavailable · use a reviewed agent terminal';
    else if (state.policy==='local' && !local) reject='Blocked by local-only project permissions';
    else if (route.provider === 'anthropic') reject='Paid API excluded';
    else if (!local && route.provider !== 'codex') reject='Unverified capacity or effort';
    else if (!local && limit) reject='Native output has no enforceable token cap';
    else if (!local && waiting(route)) reject='Account paused until reset';
    else if (!local && !remaining) reject=entry.detail;
    const target=keep ? state.route?.effort ?? null : task.effort;
    const effort=supports(route,target) ? target :
      !keep && supports(route,task.id!=='quick') ? task.id!=='quick' : route.effort ?? null;
    if (!reject && keep && effort!==target) reject='Incompatible with your effort pin';
    const cap=local ? Math.min(limit || task.limit,route.limit) : null;
    const key=JSON.stringify([route.provider,route.digest,route.name,effort,cap]);
    if (!reject && seen.has(key)) reject='Same model, account, effort and cap';
    if (!reject) seen.add(key);
    const fit=effort===target ? 3 : typeof effort==='boolean' && effort===(task.id!=='quick') ? 2 : 1;
    // Personal evidence is scoped to this plan. It cannot make a blocked
    // route eligible or silently discard a compatible pinned effort.
    const trusted=!!policy.preferred && policy.preferred.name===route.name &&
      policy.preferred.digest===route.digest && policy.preferred.provider===route.provider;
    const score=fit*1000+(trusted ? 200 : 0)+(local ? 110 : remaining || 0)+(entry.current?0.5:0);
    const detail=reject || [
      trusted ? 'Your quality preference' : null,
      keep ? 'Keeps your effort' : fit===3 ? 'Matches task effort' : fit===2 ? 'Thinking toggle' : 'Uses saved effort',
      local ? 'Local · '+cap+' tokens max · capacity unknown' : remaining+'% left · uncapped',
      entry.resetAt ? 'Reset '+new Date(entry.resetAt).toLocaleString() : null,
      local && route.context ? 'Last context '+route.context : null
    ].filter(Boolean).join(' · ');
    const proposal={...(local ? route : observed(route,latest || route)),effort,limit:cap || route.limit};
    return {...entry,proposal,fit,cap,score,reject,detail,trusted};
  });
  return candidates.sort((a,b)=>Number(!!a.reject)-Number(!!b.reject) || b.score-a.score ||
    (a.resetAt || Number.MAX_SAFE_INTEGER)-(b.resetAt || Number.MAX_SAFE_INTEGER));
}

// Give the adviser only opaque options and user-approved task text. Never let
// generated text construct a provider, endpoint, permission, model or budget.
function advicePrompt(rows,task,summary) {
  const options=rows.filter(r=>!r.reject).slice(0,6).map((r,index)=>({
    id:'ABCDEF'[index],effort:effortLabel(r.proposal.effort),output:r.cap || 'uncapped',
    route:r.cap?'local':'subscription',remaining:r.remaining ?? null
  }));
  const text=['Choose one read-only text route. Reply with only its single capital letter.',
    'Match effort and output length to the task. Prefer local when equally suitable.',
    JSON.stringify({task:task.id,summary,options})].join('\n');
  if (!options.length || Buffer.byteLength(text)>2048) throw new Error('Local advice input is unavailable or exceeds 2 KiB.');
  return text;
}

function readVote(answer,rows) {
  const vote=answer.trim();
  if (!/^[A-F]$/.test(vote)) throw new Error('Invalid local recommendation. No selection changed.');
  const row=rows.filter(r=>!r.reject)['ABCDEF'.indexOf(vote)];
  if (!row) throw new Error('Local choice was outside the eligible list. No selection changed.');
  return row;
}

async function advise({id,ui,context,ensure,verify,rows,task,progress}) {
  const options=rows.filter(r=>!r.route.provider && !r.reject);
  if (!options.length) throw new Error('Select or save a compatible local Ollama model first.');
  const chosen=await ui.showQuickPick(options.map(row=>({label:row.route.name,description:row.title,row})),
    {title:'Local adviser · Ollama only',placeHolder:'Use one pinned local model for one short routing request'});
  if (!chosen) return;
  const planner={...chosen.row.route,effort:null};
  const requestLimit=32;
  const summary=await ui.showInputBox({title:'Describe the task for the local adviser',
    prompt:'Up to 240 characters. No automatic draft, files, account labels or credentials.',
    validateInput:v=>v.length>240 || !v.trim() || /[\p{C}]/u.test(v) ? 'Use 1–240 printable characters.' : undefined});
  if (!summary || summary.length>240 || /[\p{C}]/u.test(summary)) return;
  ensure(id);
  const content=advicePrompt(rows,task,summary);
  const key='ucli.ide.models.adviser.v1.'+id;
  const previous=context.workspaceState.get(key);
  const action='Ask locally once';
  const approved=await ui.showWarningMessage('Review the local routing request',{modal:true,detail:[
    previous?.state==='unknown' ? 'A previous local request has an unknown outcome. This starts a separate request.' : '',
    planner.name+' · '+planner.digest,ollama.endpoint,
    '32 output tokens maximum · 45 seconds · text only · no tools or retries. Local service logs may retain text.',
    content
  ].filter(Boolean).join('\n\n')},action);
  if (approved!==action) return;
  ensure(id);
  return progress(async signal=>{
    const info=await verify(id,planner,signal);
    ensure(id);
    signal.throwIfAborted();
    const receipt={at:Date.now(),name:planner.name,limit:requestLimit,state:'unknown'};
    await context.workspaceState.update(key,receipt);
    ensure(id);
    signal.throwIfAborted();
    let answer='';
    const usage=await ollama.stream({...planner,limit:requestLimit},[{role:'user',content}],signal,async text=>{
      answer+=text;
      if (answer.length>128) throw new Error('Local recommendation exceeded its response limit.');
    });
    await context.workspaceState.update(key,{...receipt,version:info.version,state:'finished',usage});
    ensure(id);
    signal.throwIfAborted();
    if (usage.reason!=='stop' || usage.output>requestLimit) throw new Error('Local recommendation was incomplete.');
    return readVote(answer,rows);
  });
}

async function plan(deps) {
  const {ui,ensure,id,state,waiting,save,verify,describe,display,accountTag}=deps;
  const original=state(id);
  const current=original.route;
  if (!current && !original.presets.length) return ui.showInformationMessage('Select or save a model first.');
  const task=await ui.showQuickPick([
    ...tasks.map(t=>({...t,description:'Prefer '+t.effort+' effort'})),
    {label:'This task needs tools…',description:'Check availability before planning',tools:true}
  ],{title:'Plan model and effort',placeHolder:'Quality is unmeasured. You can favor a known model in review.'});
  if (!task) return;
  ensure(id);
  if(task.tools){
    const blocked=rank(original,{task:tasks[0],tools:true,limit:512,keep:false});
    await ui.showQuickPick(blocked.map(row=>({label:row.title+' · '+row.route.name,detail:row.reject})),
      {title:'No compatible tool route',placeHolder:'No changes. Use a reviewed terminal for tool execution.'});
    return;
  }
  const budgets=[512,2048,4096,8192].sort((a,b)=>Number(b===task.limit)-Number(a===task.limit));
  const choices=budgets.map(limit=>({limit,label:'Local only · up to '+limit+' tokens',
    description:'Keep any lower preset cap'}));
  if(deps.allowed(id,'codex'))choices.push({label:'Allow local and Codex subscription',limit:null,
    description:'No native output cap · overages possible · excludes paid APIs'});
  const budget=await ui.showQuickPick(choices,
    {title:'Response budget',placeHolder:'A generation cap limits output, not input or total resource use'});
  if (!budget) return;
  const preference=current ? await ui.showQuickPick([
    {label:'Keep my effort · '+effortLabel(current.effort),keep:true},
    {label:'Suggest effort for this task',description:'Prefer '+task.effort,keep:false}
  ],{title:'Effort override'}) : {keep:false};
  if (!preference) return;
  ensure(id);
  const policy={task,limit:budget.limit,keep:preference.keep,reason:deps.reason};
  const evaluate=()=>rank(original,policy,r=>waiting(id,r));
  let rows,picked;
  for(;;){
    ensure(id);
    if(state(id)!==original)throw new Error('The project selection changed. Plan again.');
    rows=evaluate();
    const eligible=rows.filter(r=>!r.reject);
    const options=rows.map(row=>({
      label:(row===eligible[0]?'Suggested · ':row.reject?'Excluded · ':'')+row.title+' · '+row.route.name,
      description:[display(row.route),row.route.provider?accountTag(row.route):'',effortLabel(row.proposal.effort)].filter(Boolean).join(' · '),
      detail:row.detail,row
    }));
    if(eligible.length)options.push({label:'Quality preference…',quality:true,
      description:policy.preferred?policy.preferred.name:'Optional · for this plan only',
      detail:'Prefer a model that has worked well for you when effort fits equally well.'});
    if(eligible.some(row=>!row.route.provider) && eligible.length>1)
      options.push({label:'Ask a local model…',description:'Optional · one reviewed Ollama request · up to six options',advice:true});
    picked=await ui.showQuickPick(options,{title:'Review saved routes · '+task.label,
      placeHolder:'Effort fit, your preference, cost, remaining quota and reset · text only'});
    if(!picked)return;
    if(!picked.quality)break;
    const choice=await ui.showQuickPick([
      {label:'No quality preference'},
      ...eligible.map(row=>({label:row.route.name,description:row.title,detail:row.detail,route:row.route}))
    ],{title:'Quality preference · '+task.label,placeHolder:'Your own past results only. No benchmark or model request.'});
    if(choice)policy.preferred=choice.route;
  }
  const selected=picked.advice ? await advise({...deps,rows,task}) : picked.row;
  if (!selected || selected.reject) return;
  ensure(id);
  const target=selected.proposal;
  const action='Verify and pin';
  const details=[picked.advice?'Local adviser suggestion':'Manual review · '+task.label,
    current?'Current · '+display(current)+' · '+describe(current):'No active pin',
    'Proposed · '+display(target)+' · '+describe(target),selected.detail,
    'Text only · no tool execution. Quality is unmeasured.'+
      (policy.preferred?' Your preference for this plan is '+policy.preferred.name+'.':''),
    target.provider ? accountTag(target)+' · '+target.profile.home+'\nSubscription overages may apply. No enforceable output cap.' :
      'Local weights · '+target.digest,
    'The original presets stay unchanged. Verification checks this connection. Your draft needs its own send confirmation.'];
  if (await ui.showWarningMessage('Change the project selection?',{modal:true,detail:details.join('\n\n')},action)!==action) return;
  const recheck=()=>{
    ensure(id);
    if (state(id)!==original || !evaluate().some(row=>row.route===selected.route && !row.reject))
      throw new Error('The proposed route expired or changed. Review again.');
  };
  recheck();
  const info=await verify(id,target);
  recheck();
  const checked=target.provider ? observed(target,info) : {...target,efforts:info.efforts,context:info.context};
  if (target.provider && !compare({route:checked,presets:[]},Date.now(),deps.reason)[0].remaining) {
    const update = route=>pool(route)===pool(target) ? observed(route,info) : route;
    await save(id,{route:update(current),presets:original.presets.map(p=>({...p,route:update(p.route)}))});
    throw new Error('Current usage is blocked or unknown. Check account usage before planning again.');
  }
  await save(id,{route:{...checked,origins:undefined,source:(picked.advice?'local adviser':'task plan')+' · '+task.id+' · '+selected.title}});
}

module.exports={plan,rank,advicePrompt,readVote,tasks};
