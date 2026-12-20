'use strict';

const vscode = require('vscode');
const {randomUUID} = require('node:crypto');
const {reviewLimit}=require('./models-limits');
const {switchAccount} = require('./models-account');
const ollama = require('./models-ollama');
const {compare,observed,pool} = require('./models-routing');
const {plan} = require('./models-planner');
const {createWaits,resetTime} = require('./models-wait');
const {createDiagnostics,inspect}=require('./models-diagnostics');
const {createProviders,pinned,native,display,accountTag,permission} = require('./models-providers');
const {createDefaults,limits,effortName,settings,compatible,fits,origins,edit:override,provenance} = require('./models-defaults');
const ui = vscode.window;
const policies={all:'All reviewed routes',noAPI:'Subscriptions and local models',local:'Local Ollama only'};
const size = item => (item.size / 1024 ** 3).toFixed(2) + ' GiB';
const describe = route => route.name + ' · effort ' + effortName(route.effort) +
  (native(route.provider) ? ' · ' + route.profile.label : ' · ' + route.limit + ' tokens max');
const valid = route => route && typeof route.name === 'string' &&
  (!route.provider || (pinned(route) && route.profile?.provider === route.provider && typeof route.profile.label === 'string')) &&
  typeof route.digest === 'string' && limits.includes(route.limit) &&
  (route.effort == null || ['boolean','string'].includes(typeof route.effort));
const pin = (item, effort, limit, source) =>
  ({name:item.name,digest:item.digest,effort:effort ?? null,efforts:item.efforts,context:item.context,limit,source});

