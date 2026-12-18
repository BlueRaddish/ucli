'use strict';

const {switchAccount}=require('./models-account');
const {compatible,fits,limits,settings}=require('./models-defaults');
const {compare:quotaRows}=require('./models-routing');
const {resetTime}=require('./models-wait');

const compareLabel='Compare saved quotas…';
const waitLabel='Wait for reset…';
const accountLabel='Verify another account…';
const localLabel='Choose local preset…';

function localPreset({route:r,title}){
  return (r?.provider==null||r.provider==='ollama') && !r?.profile &&
    typeof title==='string' && /^[^\p{C}$]{1,60}$/u.test(title) &&
    typeof r?.name==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._/:+-]{0,179}$/.test(r.name) &&
    !/(?:^|[:./-])cloud(?:$|[:./-])/i.test(r.name) &&
    typeof r.digest==='string' && /^[a-f0-9]{64}$/i.test(r.digest) && limits.includes(r.limit) &&
    (r.effort==null||typeof r.effort==='boolean'||typeof r.effort==='string'&&/^[\w-]{1,32}$/.test(r.effort));
}

// The caller supplies the exact pin recorded after a blocked preflight.
// There is no attempt, draft, session or submission callback in this API.
async function reviewLimit({ui,id,limited,state,ensure,allowed,verify,save,waits,compare,reason,editRoute}){
  if(limited?.provider!=='codex'||limited.quota?.blocked!==true)return;
  ensure(id);
  const original=state(id);
  const snapshot=JSON.stringify(original);
  function current(){
    ensure(id);
    if(state(id)!==original||original.route!==limited||JSON.stringify(original)!==snapshot)
      throw Error('Model selection or project policy changed. Review the current settings.');
    if(!allowed(id,'codex'))throw Error('Project permissions block this Codex account.');
    const age=Date.now()-limited.checkedAt;
    if(!Number.isSafeInteger(limited.checkedAt)||age<0||age>=300000)
      throw Error('This limit report expired. Check account usage again.');
  }
  current();
  const reset=resetTime(limited);
  const locals=original.presets.filter(localPreset);
  const choices=[compareLabel];
  if(reset&&!waits.until(id,limited))choices.push(waitLabel);
  if(original.presets.some(p=>p.route.provider==='codex'&&p.route.digest!==limited.digest))choices.push(accountLabel);
  if(locals.length&&allowed(id,undefined))choices.push(localLabel);
  const usage=typeof limited.usage==='string'?limited.usage.replace(/[\p{C}]/gu,' ').slice(0,300):'';
  const action=await ui.showWarningMessage('Codex limit reached. Prompt not sent. Nothing is queued. '+usage,{},...choices);
  if(!choices.includes(action))return;

  // A non-modal warning can stay open while the user edits another project.
  // Acquire the chooser only for the selected action and recheck inside it.
  return editRoute(async lockedId=>{
    if(lockedId!==id)throw Error('Return to the original project to review this limit.');
    current();
    if(action===compareLabel)return compare();
    if(action===waitLabel){
      if(waits.until(id,limited)||resetTime(limited)!==reset)
        throw Error('The wait or reset changed. Check account usage again.');
      return waits.change(id,limited);
    }
    if(action===accountLabel)return account();
    return local();
  });

  async function account(){
    function available(route){
      current();
      if(route.provider!=='codex'||route.digest===limited.digest||waits.until(id,route))
        throw Error('Choose a different Codex account without an active wait.');
    }
    // Keep the ordinary binding and approval checks. The general model
    // picker and its paid connections are outside this recovery flow.
    const restricted={
      async showQuickPick(rows,options){
        const alternatives=rows.filter(row=>row.target?.provider==='codex'||row.issue);
        const picked=await ui.showQuickPick(alternatives,options);
        if(!alternatives.includes(picked))return;
        if(picked.target)available(picked.target);
        return picked;
      },
      async showInformationMessage(title,options){await ui.showInformationMessage(title,options);},
      showWarningMessage:(...args)=>ui.showWarningMessage(...args)
    };
    return switchAccount({ui:restricted,id,state,ensure,allowed,
      verify:async(_,candidate)=>{
        available(candidate);
        const info=await verify(id,candidate);
        available(candidate);
        if(!Number.isSafeInteger(info?.checkedAt))throw Error('Codex did not report a fresh quota reading.');
        return info;
      },
      save:(_, {route})=>{
        available(route);
        // Include aliases in the same quota pool. A newer or equally recent
        // conflicting reading cannot be displaced by this check.
        const peers=original.presets.filter(p=>p.route.provider==='codex'&&p.route.digest===route.digest);
        const rows=quotaRows({presets:[{route},...peers]});
        const target=rows.find(r=>r.route===route);
        if(!target.eligible)throw Error('No verified Codex capacity. '+target.detail);
        if(target.latest!==route)throw Error('A newer Codex quota reading is already saved. Check the account again.');
        const issue=reason(route);
        if(issue!=='')throw Error(issue||'Codex capacity is unavailable.');
        available(route);
        return save(id,{route});
      }
    });
  }

  async function local(){
    function check(){
      current();
      if(!allowed(id,undefined))throw Error('Project permissions block local models.');
    }
    check();
    const rows=locals.map(p=>({label:p.title,description:p.route.name,detail:settings(p.route),action:'local',preset:p}));
    const picked=await ui.showQuickPick(rows,{title:'Local fallback · Ollama',
      placeHolder:'Review one saved local text route. The original attempt stays on Codex.'});
    if(!rows.includes(picked))return;
    check();
    const {title,route}=picked.preset;
    const candidate={name:route.name,digest:route.digest,limit:route.limit,effort:route.effort??null};
    const detail=['Current · Codex · '+limited.name,'Local preset · '+title,
      candidate.name+' · '+settings(candidate),'Digest · '+candidate.digest,
      'Check installed weights and text support on this computer. Ollama must report cloud disabled. No tools.',
      'Only the project selection changes. No thread resumes. Review and send the draft separately.'].join('\n\n');
    const button='Verify and pin';
    if(await ui.showWarningMessage('Use this local text model?',{modal:true,detail},button)!==button)return;
    check();
    const info=await verify(id,candidate);
    check();
    if(info?.name!==candidate.name||info.digest!==candidate.digest||info.remote_model||info.remote_host)
      throw Error('The saved local model or its weights changed. Select the model again.');
    if(!Array.isArray(info.efforts)||!compatible(info,candidate.effort))
      throw Error('The local model no longer supports this effort.');
    if(!fits(info,candidate.limit))throw Error('The preset output limit exceeds the local context.');
    return save(id,{route:{...candidate,efforts:info.efforts,context:info.context,source:'preset · '+title}});
  }
}

module.exports={reviewLimit};
