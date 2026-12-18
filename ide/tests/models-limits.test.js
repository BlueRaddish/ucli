'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {reviewLimit}=require('../extension/models-limits');

const compare='Compare saved quotas…',wait='Wait for reset…';
const account='Verify another account…',local='Choose local preset…';
function fixture(){
  const now=Date.now();
  const quota=used=>({blocked:used===100,windows:[{usedPercent:used,resetsAt:Math.floor(now/1000)+3600}]});
  const native=(label,digit)=>({
    provider:'codex',digest:digit.repeat(64),name:'tested-model',version:'0.179.0',effort:'high',limit:4096,
    profile:{provider:'codex',label,exe:path.resolve('fake','codex.exe'),home:path.resolve('fake',label),signature:'d'.repeat(64)}
  });
  const limited={...native('Personal','a'),quota:quota(100),usage:'No capacity',checkedAt:now};
  const target={...native('Other','b'),name:'old-model',effort:'low',limit:512,quota:quota(97),checkedAt:now-300001};
  const installed={name:'fixture:local',effort:false,limit:2048,digest:'c'.repeat(64),sessionId:'must not transfer'};
  const presets=[
    {title:'Current',route:{...limited}},{title:'Other',route:target},
    {title:'Offline',route:installed},{title:'Paid',route:{...target,provider:'anthropic'}},
    {title:'Claude',route:{...target,provider:'claude'}}
  ];
  const f={limited,target,installed,state:{route:limited,presets,policy:'noAPI'},calls:[],saved:[],
    trusted:true,allowLocal:true,allowCodex:true,paused:new Set(),locked:false,id:'p',held:'',
    native:{account:target.digest,version:target.version,plan:'team',usage:'fresh',quota:quota(25),checkedAt:now,
      items:[{name:limited.name,efforts:['high']}]},
    local:{name:installed.name,digest:installed.digest,efforts:[false,true],context:8192}};
  function event(action){
    assert.equal(f.locked,!['warning','lock'].includes(action));
    f.calls.push(action);
    f.hook?.(action);
  }
  const ui={
    async showWarningMessage(message,options,...buttons){
      if(!options.modal){
        f.warning=message;f.choices=buttons;event('warning');return f.choice;
      }
      f.confirmation=options.detail;f.button=buttons[0];event('review');
      if(!f.cancelReview)return buttons[0];
    },
    async showQuickPick(rows,options){
      f.rows=rows;f.title=options.title;event('choose');
      if(!f.cancelChoice)return rows[0];
    }
  };
  f.run=choice=>{
    f.choice=choice;
    return reviewLimit({
      ui,id:'p',limited:f.limited,state:id=>{assert.equal(id,'p');return f.state;},
      ensure:id=>{assert.equal(id,'p');if(!f.trusted)throw Error('Trust lost');},
      allowed:(_,p)=>p==='codex'?f.allowCodex:p==null&&f.allowLocal,
      async editRoute(action){
        event('lock');f.locked=true;
        try{return await action(f.id);}finally{f.locked=false;}
      },
      waits:{
        until:(_,route)=>f.paused.has(route.digest)?now+60000:undefined,
        async change(id,route){event('wait');assert.equal(id,'p');assert.equal(route,limited);}
      },
      async compare(){event('compare');},
      reason:route=>{assert.equal(route.digest,target.digest);event('reason');return f.held;},
      async verify(id,candidate){
        assert.equal(id,'p');
        event('verify');f.candidate=candidate;
        if(f.error)throw Error(f.error);
        return candidate.provider==='codex'?f.native:f.local;
      },
      async save(id,changes){
        assert.equal(id,'p');assert.deepEqual(Object.keys(changes),['route']);
        event('save');f.saved.push(changes.route);
      }
    });
  };
  return f;
}

test('only a blocked Codex pin can offer recovery, never an automatic action or paid route',async()=>{
  for(const patch of [{provider:'anthropic'},{provider:'claude'},{provider:undefined},{quota:{blocked:false}}]){
    const f=fixture();
    Object.assign(f.limited,patch);
    await f.run(local);
    assert.deepEqual(f.calls,[]);
  }
  const f=fixture();
  await f.run();
  assert.match(f.warning,/Prompt not sent.*Nothing is queued.*No capacity/);
  assert.deepEqual(f.choices,[compare,wait,account,local]);
  assert.deepEqual(f.calls,['warning']);
  f.state.presets=f.state.presets.filter(p=>['Paid','Claude','Current'].includes(p.title));
  f.limited.quota.windows=[];
  await f.run('Use paid route');
  assert.deepEqual(f.choices,[compare]);
  assert.deepEqual(f.calls,['warning','warning']);
});

test('compare and wait acquire the chooser only after selection and use the original host functions',async()=>{
  for(const choice of [compare,wait]){
    const f=fixture();
    await f.run(choice);
    assert.deepEqual(f.calls,['warning','lock',choice===compare?'compare':'wait']);
    assert.deepEqual(f.saved,[]);
  }
  const paused=fixture();
  paused.paused.add(paused.limited.digest);
  await paused.run(wait);
  assert(!paused.choices.includes(wait));
  assert.deepEqual(paused.calls,['warning']);
  const changed=fixture();
  changed.hook=stage=>{if(stage==='lock')changed.paused.add(changed.limited.digest);};
  await assert.rejects(changed.run(wait),/wait or reset changed/);
  assert.deepEqual(changed.calls,['warning','lock']);
});

