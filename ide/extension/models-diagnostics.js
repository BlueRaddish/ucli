'use strict';

// The control API is deliberately an allowlist. Never spread records from
// workspace storage or native tools into a response.
const {launcherStatus}=require('./models-native');
const {catalog,stateOf,browse}=require('./models-connections');
const ollama=require('./models-ollama');
const matrix=[
  {id:'codex',label:'Codex',connection:'ChatGPT profile',catalog:'reported',effort:'reported',
    usage:'account windows',text:true,resume:true,terminal:true,tools:'read-only sandbox',
    recovery:'Choose a trusted Codex application and signed-in profile. Reconnect after a version, account or binary change.'},
  {id:'claude',label:'Claude Code',connection:'subscription profile',catalog:'manual',effort:'request only',
    usage:'turn tokens',text:true,resume:false,terminal:true,tools:'disabled',
    recovery:'Use 2.1.268 or later in the 2.x series and a signed-in subscription. Enter an exact model ID. Availability stays unverified until a turn.'},
  {id:'ollama',label:'Ollama',connection:'loopback',catalog:'installed',effort:'inspect each model',
    usage:'turn tokens',text:true,resume:false,terminal:false,tools:'disabled',
    recovery:'Start your own local service with cloud disabled. Refresh the catalog and inspect the selected installed weights.'},
  {id:'anthropic',label:'Anthropic API',connection:'separate paid API key',catalog:'reported',effort:'none',
    usage:'turn tokens',text:true,resume:false,terminal:false,tools:'disabled',
    recovery:'Enter a separate API key for this project and window. A catalog check can contact Anthropic. Each generation requires explicit paid approval.'},
  {id:'agy',label:'Antigravity',connection:'terminal only',catalog:'unsupported',effort:'unsupported',
    usage:'unsupported',text:false,resume:false,terminal:true,tools:'native client only',
    recovery:'Use the native launch picker for an independent terminal. UCLI cannot verify its account, monitor a model turn or stop provider work.'},
  {id:'muse',label:'Meta Muse Code',connection:'unverified',catalog:'unsupported',effort:'unsupported',
    usage:'unsupported',text:false,resume:false,terminal:false,tools:'unsupported',
    recovery:'Filename discovery only. No approved UCLI connection, execution, session, usage or cancellation adapter.'}
];

const provider=r=>!r?.provider?'ollama':matrix.some(p=>p.id===r.provider)?r.provider:'unknown';
const time=v=>Number.isSafeInteger(v)&&v>0&&v<8640000000000000?new Date(v).toISOString():null;
const iso=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d\d\dZ$/.test(v)&&Number.isFinite(Date.parse(v))?v:null;
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const version=v=>typeof v==='string'?v.match(/^(\d{1,6}\.\d{1,6}\.\d{1,6})(?:-[a-z0-9.-]{1,24})?$/i)?.[1]||null:null;
function support(id,report){
  const value=version(report?.version);
  if(id==='anthropic')return 'not applicable';
  if(!value)return 'unverified';
  if(id==='claude'){
    const [major,minor,patch]=value.split('.').map(Number);
    return major===2&&(minor>1||minor===1&&patch>=268)?'compatible':'unsupported';
  }
  return report.check==='passed'?'protocol checked':'unverified';
}
const source=r=>['preset','quota comparison','local adviser','task plan','size recommendation','manual','prompt override','personal defaults']
  .find(name=>typeof r?.source==='string'&&r.source.split(' · ')[0]===name)||'saved';
