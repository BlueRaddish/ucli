'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const vscode = require('vscode');
const {identify,hash,samePath} = require('./models-process');
const codex = require('./models-codex');
const claude = require('./models-claude');
const api = require('./models-paid');
const {observed} = require('./models-routing');
const labels = {codex:'Codex',claude:'Claude Code',anthropic:'Anthropic API'};
const ui = vscode.window;
const native = provider => provider === 'codex' || provider === 'claude';
const pinned = route => Object.hasOwn(labels,route?.provider);
const accountTag = route => route.profile.label + ' · ' + route.digest.slice(0,10);
const display = route => labels[route?.provider] || 'Ollama';
const permission = route => route.provider === 'codex' ?
  'Codex read-only · no approvals · shell disabled' :
  route.provider === 'claude' ? 'Restricted · no tools' : 'Text only · direct API billing';

function assertBinding(route,info) {
  if (route.digest !== info.account || route.version !== info.version)
    throw new Error('The account or provider version changed. Select and review a new account pin.');
  const model = info.items.find(m=>m.name === route.name);
  if (route.provider === 'claude') {
    if (!claude.validModel(route.name) || (route.effort != null && !claude.efforts.includes(route.effort)))
      throw new Error('Choose a supported Claude model and effort.');
  } else if (!model || (route.effort != null && !model.efforts.includes(route.effort)))
    throw new Error('Model or effort is no longer available. Choose another route explicitly.');
}

