'use strict';

const {origins,limits,effortName}=require('./models-defaults');
const {observed}=require('./models-routing');
const path=require('node:path');

const fingerprint=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const localPath=value=>typeof value==='string'&&path.isAbsolute(value)&&!/^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(value);
const tag=route=>route.profile.label+' · '+route.digest.slice(0,10);

// Validate the saved binding before offering to run a connection check. The
// native verifier separately resolves and hashes the binary and checks login.
function invalidBinding(route){
  const p=route.profile;
  if(!fingerprint(route.digest))return 'The saved account fingerprint is missing or invalid.';
  if(typeof route.version!=='string'||!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(route.version))
    return 'The saved native application version is missing or invalid.';
  if(p?.provider!==route.provider)return 'The saved profile belongs to a different provider.';
  if(typeof p.label!=='string'||!/^[\p{L}\p{N} _.-]{1,48}$/u.test(p.label)||!p.label.trim())
    return 'The saved account label is missing or invalid.';
  if(!localPath(p.exe))return 'The saved executable path is missing or invalid.';
  if(!localPath(p.home))return 'The saved profile path is missing or invalid.';
  if(!fingerprint(p.signature))return 'The saved application signature is missing or invalid.';
}

async function switchAccount({ui,id,state,ensure,allowed,verify,save,connect}){
  ensure(id);
  const original=state(id);
  const snapshot=JSON.stringify(original);
  const {route,presets}=original;
  const provider=route?.provider;
  const title='Switch account';
  const open='Open model picker…';
  function current(){
    ensure(id);
    if(state(id)!==original||JSON.stringify(original)!==snapshot)
      throw Error('Selection, presets or project permissions changed. Choose the account again.');
  }
  function check(){
    current();
    if(!allowed(id,provider))throw Error('Project model permissions block this provider.');
  }
  async function explain(detail){
    if(await ui.showInformationMessage(title,{modal:true,detail},open)!==open)return;
    current();
    return connect();
  }
  if(!route)return explain('Select a native model first. Save each signed-in connection as a project preset.');
  if(provider==='anthropic')return explain('Anthropic API uses one paid key per project in this window. Enter another key in the model picker to replace it.');
  if(!provider||provider==='ollama')return explain('Local Ollama models use no account. Choose a native provider in the model picker.');
  if(provider!=='codex'&&provider!=='claude')return explain('Account switching is unavailable for this provider. Choose a supported connection in the model picker.');
  if(!allowed(id,provider))return explain('Project model permissions block this provider. Review permissions in the model picker.');
  if(provider==='claude')return explain('Claude Code can verify login but cannot confirm the exact model and effort before a request. In the model picker, choose Claude Code, select the signed-in profile and enter the model ID and effort again.');
  const reason=invalidBinding(route);
  if(reason)return explain(reason+' Reconnect in the model picker.');
  if(typeof route.name!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}$/.test(route.name))
    return explain('Choose a valid Codex model before switching accounts.');
  if(route.effort!=null&&(typeof route.effort!=='string'||!/^[a-z]{1,15}$/.test(route.effort)))
    return explain('Choose a valid Codex effort before switching accounts.');
  if(!limits.includes(route.limit))return explain('The saved output limit is invalid. Review the project selection first.');

  const rows=[];
  for(const preset of presets){
    const target=preset.route;
    if(target.provider!==provider||target.digest===route.digest)continue;
    const issue=invalidBinding(target);
    rows.push(issue?{label:'Unavailable · '+preset.title,detail:issue,issue}:
      {label:tag(target),description:'Preset · '+preset.title,detail:target.profile.home,target});
  }
  if(!rows.length)return explain('No other Codex account is saved for this project. In the model picker, choose Codex, select another signed-in profile and save it as a project preset.');
  const keep=route.name+' · effort '+effortName(route.effort);
  const more={label:open,description:'Select another connection or change model settings'};
  const choice=await ui.showQuickPick([...rows,more],{title:title+' · Codex',
    placeHolder:'Current · '+tag(route)+' · Keep '+keep});
  if(!choice)return;
  current();
  if(choice===more)return connect();
  if(!rows.includes(choice))throw Error('Choose a saved account from this project.');
  if(choice.issue)return explain(choice.issue+' Reconnect in the model picker.');
  check();

  // A preset supplies only the destination account. Do not copy its model,
  // settings, permissions, cached quota or any session-specific fields.
  const {digest,version,profile}=choice.target;
  const {label,exe,home,signature}=profile;
  const candidate={provider,digest,version,profile:{provider,label,exe,home,signature},
    name:route.name,effort:route.effort??null,limit:route.limit,
    origins:origins(route),source:'manual · account switch'};
  const button='Verify and switch';
  const detail=[
    'Current · '+tag(route),'New · '+tag(candidate)+' · Codex '+version,
    exe,home,'Keep '+keep+'. The saved limit of '+route.limit+' tokens stays unchanged. Native requests have no enforced output cap.',
    'The next step checks the selected profile and model. Codex may contact its provider. Subscription overages can apply on future sends.',
    'Only this project selection changes. Existing attempts stay with their account. Nothing is submitted.'
  ].join('\n\n');
  if(await ui.showWarningMessage('Switch Codex account?',{modal:true,detail},button)!==button)return;
  check();
  const info=await verify(id,candidate);
  check();
  if(info?.account!==digest)throw Error('Codex did not confirm the saved account identity.');
  if(info.version!==version)throw Error('Codex did not confirm the saved application version.');
  const model=Array.isArray(info.items)&&info.items.find(m=>m?.name===candidate.name);
  if(!model)throw Error('This account did not report the selected Codex model.');
  if(!Array.isArray(model.efforts)||candidate.effort!=null&&!model.efforts.includes(candidate.effort))
    throw Error('This account did not confirm the selected effort for this Codex model.');
  if(info.blocked||info.quota?.blocked)throw Error('This Codex account reports a usage limit. Wait for reset or choose another account.');
  await save(id,{route:observed({...candidate,plan:info.plan,efforts:model.efforts},info)});
}

module.exports={switchAccount};