test('the selected Codex account must verify the exact current settings and a fresh usable quota',async()=>{
  const f=fixture(),before=structuredClone(f.state);
  await f.run(account);
  assert.deepEqual(f.calls,['warning','lock','choose','review','verify','reason','save']);
  assert.deepEqual(f.rows.map(r=>r.label),['Other · bbbbbbbbbb']);
  assert.equal(f.button,'Verify and switch');
  const route=f.saved[0];
  assert.equal(route.digest,f.target.digest);
  assert.equal(route.name,f.limited.name);
  assert.equal(route.effort,f.limited.effort);
  assert.equal(route.limit,f.limited.limit);
  assert.equal(route.usage,'fresh');
  assert.deepEqual(route.quota,f.native.quota);
  assert.deepEqual(f.state,before);
});

test('failed account verification, missing quota, holds and pauses leave the original selection intact',async()=>{
  for(const [mutate,reason] of [
    [f=>f.native.items=[],/model/],
    [f=>f.native.items[0].efforts=['low'],/effort/],
    [f=>f.native.account=f.limited.digest,/identity/],
    [f=>f.native.quota.blocked=true,/usage limit/],
    [f=>f.native.quota=undefined,/capacity/],
    [f=>f.native.checkedAt-=300001,/Stale/],
    [f=>delete f.native.checkedAt,/fresh quota/],
    [f=>f.native.quota.windows[0].resetsAt=1,/Reset passed/],
    [f=>f.held='Quota held elsewhere',/held elsewhere/],
    [f=>f.paused.add(f.target.digest),/active wait/],
    [f=>f.hook=stage=>{if(stage==='verify')f.paused.add(f.target.digest);},/active wait/]
  ]){
    const f=fixture();mutate(f);
    await assert.rejects(f.run(account),reason);
    assert.deepEqual(f.saved,[]);
    assert.equal(f.state.route,f.limited);
  }
});

test('local fallback adopts only the reviewed text preset and its own enforced cap',async()=>{
  const f=fixture(),before=structuredClone(f.state);
  await f.run(local);
  assert.deepEqual(f.calls,['warning','lock','choose','review','verify','save']);
  assert.equal(f.title,'Local fallback · Ollama');
  assert.deepEqual(f.rows.map(r=>r.label),['Offline']);
  assert.match(f.confirmation,/fixture:local · effort off · 2048 tokens max/);
  assert.match(f.confirmation,/No thread resumes/);
  assert.equal(f.button,'Verify and pin');
  assert.deepEqual(f.saved,[{name:f.installed.name,digest:f.installed.digest,effort:false,limit:2048,
    context:8192,efforts:[false,true],source:'preset · Offline'}]);
  assert.deepEqual(f.state,before);
});

test('a conflicting reading on the same account pool cannot be overwritten by an older observation',async()=>{
  for(const newer of [false,true]){
    const f=fixture();
    const alias={...f.target,checkedAt:f.native.checkedAt+Number(newer),quota:f.limited.quota};
    f.state.presets.push({title:'Alias',route:alias});
    await assert.rejects(f.run(account),/No verified Codex capacity/);
    assert.deepEqual(f.saved,[]);
  }
  const f=fixture();
  f.hook=stage=>{if(stage==='reason')f.trusted=false;};
  await assert.rejects(f.run(account),/Trust lost/);
  assert.deepEqual(f.saved,[]);
});

test('invalid local pins and failed capability checks cannot trigger a local selection',async()=>{
  for(const patch of [{name:'fixture:cloud'},{limit:100},{digest:'bad'},{profile:{provider:'anthropic'}}]){
    const f=fixture();
    Object.assign(f.installed,patch);
    await f.run(local);
    assert(!f.choices.includes(local));
    assert.deepEqual(f.calls,['warning']);
  }
  for(const [change,reason] of [
    [{digest:'changed'},/weights/],[{name:'changed'},/weights/],[{remote_host:'invalid'},/weights/],
    [{efforts:[true]},/effort/],[{context:1000},/context/]
  ]){
    const f=fixture();
    Object.assign(f.local,change);
    await assert.rejects(f.run(local),reason);
    assert.deepEqual(f.saved,[]);
  }
});

test('cancelling either review never launches a check, and a rejected check cannot save',async()=>{
  for(const action of [local,account]){
    for(const flag of ['cancelChoice','cancelReview']){
      const f=fixture();
      f[flag]=true;
      await f.run(action);
      assert(!f.calls.includes('verify'));
      assert.deepEqual(f.saved,[]);
    }
    const f=fixture();
    f.error='Provider check cancelled';
    await assert.rejects(f.run(action),/cancelled/);
    assert.deepEqual(f.saved,[]);
  }
});

test('project changes and stale selections invalidate the open warning and every review step',async()=>{
  for(const action of [account,local]){
    for(const stage of ['warning','lock','choose','review','verify']){
      for(const [mutate,reason] of [
        [f=>f.state={...f.state},/selection/i],
        [f=>f.state.policy='local',/policy|permissions/],
        [f=>f.trusted=false,/Trust lost/],
        [f=>f.allowCodex=false,/permissions/]
      ]){
        const f=fixture();
        f.hook=where=>{if(where===stage)mutate(f);};
        await assert.rejects(f.run(action),reason);
        assert.deepEqual(f.saved,[]);
      }
    }
  }
  const mismatch=fixture();
  mismatch.id='another-project';
  await assert.rejects(mismatch.run(compare),/original project/);
  const expired=fixture();
  expired.limited.checkedAt-=300001;
  await assert.rejects(expired.run(wait),/expired/);
  assert.deepEqual(expired.calls,[]);
});