const origin=r=>['codex','claude'].includes(r?.provider)?null:[512,2048,4096,8192].includes(r?.limit)?r.limit:null;
function selection(route){
  const effort=route.effort;
  return {provider:provider(route),source:source(route),outputLimit:origin(route),
    effort:typeof effort==='boolean'||['minimal','low','medium','high','xhigh','max'].includes(effort)?effort:
      effort==null?'default':'custom'};
}
function attempts(runs,active,current){
  return {api:1,attempts:runs.map(run=>{
    const bound=!!current&&current.provider===run.route.provider&&current.name===run.route.name&&current.digest===run.route.digest;
    const finished=run.state==='finished'&&!!run.answer;
    const known=['preparing','dispatching','accepted','running','stop requested','finished','failed','interrupted','unknown','not sent'];
    return {id:typeof run.id==='string'&&/^[a-f0-9-]{36}$/i.test(run.id)?run.id:null,
      ...selection(run.route),state:known.includes(run.state)?run.state:'unknown',
      at:iso(run.at),dispatchedAt:iso(run.dispatchedAt),acceptedAt:iso(run.acceptedAt),
      firstTextAt:iso(run.firstTextAt),endedAt:iso(run.endedAt),stopRequestedAt:iso(run.stopRequestedAt),
      inputTokens:count(run.metrics?.input),outputTokens:count(run.metrics?.output),
      hasText:!!run.answer,reviewed:!!run.reviewed,canReview:run.state==='unknown'&&!run.reviewed,
      canStop:active===run&&['preparing','dispatching','accepted','running'].includes(run.state),
      canFollow:!active&&finished&&bound,canSteer:false,
      canRequestResume:!!(!active&&finished&&bound&&run.route.provider==='codex'&&run.sessionId&&run.turnId&&
        current.profile?.home===run.route.profile?.home&&current.profile?.signature===run.route.profile?.signature)};
  })};
}

function createDiagnostics(){
  const reports=new Map();
  function update(id,key,values){
    const index=id+':'+key;
    const prior=reports.get(index);
    const next={...(values.check==='checking'?{}:prior),...values,checkedAt:Date.now()};
    // Only the fixed loopback service has a historical catalog. Starting
    // any credentialed check discards the previous connection's entries.
    if(key==='ollama'&&values.check==='checking'){
      const last=catalog(key,prior);
      if(last?.items?.length)next.previous={items:last.items,checkedAt:last.checkedAt};
    }
    if(values.check==='passed')delete next.previous;
    reports.set(index,next);
  }
  const get=(id,key)=>reports.get(id+':'+key);
  function snapshot(id,{route,presets},usable){
    const files=launcherStatus();
    const providers=matrix.map(entry=>{
      const key=entry.id;
      const report=get(id,key);
      const file=files?.[key];
      const selected=!!route&&provider(route)===key;
      const saved=selected?route:presets.find(p=>provider(p.route)===key)?.route;
      const account=key==='ollama'?'not required':!entry.text?'unsupported':
        key==='anthropic'&&selected&&!usable?'key required':
        report?.check==='failed'?'unverified':report?.check==='passed'?
          (key==='anthropic'?'catalog authorized':'reported login'):'unverified';
      const app=key==='anthropic'?'not applicable':report?.application||
        (file?(file.count?'candidate found':'no candidate found'):'unchecked');
      const binding=!selected?'not selected':key==='ollama'?
        (report?.items?.some(m=>m.name===route.name&&m.digest===route.digest)?'matches weights':'unverified'):
        report?.check==='mismatch'?'changed':report?.check!=='passed'||!usable?'unverified':
          report.identity===route.digest&&report.version===route.version?'matches pin':'different connection';
      return {id:key,label:entry.label,selected,connection:entry.connection,binding,versionSupport:support(key,report),
        application:app,version:version(report?.version),account,
        check:report?.check||'unchecked',checkedAt:time(report?.checkedAt),launcherCheckedAt:time(file?.checkedAt),
        catalog:entry.catalog,cachedCount:catalog(key,report,route,usable)?.items?.length??null,
        savedPin:!!saved,lastSavedCheck:time(saved?.checkedAt),
        capabilities:{text:entry.text,terminal:entry.terminal,tools:entry.tools,effort:entry.effort,
          usage:entry.usage,exactResume:entry.resume,steering:false,stopListening:entry.text,remoteCancellation:false}};
    });
    return {api:1,providers,selection:route?selection(route):null,presetCount:presets.length};
  }
  return {update,get,snapshot};
}

