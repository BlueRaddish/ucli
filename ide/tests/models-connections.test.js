'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const {Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const ui={},loader=Module._load;
let createRoutes,createDiagnostics,stateOf,reply;
try{
  // Use the production picker, catalog parser and verification calls. No
  // provider binary, account, filesystem, network or model is required.
  Module._load=function(name,...args){
    if(name==='vscode')return {window:ui};
    if(name==='node:http')return {request:(...params)=>reply(...params)};
    if(name==='node:child_process')return {spawn(){assert.fail('unexpected provider launch');}};
    return loader.call(this,name,...args);
  };
  ({createRoutes}=require('../extension/models-routes'));
  ({createDiagnostics}=require('../extension/models-diagnostics'));
  ({stateOf}=require('../extension/models-connections'));
}finally{Module._load=loader;}

const digest='f'.repeat(64);
const item={name:'local:fixture',digest,size:16};
const local={name:item.name,digest,effort:false,limit:2048};
const codex={...local,provider:'codex',name:'private-model',version:'0.179.0',effort:'high',
  profile:{label:'private-label',provider:'codex',home:'private-home',exe:'private-exe',signature:'private-signature'}};

function editor(route=local,policy='all'){
  const f={requests:[],models:[item],cloudOff:true,buttons:[],dialogs:[],picks:[],menus:[],trusted:true};
  const context={subscriptions:[],workspaceState:{get:()=>({route,policy,presets:[]}),update:()=>assert.fail('pin changed')}};
  f.api=createRoutes(context,{project:()=>({id:'p',name:'Synthetic'}),ensure:id=>{
    if(id!=='p'||!f.trusted)throw Error('Project changed');
  },refresh(){}});
  ui.showQuickPick=async(rows,options)=>{
    f.menus.push({rows,options});
    const pick=f.picks.shift();
    if(!pick)return;
    const choice=rows.find(r=>r.provider?.id===pick||r.action===pick||r.label===pick);
    assert(choice,'missing picker item '+pick);
    return choice;
  };
  ui.showWarningMessage=ui.showInformationMessage=async(title,options,...buttons)=>{
    assert(options.modal);
    f.dialogs.push({title,detail:options.detail,buttons});
    f.onReview?.(buttons[0]);
    if(buttons[0]===f.buttons[0]&&buttons.length)return f.buttons.shift();
  };
  reply=(options,respond)=>{
    assert.equal(options.host,'127.0.0.1');
    assert.equal(options.port,11434);
    const request=new EventEmitter();
    request.end=body=>{
      const routes={
        '/api/version':{version:'1.2.3'},'/api/status':{cloud:{disabled:f.cloudOff}},
        '/api/tags':{models:f.models},'/api/show':{capabilities:['completion'],thinking:{values:[false,true]},serving_context_length:4096}
      };
      assert(Object.hasOwn(routes,options.path),'unexpected request '+options.path);
      if(body)assert.deepEqual(JSON.parse(body),{model:item.name});
      f.requests.push(options.path);
      const res=Readable.from([JSON.stringify(routes[options.path])]);
      res.statusCode=200;
      respond(res);
    };
    return request;
  };
  f.run=async(picks,...buttons)=>{f.picks=picks;f.buttons=buttons;await f.api.diagnostics('p');};
  f.provider=id=>f.api.connectionStatus().providers.find(p=>p.id===id);
  return f;
}

test('catalog refresh requires approval and exact local inspection leaves the original pin untouched',async()=>{
  const f=editor();
  await f.run(['ollama','refresh']);
  assert.deepEqual(f.requests,[]);
  await f.run(['ollama','refresh',item.name],'Refresh catalog','Check local model');
  assert.deepEqual(f.requests,['/api/version','/api/status','/api/tags','/api/version','/api/status','/api/tags','/api/show']);
  assert.match(f.dialogs.at(-1).detail,/cloud disabled.*no tools/);
  assert.match(f.dialogs.at(-1).detail,/Effort · off, on/);
  assert.match(f.dialogs.at(-1).detail,/4096 tokens/);
  assert.match(f.dialogs.at(-1).detail,/matched at last check/);
  assert.equal(f.api.current('p'),local);
  await f.run(['ollama','cache',item.name]);
  assert.equal(f.requests.length,7);
  assert.equal(f.provider('ollama').binding,'matches weights');
  assert(!JSON.stringify(f.api.connectionStatus()).includes(item.name));
});