function createProviders(context,{ensure,project,refresh,observe=()=>{}}) {
  const keys = new Map();
  context.subscriptions.push({dispose(){ keys.clear(); }});
  const roots = () => (vscode.workspace.workspaceFolders || []).map(f=>f.uri.fsPath);
  function usable(id,route) {
    return route?.provider !== 'anthropic' || keys.get(id)?.fingerprint === route.digest;
  }
  async function directory(id,profile) {
    ensure(id);
    const folder = path.join(context.globalStorageUri.fsPath,'inference',
      hash(JSON.stringify([project().path,id,profile.provider,profile.home])).slice(0,32));
    await fs.mkdir(folder,{recursive:true,mode:0o700});
    if (!samePath(folder,await fs.realpath(folder))) throw new Error('Unexpected model working directory link.');
    return folder;
  }
  async function withProfile(id,profile,handler,turn=false,signal=AbortSignal.timeout(60000),candidate) {
    ensure(id);
    const update=values=>observe(id,profile.provider,values);
    update({check:'checking'});
    let connected=false;
    const deliver=(info,client)=>{
      ensure(id);
      connected=true;
      update({check:'passed',version:info.version,items:info.items,identity:info.account,
        application:profile.provider==='anthropic'?'not applicable':'responded'});
      return handler(info,client);
    };
    try{return await openProfile(id,profile,deliver,turn,signal,candidate,update);}
    catch(error){
      if(!connected)update({check:signal.aborted?'cancelled':'failed'});
      throw error;
    }
  }
  async function openProfile(id,profile,handler,turn,signal,candidate,update) {
    ensure(id);
    if (profile.provider === 'anthropic') {
      const key = candidate||keys.get(id)?.value;
      if (!key) throw new Error('Enter your API key in this window first.');
      const info = await api.check(key,signal);
      ensure(id);
      return handler(info,{key});
    }
    const check = await identify(profile.provider,profile.exe,profile.home,roots());
    update({application:'located'});
    if (profile.signature !== check.signature || !samePath(check.exe,profile.exe) || !samePath(check.home,profile.home))
      throw new Error('Native application changed. Select the binary and profile again.');
    const cwd = await directory(id,profile);
    ensure(id);
    const version=version=>update({application:'responded',version});
    if (profile.provider === 'codex') return codex.withCodex(profile,cwd,signal,
      (info,rpc)=>handler(info,{cwd,rpc}),turn,version);
    return handler(await claude.check(profile,cwd,signal,version),{cwd});
  }

  async function approveCheck(id,profile,candidate) {
    ensure(id);
    const paid = profile.provider === 'anthropic';
    const details = paid ?
      'Send the API key to api.anthropic.com to list available models. Text generation is separately billed and always requires confirmation.' :
      [profile.exe,profile.home,'Executable SHA-256 · ' + profile.signature,
        'Run the selected native client for account, version and available capability checks. It can contact its provider and use its own stored login. No prompt is sent. Only proceed if you trust the application and profile.'].join('\n\n');
    if (await ui.showWarningMessage('Check ' + labels[profile.provider] + '?',{modal:true,detail:details},'Check connection') !== 'Check connection') return;
    ensure(id);
    return withProfile(id,profile,info=>info,false,undefined,candidate);
  }

  async function chooseProfile(id,provider,existing,stageKey) {
    ensure(id);
    if (existing) return existing;
    const label = (await ui.showInputBox({title:'Label this ' + labels[provider] + ' connection',
      placeHolder:'Personal or Work · avoid email addresses or credentials',
      validateInput:v=>/^[\p{L}\p{N} _.-]{1,48}$/u.test(v.trim()) ? undefined : 'Enter a short label with letters or numbers.'}))?.trim();
    if (!label) return;
    if (provider === 'anthropic') {
      const key = await ui.showInputBox({title:'Anthropic API · separate paid account',password:true,
        prompt:'Stored only in this window until cleared or closed. No automatic fallback.',
        validateInput:v=>/^sk-ant-[\w-]{10,400}$/.test(v) ? undefined : 'Enter an Anthropic API key.'});
      if (!key) return;
      ensure(id);
      stageKey(key);
      return {provider,label};
    }
    const files = await ui.showOpenDialog({title:'Choose trusted ' + provider + ' executable · no shell scripts',
      canSelectMany:false,canSelectFiles:true,canSelectFolders:false,openLabel:'Select application'});
    if (files?.[0]?.scheme !== 'file') return;
    const home = path.join(os.homedir(),'.' + provider);
    const option = await ui.showQuickPick([
      {label:'Default profile',description:home,home},
      {label:'Choose a separate profile folder…',description:provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'}
    ],{title:'Use an existing signed-in profile · ' + label});
    if (!option) return;
    let folder = option.home;
    if (!folder) {
      const picked = await ui.showOpenDialog({title:'Choose existing ' + labels[provider] + ' profile',
        canSelectFolders:true,canSelectFiles:false,canSelectMany:false});
      if (picked?.[0]?.scheme !== 'file') return;
      folder = picked[0].fsPath;
    }
    ensure(id);
    return {label,...await identify(provider,files[0].fsPath,folder,roots())};
  }

  async function choose(id,provider,previous,reuse,save) {
    // Never put the proposed key on the profile that goes into workspace state.
    let candidate;
    const profile = await chooseProfile(id,provider,reuse ? previous.profile : undefined,key=>{candidate=key;});
    if (!profile) return;
    const info = await approveCheck(id,profile,candidate);
    if (!info) return;
    ensure(id);
    if (reuse && (info.account !== previous.digest || info.version !== previous.version)) {
      observe(id,provider,{check:'mismatch',items:[]});
      throw new Error('The account or application changed. Choose a new connection to review it first.');
    }
    const sameProvider = previous?.provider === provider;
    const title = labels[provider] + ' · ' + profile.label + ' · ' + info.plan + ' · ' + info.account.slice(0,10);
    let item;
    if (reuse === 'effort') {
      item = provider === 'claude' ? {name:previous.name,efforts:claude.efforts} :
        info.items.find(entry=>entry.name === previous.name);
      if (!item) throw new Error('The pinned model is unavailable. Change the model before setting effort.');
    } else if (provider === 'claude') {
      const name = await ui.showInputBox({title,
        prompt:'Exact Claude model ID. This client has no verified catalog. Availability is checked by the provider on request.',
        value:sameProvider ? previous.name : '',placeHolder:'claude-…',
        validateInput:v=>claude.validModel(v) ? undefined : 'Use an exact lowercase model ID beginning with claude-.'});
      if (!name) return;
      item = {name,efforts:claude.efforts};
    } else {
      const sorted = info.items.slice().sort((a,b)=>Number(b.name === previous?.name)-Number(a.name === previous?.name));
      const choice = await ui.showQuickPick(sorted.map(m=>({label:m.name,item:m,
        description:m.name === previous?.name ? 'Prior selection' : '',
        detail:m.efforts.length ? 'Effort · ' + m.efforts.join(', ') : 'Provider default effort'})),
        {title,placeHolder:'Choose a model · ' + info.usage.replace(/\n/g,' · ')});
      if (!choice) return;
      item = choice.item;
    }
    const prior = previous?.effort;
    const compatible = prior == null || item.efforts.includes(prior);
    let effort = null;
    if (reuse === 'model' && compatible) {
      effort = prior ?? null;
    } else if (item.efforts.length) {
      const choices = [null,...item.efforts].map(e=>({label:e ?? 'Provider default',effort:e,
        description:e === prior ? 'Previous effort' : ''}));
      choices.sort((a,b)=>Number(b.effort === prior)-Number(a.effort === prior));
      const choice = await ui.showQuickPick(choices,{title:'Effort · ' + item.name,
        placeHolder:!compatible ? 'Previous effort is unavailable. Choose a replacement or cancel to keep your pin.' :
          provider === 'claude' ? 'Support depends on the model and subscription.' : 'Choose a reported effort level'});
      if (!choice) return;
      effort = choice.effort;
    } else if (!compatible) {
      const action = 'Use provider default';
      if (await ui.showWarningMessage('This model does not advertise your previous effort.',{
        modal:true,detail:item.name + ' · cancel to keep your current model and effort.'
      },action) !== action) return;
    } else if (reuse === 'effort') {
      return ui.showInformationMessage('The selected model reports only the provider default effort.');
    }
    ensure(id);
    await save(observed({provider,profile,name:item.name,effort,efforts:item.efforts,limit:previous?.limit || 2048,digest:info.account,
      version:info.version,plan:info.plan,source:'manual'},info));
    if (candidate) keys.set(id,{value:candidate,fingerprint:hash(candidate)});
  }

  function review(route,reason) {
    const apiRoute = route.provider === 'anthropic';
    return [
      display(route) + ' · ' + accountTag(route) + ' · ' + route.plan,
      apiRoute ? 'api.anthropic.com · paid API · token charges apply' :
        [route.profile.exe,route.profile.home,'Read-only request in a separate UCLI working folder. The native client can apply its own instructions, retain session data and consume your subscription or overage allowance.'].join('\n'),
      permission(route) + ' · no fallback',
      'Last check · ' + new Date(route.checkedAt).toLocaleString() + ' · ' + (reason||route.usage),
      'The account and route will be checked again before submission.'
    ];
  }

  async function verify(id,route) {
    if (route.profile?.provider !== route.provider) throw new Error('Connection identity mismatch.');
    const result = await approveCheck(id,route.profile);
    if (!result) throw new Error('Connection check cancelled.');
    ensure(id);
    try{assertBinding(route,result);}
    catch(error){observe(id,route.provider,{check:'mismatch',items:[]});throw error;}
    return result;
  }

  async function send(id,route,options) {
    if (route.profile?.provider !== route.provider) throw new Error('Connection identity mismatch.');
    return withProfile(id,route.profile,async (info,{rpc,cwd,key})=>{
      try{assertBinding(route,info);}
      catch(error){observe(id,route.provider,{check:'mismatch',items:[]});throw error;}
      if (route.provider === 'codex') options.observe(info);
      if (info.blocked) throw new Error('Codex reported a usage limit. Wait for reset or choose another profile.');
      options.checkActive();
      const input = {...options,cwd,route};
      if (route.provider === 'codex') return codex.send(rpc,input);
      if (route.provider === 'claude') return claude.send(route.profile,input);
      return api.send(key,input);
    },true,options.signal);
  }
  async function outcome(id,run,pin,prompt,check) {
    const {route}=run;
    const profile=pin?.profile;
    check();
    if (!codex.canRead(run) || pin?.provider!=='codex' || profile?.provider!=='codex' ||
        pin.digest!==route.digest || pin.version!==route.version || pin.name!==route.name ||
        profile.signature!==route.profile.signature || !samePath(profile.exe,route.profile.exe) ||
        !samePath(profile.home,route.profile.home))
      throw Error('Select the original Codex model, account, application and profile to check this attempt.');
    const detail=[project().path,accountTag(pin)+' · '+pin.name+' · '+pin.version,
      profile.exe,profile.home,'Executable SHA-256 · '+profile.signature,run.sessionId+' · '+run.turnId,
      'Run this native client to check the account and read the thread history. It can contact its provider. No prompt, resume or stop request will be sent.',
      'Only the matching latest turn is inspected for display. Your retained attempt stays unchanged.'];
    const action='Check native history';
    if (await ui.showWarningMessage('Check the recorded Codex turn?',{modal:true,detail:detail.join('\n\n')},action)!==action) return;
    check();
    return withProfile(id,profile,async (info,{rpc,cwd})=>{
      check();
      assertBinding(route,info);
      return codex.readOutcome(rpc,run,cwd,prompt,check);
    });
  }

  async function inspect(id,route) {
    const result = await verify(id,route);
    await ui.showInformationMessage(display(route) + ' · ' + route.profile.label, {modal:true,detail:[
      'Profile ' + result.account.slice(0,10) + ' · ' + result.plan + ' · ' + result.version,
      permission(route), result.usage, result.items.length ? result.items.length + ' model IDs reported' :
        'Exact model support is unverified.', 'Checked ' + new Date().toLocaleString()
    ].join('\n\n')});
    return result;
  }

  return {choose,review,verify,send,inspect,outcome,usable,hasKey:id=>keys.has(id),clearKey:id=>{keys.delete(id);refresh();}};
}

module.exports = {createProviders,labels,native,pinned,accountTag,display,permission,assertBinding};