async function inspect({ui,project,id,ensure,summary,cached,providerAction,launchers,openTerminal,route,refreshCatalog}){
  const rows=summary.providers.map(p=>({label:p.label,provider:p,
    description:p.connection+' · '+(p.capabilities.text&&!p.allowed?'blocked by project policy':p.check),
    detail:p.application+' · version '+(p.version||'unknown')+' · account '+p.account+
      (p.checkedAt?' · '+new Date(p.checkedAt).toLocaleTimeString():'')}));
  const picked=await ui.showQuickPick(rows,{title:'Provider capabilities · '+project().name,
    placeHolder:'Cached observations only · choose a provider for check and recovery actions'});
  if(!picked)return;
  ensure(id);
  const p=picked.provider,entry=matrix.find(r=>r.id===p.id);
  const status=stateOf(p,route,cached(p.id));
  const controls=[
    {label:'Inspect capabilities',action:'details',description:p.capabilities.text?'Reviewed text requests':'No integrated model execution',
      detail:status}
  ];
  if(p.cachedCount)controls.push({label:'Browse cached catalog…',action:'cache',
    description:p.cachedCount+' models · '+(p.check==='passed'?'last check':'earlier cache')});
  const refreshable=refreshCatalog&&p.allowed&&(p.id==='ollama'||
    (p.selected&&['codex','anthropic'].includes(p.id)&&p.account!=='key required'));
  if(refreshable)controls.push({label:'Refresh catalog only…',action:'refresh',
    description:'Recheck availability · keep the project selection'});
  if(p.allowed)controls.push({label:p.id==='ollama'?'Choose installed model…':'Connect or reconnect…',action:'connect',
    description:p.id==='anthropic'?'Separate paid API key':'Review the connection first'});
  if(entry.terminal||p.id==='muse')controls.push({label:'Check launcher filenames…',action:'files',description:'No execution'});
  if(entry.terminal)controls.push({label:'Open native launch picker…',action:'open',
    description:'Manage sign-in yourself in the native client'});
  const selected=await ui.showQuickPick(controls,{title:p.label+' · '+p.application,placeHolder:entry.recovery});
  if(!selected)return;
  ensure(id);
  if(selected.action==='connect')return providerAction(p.id);
  if(selected.action==='files')return launchers();
  if(selected.action==='open')return openTerminal();
  const browser={ui,ensure,id,route,cached,refreshCatalog};
  if(selected.action==='cache'&&p.cachedCount)return browse(browser,p,entry);
  if(selected.action==='refresh'&&refreshable){
    if(p.id==='ollama'){
      const button='Refresh catalog';
      const confirmation=await ui.showInformationMessage('Check installed models?',{modal:true,
        detail:'Read the Ollama version, cloud setting and local model list from '+ollama.endpoint+
          '. No prompt, installation or selection change.'},button);
      if(confirmation!==button)return;
      ensure(id);
    }
    const updated=await refreshCatalog(p.id);
    ensure(id);
    return browse(browser,updated,entry);
  }
  const when=v=>v?new Date(v).toLocaleString():'never';
  await ui.showInformationMessage(p.label+' · capability details',{modal:true,detail:[
    'Application · '+p.application+' · version '+(p.version||'unverified')+' · '+p.versionSupport,
    'Launcher check · '+when(p.launcherCheckedAt),
    'Last connection check · '+when(p.checkedAt)+' · '+p.check,
    'Account · '+p.account+' · '+p.connection+' · last observation '+p.binding,
    p.capabilities.text&&!p.allowed?'Project model permissions block integrated checks and requests.':'',
    p.savedPin?'Saved selection or preset · '+when(p.lastSavedCheck):'No saved pin',
    'Catalog · '+p.catalog+' · effort '+entry.effort+' · usage '+entry.usage,
    status,
    'Tools · '+entry.tools+' · exact resume '+(entry.resume?'requires a matched completed turn':'unavailable'),
    p.id==='codex'?'During a supported active turn, open its attempt to review steering or interruption. Only a final status confirms interruption.':
    entry.text?'Stop listening disconnects the stream. Remote cancellation and live steering are unavailable.':
      'No integrated text execution, steering or cancellation.',
    entry.recovery
  ].join('\n\n')});
}
module.exports={createDiagnostics,attempts,inspect};
