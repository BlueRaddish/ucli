'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {switchAccount}=require('../extension/models-account');

const fakeRoute=(label,digit,provider='codex')=>({
  provider,name:'model-one',digest:digit.repeat(64),version:'1.2.3',plan:'old',effort:'high',limit:4096,
  source:'manual',origins:{model:'preset · Current',effort:'manual',limit:'UCLI default'},
  profile:{provider,label,home:path.resolve('synthetic',label),exe:path.resolve('synthetic',provider+'.exe'),signature:'f'.repeat(64)}
});

function fixture(){
  const route=fakeRoute('Personal','1');
  const target={...fakeRoute('Office','2'),name:'different-model',effort:'low',limit:512,sessionId:'discard',
    profile:{...fakeRoute('Office','2').profile,unrecognized:'discard'},quota:{blocked:true},usage:'old reading'};
  const presets=[{title:'Same identity',route:fakeRoute('Alias','1')},{title:'Paid',route:fakeRoute('API','3','anthropic')},
    {title:'Other provider',route:fakeRoute('Other','4','claude')},{title:'Work',route:target}];
  const f={route,target,state:{route,presets,policy:'noAPI'},trusted:true,allowed:true,choice:0,confirm:true,
    info:{account:target.digest,version:target.version,plan:'team',usage:'fresh',checkedAt:1234,
      quota:{blocked:false,windows:[]},items:[{name:route.name,efforts:['low','high']}]},
    calls:[],saved:[]};
  const ui={
    async showInformationMessage(title,options,action){
      assert.equal(options.modal,true);
      f.calls.push('explain');
      f.message=options.detail;
      f.event?.('explain');
      return f.connect?action:undefined;
    },
    async showQuickPick(rows,options){
      f.calls.push('pick');f.rows=rows;f.options=options;
      f.event?.('pick');
      return rows.at(f.choice);
    },
    async showWarningMessage(title,options,action){
      assert.equal(options.modal,true);
      f.calls.push('review');f.review=options.detail;
      f.event?.('review');
      return f.confirm?action:undefined;
    }
  };
  f.run=()=>switchAccount({ui,id:'project',state:id=>{assert.equal(id,'project');return f.state;},
    ensure:id=>{assert.equal(id,'project');if(!f.trusted)throw Error('Project trust changed');},
    allowed:(id,p)=>{assert.equal(id,'project');assert.equal(p,f.state.route.provider);return f.allowed;},
    verify:async(id,candidate)=>{
      assert.equal(id,'project');
      f.calls.push('verify');f.candidate=candidate;
      f.event?.('verify');
      if(f.reject)throw Error(f.reject);
      return f.info;
    },
    save:async(id,changes)=>{assert.equal(id,'project');f.calls.push('save');f.saved.push(changes);},
    connect:async()=>{f.calls.push('connect');}
  });
  return f;
}

test('only approved native account changes, preserving the current pins and using fresh observations',async()=>{
  const f=fixture(),before=structuredClone(f.state);
  await f.run();
  assert.deepEqual(f.calls,['pick','review','verify','save']);
  assert.deepEqual(f.rows.map(r=>r.label),['Office · 2222222222','Open model picker…']);
  assert.match(f.options.placeHolder,/Personal .*model-one · effort high/);
  assert.match(f.review,/Office .*1\.2\.3/);
  assert.ok(f.review.includes(f.target.profile.home));
  assert.ok(f.review.includes(f.target.profile.exe));
  assert.match(f.review,/4096 tokens.*no enforced output cap/);
  assert.deepEqual(Object.keys(f.saved[0]),['route']);
  const {route}=f.saved[0];
  assert.equal(route.digest,f.target.digest);
  assert.equal(route.version,f.target.version);
  assert.equal(route.profile.label,'Office');
  assert.equal(route.profile.signature,f.target.profile.signature);
  assert.equal(route.profile.unrecognized,undefined);
  assert.equal(route.sessionId,undefined);
  for(const key of ['name','effort','limit','provider','origins'])assert.deepEqual(route[key],f.route[key]);
  for(const key of ['plan','usage','quota','checkedAt'])assert.deepEqual(route[key],f.info[key]);
  assert.deepEqual(route.efforts,['low','high']);
  assert.equal(f.candidate.name,f.route.name);
  assert.equal(f.candidate.effort,f.route.effort);
  assert.equal(f.candidate.limit,f.route.limit);
  assert.equal(f.candidate.digest,f.target.digest);
  assert.deepEqual(f.state,before);
});