function createRoutes(context, {project, refresh, ensure, reason}) {
  const defaults = createDefaults(context.globalState,ui,ensure);
  const reports=createDiagnostics();
  const providers = createProviders(context,{project,refresh,ensure,observe:reports.update});
  const waits = createWaits(context,{ensure,project,refresh,ui});
  const shutdown = new AbortController();
  context.subscriptions.push({dispose(){shutdown.abort();}});
  const key = id => 'ucli.ide.models.routes.v1.' + id;
  const cache = new Map();
  let picking = false;
  function state(id) {
    if (!cache.has(id)) {
      const saved = context.workspaceState.get(key(id));
      const route = valid(saved?.route) ? saved.route : undefined;
      const presets = Array.isArray(saved?.presets) ?
        saved.presets.filter(p => typeof p?.title === 'string' && valid(p.route)).slice(0,16) : [];
      const policy=saved?.policy===undefined?'all':Object.hasOwn(policies,saved.policy)?saved.policy:'local';
      cache.set(id, {route,presets,policy});
    }
    return cache.get(id);
  }
  function current(id) { return id && state(id).route; }
  function allowed(id,provider){
    const policy=state(id).policy;
    return !provider||provider==='ollama'||policy==='all'||policy==='noAPI'&&native(provider);
  }
  function requireAllowed(id,provider){
    if(!allowed(id,provider))throw new Error('Blocked by project model permissions. Review the policy in the model picker.');
  }
  async function permissions(id){
    const prior=state(id).policy;
    const options=Object.entries(policies).map(([policy,label])=>({policy,label,
      description:policy===prior?'Current':'',detail:policy==='all'?'Allows explicitly confirmed paid API requests':
        policy==='local'?'Blocks integrated native profiles and APIs':'Blocks direct API keys. Subscription overages may apply.'}));
    const picked=await ui.showQuickPick(options,{title:'Project model permissions · '+project().name,
      placeHolder:'Restrict integrated model checks and sends. Independent terminals remain outside this policy.'});
    if(!picked||picked.policy===prior)return;
    ensure(id);
    const confirmed=await ui.showWarningMessage('Change project model permissions?',{modal:true,detail:[
      policies[prior]+' → '+picked.label,picked.detail,
      'All model sends still require review. No new tools are granted. Existing presets stay saved.',
      picked.policy!=='all'?'The in-memory API key for this project will be discarded.':''
    ].filter(Boolean).join('\n\n')},'Change permissions');
    if(confirmed!=='Change permissions')return;
    await save(id,{policy:picked.policy});
    if(picked.policy!=='all')providers.clearKey(id);
  }
  async function save(id, changes) {
    ensure(id);
    const next = {...state(id), ...changes};
    // Keep the latest account reading on its presets after switching away.
    const keyId = pool(next.route);
    if (keyId) next.presets = next.presets.map(p=>pool(p.route) === keyId &&
      next.route.checkedAt >= (p.route.checkedAt || 0) ? {...p,route:observed(p.route,next.route)} : p);
    await context.workspaceState.update(key(id), next);
    cache.set(id,next);
    refresh();
  }

  async function check(id,signal) {
    ensure(id);
    reports.update(id,'ollama',{check:'checking'});
    try {
      const catalog = await ollama.catalog(signal,version=>reports.update(id,'ollama',{application:'responded',version}));
      ensure(id);
      reports.update(id,'ollama',{check:'passed',application:'responded',version:catalog.version,items:catalog.items});
      return catalog;
    } catch (e) {
      reports.update(id,'ollama',{check:signal?.aborted?'cancelled':e.message.includes('cloud disabled')?'disabled':'failed'});
      throw e;
    }
  }
  async function inspectLocal(id,item,signal){
    ensure(id);
    const info=await ollama.inspect(item,signal);
    ensure(id);
    const cached=reports.get(id,'ollama')?.items?.find(i=>i.name===info.name&&i.digest===info.digest);
    if(cached)Object.assign(cached,{efforts:info.efforts,context:info.context});
    return info;
  }
  async function record(id,route,info) {
    ensure(id);
    if (current(id) !== route) throw new Error('Selection changed before updating usage.');
    await save(id,{route:observed(route,info)});
  }
  async function localInfo(id,route,signal) {
    if (!valid(route) || pinned(route)) throw new Error('Choose a local model first.');
    const {items,version} = await check(id,signal);
    const item = items.find(i => i.name === route.name && i.digest === route.digest);
    if (!item) throw new Error('The pinned model is missing or changed. Choose it again to review the new digest.');
    const info = await inspectLocal(id,item,signal);
    ensure(id);
    return {...info,version};
  }
  async function verify(id, route, signal) {
    if (!valid(route)) throw new Error('Choose a model first.');
    requireAllowed(id,route.provider);
    if (pinned(route)) return providers.verify(id,route);
    const info = await localInfo(id,route,signal);
    if (!compatible(info,route.effort)) throw new Error('The model no longer advertises that effort. Edit the model settings.');
    if (!fits(info,route.limit)) throw new Error('The output limit exceeds the reported context. Choose a lower limit.');
    return info;
  }
  function restrictions(id,route) {
    const tools = route.provider === 'codex' ? permission(route) : 'no tools';
    return 'Permissions · trusted project · ' + policies[state(id).policy] + '\nTools · ' + tools + ' (fixed)';
  }
  function detail(id,route=current(id)) {
    if (!route) return 'Choose a native subscription, local model or direct API.';
    if(!allowed(id,route.provider))return 'Blocked by project model permissions · '+policies[state(id).policy];
    const until = waits.until(id,route);
    if (until) return accountTag(route)+' · paused until '+new Date(until).toLocaleString()+' · end wait in model picker';
    if (pinned(route)) return !providers.usable(id,route) ? 'Enter the API key again for this window.' :
      [accountTag(route),effortName(route.effort),permission(route),provenance(route)].join(' · ');
    const lastCheck=reports.get(id,'ollama');
    const cached = lastCheck?.items?.some(i => i.name === route.name && i.digest === route.digest);
    const status = !lastCheck ? 'unverified since restart' :
      lastCheck.check!=='passed' ? 'connection check '+lastCheck.check : cached ? 'catalog checked ' +
        new Date(lastCheck.checkedAt).toLocaleTimeString() : 'pin unavailable';
    return [describe(route), provenance(route), status, 'text only'].join(' · ');
  }

  async function chooseEffort(item, prior, once=false) {
    const values = [null, ...item.efforts];
    if (!item.efforts.length && prior == null) return null;
    const rows = values.map(value => ({label:effortName(value), value,
      description:value === prior ? 'Current' : value == null ? 'Omit effort parameter' : 'Advertised by Ollama'}));
    const selected = await ui.showQuickPick(rows, {title:once ? 'Effort for this prompt' : 'Effort · ' + item.name,
      placeHolder:compatible(item,prior) ? 'Choose effort independently of the token limit' :
        'Previous effort is incompatible. Select a replacement or cancel to keep your current pin.'});
    return selected?.value;
  }

  async function chooseLimit(item,prior,once=false,paid=false) {
    const options = limits.filter(value=>fits(item,value)).map(limit=>({label:limit + ' tokens',limit,
      description:prior === limit ? 'Current' : once && limit > prior ? 'Raises the limit for this prompt only' : ''}));
    if (!options.length) throw new Error('No supported output limit fits the reported context.');
    const selected = await ui.showQuickPick(options,{title:once ? 'Output limit for this prompt' : 'Maximum generated tokens',
      placeHolder:paid ? 'Choose a separate paid API output cap. Charges also depend on model and input.' :
        'The output limit does not reserve space for your prompt.'});
    return selected?.limit;
  }

  async function adjustOnce(route,info,assertCurrent) {
    if (pinned(route)) throw new Error('Prompt overrides require a local Ollama model.');
    const effort = await chooseEffort(info,route.effort,true);
    if (effort === undefined) return;
    assertCurrent();
    const limit = await chooseLimit(info,route.limit,true);
    if (limit === undefined) return;
    assertCurrent();
    return override(route,{effort,limit},'prompt override');
  }

  async function selectModel(id, route, suggest) {
    const {items, excluded} = await check(id);
    if (!items.length) throw new Error('No local weights were found. Install a local completion model in Ollama first. Excluded ' + excluded + ' cloud or invalid entries.');
    let item, source = 'manual';
    const prior = !route?.provider ? route : undefined;
    const effort = prior?.effort ?? null;
    const cap = prior?.limit || 2048;
    if (suggest) {
      const reasons = [];
      for (const candidate of items.slice(0,8)) {
        ensure(id);
        try {
          const info = await inspectLocal(id,candidate);
          if (compatible(info,effort) && fits(info,cap)) { item = info; break; }
          reasons.push(candidate.name + ' · incompatible effort or limit');
        } catch { reasons.push(candidate.name + ' · no verified local completion capability'); }
      }
      if (!item) throw new Error('No compatible local model in the first eight by size. Choose the model, effort and limit manually.');
      const explanation = ['Smallest installed weights passing the local completion and effort checks.',
        'Size is a storage measure. Speed and quality are unknown.',
        'Uses effort ' + effortName(effort) + ' and ' + cap + ' tokens maximum.',
        'Cloud or invalid entries excluded · ' + excluded, ...reasons,
        'Larger or unexamined candidates · ' + (items.length - reasons.length - 1)];
      if (route) explanation.unshift('Replacing ' + route.name + ' only if you accept.');
      const ok = await ui.showInformationMessage('Use ' + item.name + ' · ' + size(item) + '?',
        {modal:true,detail:explanation.join('\n')}, 'Pin recommendation');
      if (!ok) return;
      source = 'size recommendation';
    } else {
      const choice = await ui.showQuickPick(items.map(candidate => ({
        label:candidate.name, description:size(candidate) + (candidate.digest === route?.digest ? ' · pinned weights' : ''),
        detail:candidate.digest, candidate
      })), {title:'Installed models · Ollama',placeHolder:'Choose weights to check text support and effort · ' + excluded + ' excluded'});
      if (!choice) return;
      ensure(id);
      item = await inspectLocal(id,choice.candidate);
    }
    ensure(id);
    const personal = !prior && !suggest && defaults.read();
    if (personal) {
      const usable = compatible(item,personal.effort) && fits(item,personal.limit);
      const choice = await ui.showQuickPick([
        ...(usable ? [{label:'Use personal defaults',description:settings(personal),personal:true}] : []),
        {label:'Choose settings manually',description:usable ? '' : 'Personal effort or limit is incompatible'}
      ],{title:'Local model settings · ' + item.name,placeHolder:'Only this project selection changes'});
      if (!choice) return;
      ensure(id);
      if (choice.personal) return save(id,{route:override(pin(item,null,cap,source),personal,'personal defaults')});
    }
    const keepEffort = (!!prior || suggest) && compatible(item,effort);
    const chosen = keepEffort ? effort : await chooseEffort(item, effort);
    if (chosen === undefined) return;
    ensure(id);
    const limit = fits(item,cap) ? cap : await chooseLimit(item,cap);
    if (limit === undefined) return;
    const selected = pin(item,chosen,limit,source);
    selected.origins = {model:source,effort:prior && keepEffort ? origins(prior).effort : source,
      limit:limit !== cap ? 'manual' : prior ? origins(prior).limit : 'UCLI default'};
    await save(id, {route:selected});
  }

  async function preview(id) {
    const original = state(id);
    const choices = () => compare(original,Date.now(),reason).map(item=>!allowed(id,item.route.provider)?
      {...item,eligible:false,detail:'Blocked by project permissions'}:waits.until(id,item.route) ?
      {...item,eligible:false,detail:'Paused until reset · '+item.detail} : item);
    const rows = choices().map(item=>({
      label:(item.eligible ? 'Review · ' : '') + item.title + ' · ' + display(item.route) + ' · ' + item.route.name,
      description:[pinned(item.route) ? accountTag(item.route) : 'local',effortName(item.route.effort)].join(' · '),
      detail:item.detail,item
    }));
    const eligible = rows.some(row=>row.item.eligible);
    const reset = waits.until(id,original.route) || resetTime(original.route);
    if (reset) rows.push({label:waits.until(id,original.route)?'End account wait…':'Wait for reset…',
      description:new Date(reset).toLocaleString(),wait:true});
    const selected = await ui.showQuickPick(rows,{title:'Compare saved quotas · ' + project().name,
      placeHolder:eligible ? 'Review a percentage-ranked alternative · cached only · no requests' :
        'No eligible alternative · refresh usage or save another matching account'});
    if (selected?.wait) return waits.change(id,original.route);
    const item = selected?.item;
    if (!item?.eligible) return;
    ensure(id);
    const current = original.route;
    const route = item.route;
    const detail = [
      current ? 'Current Codex account · ' + accountTag(current) : 'No current selection',
      'New Codex account · ' + accountTag(route) + ' · ' + route.plan,
      route.profile.exe,route.profile.home,
      'Preset · ' + item.title + ' · ' + describe(route),item.detail,
      'Based on the lowest remaining percentage across reported account windows. Other usage may have changed it. Subscription overages may apply.',
      'Only the project selection changes. Sending requires a separate review and account check.'
    ].join('\n\n');
    if (await ui.showWarningMessage('Pin this Codex account?',{modal:true,detail},'Pin account') !== 'Pin account') return;
    ensure(id);
    if (state(id) !== original || !choices().some(r=>r.route === route && r.eligible))
      throw new Error('Selection or quota changed. Compare saved quotas again.');
    await save(id,{route:{...observed(route,item.latest),limit:current?.limit ?? route.limit,
      origins:undefined,source:'quota comparison · ' + item.title}});
  }

  async function progress(run) {
    return ui.withProgress({location:vscode.ProgressLocation.Notification,
      title:'Local routing advice · cancel to stop listening',cancellable:true},async (_,token)=>{
      const controller=new AbortController();
      const listener=token.onCancellationRequested(()=>controller.abort());
      try {
        if (token.isCancellationRequested) controller.abort();
        const signal=AbortSignal.any([controller.signal,shutdown.signal,AbortSignal.timeout(45000)]);
        try { signal.throwIfAborted(); return await run(signal); }
        catch (error) {
          if (signal.aborted) throw new Error('Stopped waiting for local advice. Service cancellation is unconfirmed. No model changed.');
          throw error;
        }
      } finally { listener.dispose(); }
    });
  }

  function limit(id,limited,editRoute) {
    return reviewLimit({ui,id,limited,state,ensure,allowed,verify,save,waits,compare:()=>preview(id),reason,editRoute});
  }

  function planner(id) {
    return plan({ui,ensure,id,state,reason,waiting:waits.until,save,verify,describe,display,accountTag,context,progress,allowed});
  }

  // A webview may outlive its project or receive a newer pin while a click is in flight.
  // Keep the opaque handle stable through redraws, never across edits or state changes.
  let displayed;
  function selector(id,locked) {
    if (!id) { displayed=undefined; return; }
    const value=state(id), {route,policy}=value;
    if (displayed?.value!==value || displayed.id!==id) displayed={id,value,token:randomUUID()};
    return {token:displayed.token,locked:!!locked,provider:route?display(route):'Choose…',
      account:!route?'Choose provider':pinned(route)?accountTag(route):'Local only',
      model:route?.name||'Choose…',effort:effortName(route?.effort),permissions:policies[policy]};
  }

  async function editPin(id,field,token) {
    ensure(id);
    if (!['provider','account','model','effort','permissions'].includes(field)) throw Error('Unknown model control.');
    if (!displayed || displayed.id!==id || displayed.value!==state(id) || displayed.token!==token)
      throw Error('The model selection changed. Review the current settings and try again.');
    displayed=undefined;
    if (field==='permissions') return permissions(id);
    if (field==='account') return switchAccount({ui,id,state,ensure,allowed,verify,connect:()=>edit(id),
      save:(id,changes)=>{
        const blocked=reason(changes.route);
        if (blocked) throw Error(blocked);
        return save(id,changes);
      }});
    return edit(id,field);
  }

  async function edit(id,field) {
    const {route,presets} = state(id);
    const rows = [
      {label:'Codex · ChatGPT account…',description:'Select trusted executable and profile',provider:'codex'},
      {label:'Claude Code · subscription…',description:'Select trusted executable and profile',provider:'claude'},
      {label:'Ollama · installed models…', description:'Local inference', action:'select'},
      {label:'Anthropic API…',description:'Separate API key · paid',provider:'anthropic'}
    ];
    const providerRows = rows.slice();
    rows.push({label:'Recommend a local model…',description:'Compare sizes and effort · review before pinning',action:'recommend'});
    if (pinned(route)) rows.unshift(
      {label:'Change model…',description:describe(route),provider:route.provider,reuse:'model'},
      ...(native(route.provider) ? [{label:'Change effort…',description:effortName(route.effort),provider:route.provider,reuse:'effort'}] : []),
      {label:'Check account and usage…',description:accountTag(route),action:'inspect'});
    else if (route) rows.unshift({label:'Change effort…',description:effortName(route.effort),action:'effort'});
    if (route || presets.length) rows.unshift({label:'Compare saved quotas…',description:'Offline · keep model and effort',action:'compare'});
    if (route || presets.length) rows.unshift({label:'Plan model and effort…',description:'Task, budget and optional local advice',action:'plan'});
    const until = waits.until(id,route);
    const reset = until || resetTime(route);
    if (reset) rows.unshift({label:until?'End account wait…':'Wait for reset…',description:new Date(reset).toLocaleString(),action:'wait'});
    if (route && !native(route.provider)) rows.push({label:'Change response limit…',description:route.limit + ' tokens',action:'limit'});
    if (route) rows.push({label:'Save as project preset…',description:describe(route),action:'save'});
    rows.push(...defaults.rows(route));
    rows.push({label:'Project model permissions…',description:policies[state(id).policy],action:'policy'});
    if (providers.hasKey(id)) rows.push({label:'Forget API key for this project',action:'forget'});
    for (const preset of presets) {
      const saved = preset.policy !== state(id).policy && Object.hasOwn(policies,preset.policy) ?
        'Saved under ' + policies[preset.policy] + ' · ' : '';
      rows.push({label:'Use ' + preset.title, description:describe(preset.route),preset,action:'apply',
        detail:display(preset.route) + ' · ' + saved + restrictions(id,preset.route).replace('\n',' · ')});
    }
    if (presets.length) rows.push({label:'Delete a preset…',action:'delete'});
    if (route) rows.push({label:'Clear selection',description:'Leave attempts and presets intact',action:'clear'});
    if (route) rows.push({label:'Review current settings…',description:describe(route),detail:provenance(route),action:'sources'});
    for(const choice of rows){
      const target=choice.provider||choice.preset?.route.provider||(choice.action==='inspect'?route.provider:null);
      if(!allowed(id,target)){
        choice.detail=choice.description;
        choice.description='Blocked by project model permissions';
      }
    }
    let selected;
    if (field && (field==='provider' || !route)) {
      selected = await ui.showQuickPick(providerRows,{title:'Choose provider · ' + project().name,
        placeHolder:'Choose a connection to review. No prompt will be sent.'});
      if (route && selected && (selected.provider||'ollama')===(route.provider||'ollama')) return;
    } else if (field) {
      if (field==='effort' && route.provider==='anthropic')
        return ui.showInformationMessage('This Anthropic API connection uses the provider default effort.');
      selected = pinned(route) ? rows.find(row=>row.reuse===field) :
        rows.find(row=>row.action===(field==='model'?'select':'effort'));
    } else selected = await ui.showQuickPick(rows,{title:'Model · ' + project().name,
      placeHolder:route ? display(route) + ' · ' + describe(route) + ' · ' + provenance(route) :
        'Choose a provider. Nothing sends a prompt until you confirm.'});
    if (!selected) return;
    ensure(id);
    if (selected.provider) {
      requireAllowed(id,selected.provider);
      // A local output limit must never become a paid budget without review.
      let previous = route;
      if (selected.provider==='anthropic' && route && route.provider!=='anthropic') {
        const limit = await chooseLimit({},undefined,false,true);
        if (limit === undefined) return;
        ensure(id);
        previous = {limit};
      }
      await providers.choose(id,selected.provider,previous,selected.reuse,chosen=>{
        if (selected.reuse) {
          const prior = origins(route);
          chosen.origins = {model:selected.reuse==='model'?'manual':prior.model,
            effort:selected.reuse==='effort'||chosen.effort!==route.effort?'manual':prior.effort,limit:prior.limit};
        } else if (chosen.provider==='anthropic') {
          const limit = route?.provider==='anthropic' ? origins(route).limit : route ? 'manual' : 'UCLI default';
          chosen.origins = {model:'manual',effort:'provider default',limit};
        }
        return save(id,{route:chosen});
      });
      return;
    }
    switch (selected.action) {
      case 'sources': return ui.showInformationMessage(display(route) + ' · ' + describe(route),{modal:true,
        detail:[provenance(route),restrictions(id,route),'Applying presets cannot grant permissions or enable tools.'].join('\n\n')});
      case 'saveDefaults': return defaults.change(id,route,false);
      case 'forgetDefaults': return defaults.change(id,route,true);
      case 'applyDefaults': {
        const info = await localInfo(id,route);
        const updated = await defaults.apply(id,route,info);
        if (updated) await save(id,{route:updated});
        return;
      }
      case 'policy': return permissions(id);
      case 'plan': return planner(id);
      case 'wait': return waits.change(id,route);
      case 'compare': return preview(id);
      case 'forget': return providers.clearKey(id);
      case 'inspect': {
        requireAllowed(id,route.provider);
        const info = await providers.inspect(id,route);
        if (route === current(id)) return save(id,{route:observed(route,info)});
        return;
      }
      case 'select': case 'recommend': return selectModel(id, route, selected.action === 'recommend');
      case 'effort': {
        const info = await localInfo(id,route);
        if (!info.efforts.length && route.effort==null)
          return ui.showInformationMessage('This model only supports the default effort.');
        const value = await chooseEffort(info,route.effort);
        if (value !== undefined) await save(id,{route:override(route,
          {effort:value,efforts:info.efforts,context:info.context},'manual')});
        break;
      }
      case 'limit': {
        const item = pinned(route) ? route : await localInfo(id,route);
        const limit = await chooseLimit(item,route.limit,false,route.provider==='anthropic');
        if (limit) await save(id,{route:override(route,{limit,context:item.context},'manual')});
        break;
      }
      case 'save': {
        const title = (await ui.showInputBox({title:'Name this project preset',prompt:describe(route),
          validateInput:v => !v.trim() || v.length > 60 || /[\p{C}$]/u.test(v) ? 'Use 1–60 printable characters without $.' : undefined}))?.trim();
        if (!title) return;
        const kept = presets.filter(p => p.title.toLowerCase() !== title.toLowerCase());
        if (kept.length === 16) throw new Error('Remove a preset first. Each project can save 16.');
        if (kept.length !== presets.length && !await ui.showWarningMessage('Replace “' + title + '”?',{modal:true},'Replace')) return;
        await save(id,{presets:[{title,route,policy:state(id).policy},...kept]});
        break;
      }
      case 'apply': {
        const preset = selected.preset;
        const info = await verify(id,preset.route);
        const verified = pinned(preset.route) ? observed(preset.route,info) :
          {...preset.route,efforts:info.efforts,context:info.context};
        return save(id,{route:{...verified,origins:undefined,source:'preset · ' + preset.title}});
      }
      case 'delete': {
        const choice = await ui.showQuickPick(presets.map(p => ({label:p.title,description:describe(p.route),p})), {title:'Delete preset · active pin stays unchanged'});
        if (choice && await ui.showWarningMessage('Delete “' + choice.label + '”?',{modal:true},'Delete'))
          await save(id,{presets:presets.filter(p => p !== choice.p)});
        break;
      }
      case 'clear': return save(id,{route:undefined});
    }
  }

  async function pick() {
    if (picking) return;
    const id = project()?.id;
    ensure(id);
    picking = true;
    try { await edit(id); }
    finally { picking = false; refresh(); }
  }

  function connectionStatus(){
    const id=project()?.id;
    ensure(id);
    const summary=reports.snapshot(id,state(id),providers.usable(id,current(id)));
    for(const p of summary.providers)p.allowed=p.capabilities.text&&allowed(id,p.id);
    return {...summary,policy:state(id).policy};
  }
  async function diagnostics(id){
    ensure(id);
    const original=state(id);
    function guard(){
      ensure(id);
      if(state(id)!==original)throw Error('Project settings changed. Open provider capabilities again.');
    }
    return inspect({ui,id,project,ensure:guard,route:original.route,summary:connectionStatus(),cached:key=>reports.get(id,key),
      refreshCatalog:async (key,item)=>{
        guard();
        requireAllowed(id,key);
        if(key==='ollama'){
          const {items}=await check(id);
          guard();
          if(item){
            const exact=items.find(m=>m.name===item.name&&m.digest===item.digest);
            if(!exact)throw Error('Local weights changed. Refresh the catalog and review the new digest.');
            await inspectLocal(id,exact);
          }
        }else{
          const route=original.route;
          if(!['codex','anthropic'].includes(key)||route?.provider!==key||!providers.usable(id,route))
            throw Error('Select the original connection in the model picker before refreshing.');
          // Includes the existing explicit connection approval and binding check.
          await verify(id,route);
        }
        guard();
        return connectionStatus().providers.find(p=>p.id===key);
      },
      launchers:()=>vscode.commands.executeCommand('ucli.nativeConnections'),
      openTerminal:()=>vscode.commands.executeCommand('ucli.openAgent'),
      providerAction:async key=>{
        ensure(id);
        requireAllowed(id,key);
        if(key==='ollama')return selectModel(id,current(id),false);
        await providers.choose(id,key,current(id),false,chosen=>save(id,{route:chosen}));
      }});
  }

  async function connections() {
    const id = project()?.id;
    ensure(id);
    const route = current(id);
    const options = [
      {label:'Provider capabilities…',description:'Last checks, permissions and recovery · offline',action:'diagnostics'},
      {label:'Select or connect a model…',description:'Codex, Claude Code, Ollama or paid Anthropic API',action:'choose'},
      {label:'Check Ollama',description:ollama.endpoint,action:'ollama'},
      {label:'Check native launcher availability…',description:'File metadata only',action:'files'}
    ];
    if (pinned(route)) options.unshift({label:'Check ' + display(route) + ' account and usage…',description:accountTag(route),action:'inspect'});
    const selected = await ui.showQuickPick(options,{title:'Model connections · ' + project().name});
    if (!selected) return;
    ensure(id);
    if (selected.action==='diagnostics') return diagnostics(id);
    if (selected.action === 'choose') return pick();
    if (selected.action === 'files') return vscode.commands.executeCommand('ucli.nativeConnections');
    if (selected.action === 'inspect') {
      requireAllowed(id,route.provider);
      const info = await providers.inspect(id,route);
      if (route === current(id)) await save(id,{route:observed(route,info)});
      return;
    }
    const lines = [ollama.endpoint, 'Local Ollama · no account used · no tools or cloud fallback'];
    try {
      const result = await check(id);
      lines.push('Version ' + result.version + ' · cloud disabled',
        result.items.length + ' local weight entries · ' + result.excluded + ' excluded',
        'Model compatibility checked on selection and before every send.',
        'Resource capacity unknown. One active request per editor window.');
    } catch (e) { lines.push(e.message); }
    ensure(id);
    lines.push('Checked ' + new Date(reports.get(id,'ollama').checkedAt).toLocaleString());
    refresh();
    if (await ui.showInformationMessage('Model connections', {modal:true,detail:lines.join('\n\n')}, 'Choose model…')) {
      ensure(id);
      await pick();
    }
  }
  return {pick,selector,editPin,limit,connections,current,detail,verify,providers,preview,record,planner,waits,diagnostics,
    connectionStatus,allowed,requireAllowed,restrictions,adjustOnce};
}

module.exports = {createRoutes, describe};
