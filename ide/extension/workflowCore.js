'use strict';
const {randomUUID}=require('node:crypto');
const ports=require('./workflowPorts');
const kinds={manual:'Manual check',command:'Project command',handoff:'Agent draft',native:'Review terminal'};
const reviewLaunchers={codex:'Codex',claude:'Claude Code',agy:'Antigravity',shell:'Manual project shell'};
const MAX_STEPS=40, MAX_PLANS=24, MAX_TRIES=5;
const execution=randomUUID();
const key=p=>'ucli.workflows.v1.'+p.id;
const item=(plan,id)=>plan.steps.find(s=>s.id===id);
const latest=s=>s.attempts.at(-1);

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
         s.attempts.length>MAX_TRIES||(s.launcher!==undefined&&(s.kind!=='native'||!Object.hasOwn(reviewLaunchers,s.launcher)))||
         (s.kind==='command'&&!/^[a-f0-9]{64}$/.test(s.commandId))||
         s.attempts.some(a=>!['starting','running','review','unknown','failed','skipped','verified'].includes(a.state)))
        throw new Error('Unsupported workflow step. The saved plan has been kept.');
    }
    layers(plan);
    for(const s of plan.steps){
      ports.validateSpec(s);
      const a=latest(s);
      if(a?.state==='verified'&&(!a.proof?.trim()||s.after.some(id=>latest(item(plan,id))?.state!=='verified')))
        throw new Error('A verified step is missing required evidence.');
    }
  }
  return data;
}
function status(plan,s){
  const a=latest(s);
  if(a&&!['failed','skipped'].includes(a.state))return a.state;
  if(s.after.some(id=>latest(item(plan,id))?.state!=='verified'))return 'blocked';
  if(a)return a.state;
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
function reviewTemplate(){
  const logic=newStep('Behavior review','native',[],'Identify the reviewed commit, expected behavior and any incorrect outcomes.');
  const tests=newStep('Regression review','native',[],'Record the test command, result and remaining coverage gaps.');
  const decision=newStep('Compare review findings','manual',[logic.id,tests.id],
    'Verify both reviewers inspected the intended change. Record the release decision and follow-up actions.');
  return [logic,tests,decision];
}
function patchTemplate(){
  const goal=newStep('Define the change','manual',[],'Record the shared base commit, scope and acceptance criteria.');
  const code=newStep('Implementation patch','native',[goal.id],'Record the implementation branch, commit and checks.');
  const tests=newStep('Test patch','native',[goal.id],'Record the independent test branch, commit and results.');
  const reviewer=newStep('Review both patches','handoff',[code.id,tests.id],'Attach the two committed patches and record reviewer findings and open questions.');
  const release=newStep('Verify the combined change','manual',[reviewer.id],'Record the combined test result and release decision.');
  const delivery=newStep('Prepare delivery','handoff',[release.id],'Verify the final draft and record the delivery receipt separately.');
  return [goal,code,tests,reviewer,release,delivery];
}
function copySteps(plan){
  const ids=new Map(plan.steps.map(s=>[s.id,randomUUID()]));
  return plan.steps.map(s=>({...s,id:ids.get(s.id),after:s.after.map(id=>ids.get(id)),attempts:[],
    ...(s.spec?{spec:ports.copySpec(s,ids)}:{})}));
}
function recordEvidence(plan,s,success,proof,fileEvidence=false){
  if(![true,false,'skipped'].includes(success))throw new Error('Choose a verified, failed or skipped result.');
  const a=latest(s);
  if(item(plan,s.id)!==s||a?.state!=='review'||s.after.some(id=>latest(item(plan,id))?.state!=='verified'))
    throw new Error('Check prerequisite evidence and the current attempt first.');
  if(typeof proof!=='string'||!proof.trim()||proof.length>800||/[\p{Cc}\p{Cf}]/u.test(proof))
    throw new Error('Use 1–800 visible characters for evidence.');
  const output=ports.spec(s).output;
  if(success===true&&(output.type==='artifact'&&!fileEvidence||!ports.typed(output.type,proof.trim())))
    throw new Error('Expected '+ports.types[output.type]+' for '+output.name+'.');
  a.state=success==='skipped'?'skipped':success?'verified':'failed';a.proof=proof.trim();
}
function reconcile(data,events,live=()=>true,imported=()=>false){
  let changed=false;
  for(const plan of data.plans)for(const step of plan.steps){
    const a=latest(step);
    if(!a||!['starting','running','unknown'].includes(a.state))continue;
    if(step.kind==='handoff'&&a.delivery&&imported(a.delivery)){
      a.state='review';a.appended=true;a.note='A local draft receipt was recovered. Check the result before accepting.';
      changed=true;
      continue;
    }
    if(step.kind==='native'&&a.state==='running'&&!live(a)){
      a.state='unknown';a.note='The original terminal is unavailable. Check the result before retrying.';
      changed=true;
      continue;
    }
    const event=step.kind==='command'&&a.turnId&&a.paneId&&events.find(e=>e.projectId===data.project&&e.source==='Project command'&&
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
module.exports={kinds,reviewLaunchers,MAX_STEPS,MAX_PLANS,MAX_TRIES,execution,key,item,latest,layers,validate,status,available,newStep,template,reviewTemplate,patchTemplate,copySteps,recordEvidence,reconcile};