test('provider default stays omitted and a saved preset cannot force a different effort',async()=>{
  const f=fixture();
  f.route.effort=null;
  f.info.items[0].efforts=[];
  await f.run();
  assert.equal(f.saved[0].route.effort,null);
  assert.deepEqual(f.saved[0].route.efforts,[]);
});

test('cancel at either review and explicit full-picker handoff do not verify or save',async()=>{
  for(const [options,calls] of [[{choice:10},['pick']],[{confirm:false},['pick','review']],[{choice:-1},['pick','connect']]]){
    const f=Object.assign(fixture(),options);
    await f.run();
    assert.deepEqual(f.calls,calls);
  }
  const f=fixture();
  f.reject='Connection check cancelled.';
  await assert.rejects(f.run(),/cancelled/);
  assert.deepEqual(f.saved,[]);
});

test('non-native, uncatalogued, disallowed and missing connections explain the limit without probing',async()=>{
  for(const [configure,reason] of [
    [f=>f.state.route=undefined,/Select a native model/],
    [f=>f.route.provider=undefined,/Ollama/],
    [f=>f.route.provider='anthropic',/one paid key/],
    [f=>f.route.provider='other',/unavailable for this provider/],
    [f=>f.state.route=fakeRoute('A','5','claude'),/cannot confirm the exact model.*model picker.*signed-in profile/],
    [f=>f.allowed=false,/permissions/],
    [f=>f.state.presets.pop(),/No other Codex/],
    [f=>f.route.name='',/valid Codex model/],
    [f=>f.route.effort=false,/valid Codex effort/],
    [f=>f.route.limit=500,/limit is invalid/],
    [f=>f.route.digest='',/fingerprint/]
  ]){
    const f=fixture();
    configure(f);
    await f.run();
    assert.match(f.message,reason);
    assert.deepEqual(f.calls,['explain']);
    f.connect=true;
    await f.run();
    assert.deepEqual(f.calls,['explain','explain','connect']);
  }
});

test('malformed saved profiles never reach native verification',async()=>{
  for(const [configure,reason] of [
    [t=>t.digest='',/fingerprint/],[t=>t.version='',/version/],[t=>t.profile.provider='claude',/different provider/],
    [t=>t.profile.exe='codex',/executable path/],[t=>t.profile.home='//not-local/dir',/profile path/],
    [t=>t.profile.home='relative',/profile path/],[t=>t.profile.signature='',/signature/],
    [t=>t.profile.label='bad\nlabel',/label/]
  ]){
    const f=fixture();
    configure(f.target);
    await f.run();
    assert.deepEqual(f.calls,['pick','explain']);
    assert.match(f.message,reason);
  }
});

test('missing or changed verification, model incompatibility and known limits never fall back',async()=>{
  for(const [changes,reason] of [
    [{account:undefined},/identity/],[{account:'9'.repeat(64)},/identity/],
    [{version:'1.2.4'},/version/],[{version:undefined},/version/],
    [{items:[]},/model/],[{items:[{name:'different-model',efforts:['high']}]},/model/],
    [{items:[{name:'model-one'}]},/effort/],[{items:[{name:'model-one',efforts:['low']}]},/effort/],
    [{quota:{blocked:true}},/usage limit/],[{blocked:true},/usage limit/]
  ]){
    const f=fixture();
    Object.assign(f.info,changes);
    await assert.rejects(f.run(),reason);
    assert.deepEqual(f.calls,['pick','review','verify']);
  }
});

test('trust, policy and selection changes invalidate a pending account choice',async()=>{
  for(const stage of ['pick','review','verify']){
    for(const [mutate,reason] of [
      [f=>f.trusted=false,/trust/],
      [f=>f.allowed=false,/permissions/],
      [f=>f.state={...f.state},/Selection/],
      [f=>f.route.effort='low',/Selection/],
      [f=>f.target.profile.home=path.resolve('changed'),/Selection/],
      [f=>f.state.presets.pop(),/Selection/]
    ]){
      const f=fixture();
      f.event=where=>{if(where===stage)mutate(f);};
      await assert.rejects(f.run(),reason);
      assert.equal(f.calls.includes('verify'),stage==='verify');
      assert.deepEqual(f.saved,[]);
    }
  }
  const f=fixture();
  f.connect=true;
  f.state.presets=[];
  f.event=()=>{f.state={...f.state};};
  await assert.rejects(f.run(),/Selection/);
  assert.deepEqual(f.calls,['explain']);
});