test('weights changed while the picker is open force review before inspecting any replacement',async()=>{
  const f=editor();
  f.onReview=button=>{if(button==='Check local model')f.models=[{...item,digest:'0'.repeat(64)}];};
  await assert.rejects(f.run(['ollama','refresh',item.name],'Refresh catalog','Check local model'),/weights changed/);
  assert(!f.requests.includes('/api/show'));
  await f.run(['ollama','details']);
  assert.match(f.dialogs.at(-1).detail,/different weights/);
  f.models=[];
  await f.run(['ollama','refresh'],'Refresh catalog');
  assert.match(f.dialogs.at(-1).detail,/no eligible models/);
  assert.equal(f.provider('ollama').cachedCount,0);
});

test('earlier local observations keep their own timestamp without implying cloud protection or availability',async()=>{
  const f=editor();
  await f.run(['ollama','refresh'],'Refresh catalog');
  const at=f.provider('ollama').checkedAt;
  f.cloudOff=false;
  for(let i=0;i<2;i++)
    await assert.rejects(f.run(['ollama','refresh'],'Refresh catalog'),/cloud disabled/);
  const status=f.provider('ollama');
  assert.equal(status.check,'disabled');
  assert.equal(status.binding,'unverified');
  const before=f.requests.length;
  await f.run(['ollama','cache',item.name]);
  assert.equal(f.requests.length,before);
  const detail=f.dialogs.at(-1).detail;
  assert(detail.includes('Earlier cache · '+new Date(at).toLocaleString()));
  assert.match(detail,/Disabled · Ollama/);
});

test('a stale project blocks catalog traffic after consent and model policy gates the native refresh',async()=>{
  const f=editor();
  f.onReview=()=>{f.trusted=false;};
  await assert.rejects(f.run(['ollama','refresh'],'Refresh catalog'),/Project changed/);
  assert.deepEqual(f.requests,[]);
  const disabled=editor(codex,'local');
  await disabled.run(['codex','details']);
  assert(!disabled.menus.at(-1).rows.some(row=>['refresh','connect'].includes(row.action)));
  assert.match(disabled.dialogs.at(-1).detail,/Disabled by project model permissions/);
  const selected=editor(codex);
  await assert.rejects(selected.run(['codex','refresh']),/cancelled/);
  assert.deepEqual(selected.dialogs.at(-1).buttons,['Check connection']);
  assert.equal(selected.api.current('p'),codex);
  assert.deepEqual(selected.requests,[]);
});

test('native catalog availability follows the exact account and version, without exposing identifiers over the API',()=>{
  const reports=createDiagnostics();
  const info=(route=codex,id='p',usable=true)=>reports.snapshot(id,{route,presets:[]},usable).providers[0];
  reports.update('p','codex',{check:'passed',items:[{name:codex.name,efforts:['low']}],
    identity:codex.digest,version:codex.version});
  const p=info(),data=reports.get('p','codex');
  assert.equal(p.cachedCount,1);
  assert.match(stateOf({...p,allowed:true},codex,data),/selected effort/);
  assert.match(stateOf({...p,allowed:true},{...codex,name:'missing'},data),/absent/);
  assert.equal(info({...codex,digest:'other'}).cachedCount,null);
  assert.equal(info({...codex,version:'0.180.0'}).cachedCount,null);
  assert.equal(info(codex,'other').cachedCount,null);
  assert.equal(info(codex,'p',false).cachedCount,null);
  assert(!JSON.stringify(p).includes('private-'));
  assert(!JSON.stringify(p).includes(digest));
  reports.update('p','codex',{check:'checking'});
  reports.update('p','codex',{check:'failed'});
  assert.equal(info().cachedCount,null);
  assert.equal(reports.get('p','codex').items,undefined);
  assert.equal(reports.get('p','codex').previous,undefined);
});
