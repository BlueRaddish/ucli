'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const {createActivity}=require('../extension/activity');
const {briefing,parseTime,localTime}=require('../extension/assistant-store');

const first={id:'p1',path:'/one/app',name:'app',branch:'main'};
const second={id:'p2',path:'/two/app',name:'app',branch:'topic'};
const question={id:'q1',projectId:'p1',paneId:'agent1',sessionId:'s1',turnId:'t1',
  state:'waiting',title:'First question',source:'Agent A',detail:'Review request'};
const later={...question,id:'q2',title:'Second question',turnId:'t2'};

// Exercise the real activity queue, Assistant state, timers and picker callbacks.
// Fixtures substitute only the editor boundary and user gestures.
async function fixture(t,disk=new Map(),windows,speakResult,draft={}){
  const context={subscriptions:[],workspaceState:{
    get:(key,otherwise)=>structuredClone(disk.get(key)??otherwise),
    update:async(key,value)=>{disk.set(key,structuredClone(value));}
  }};
  let owner=first;
  const commands=[],steps=[],opened=[],shown=[],selections=[],messages=[],inputs=[],sessions=new Map(),terminals=new Map();
  const projects={list:()=>[first,second],select:async id=>{owner=projects.list().find(p=>p.id===id);}};
  const activity=createActivity(context);
  const next=async input=>{
    assert(steps.length,'Unexpected prompt '+input.title);
    const step=steps.shift();
    return typeof step==='function'?step(input):step;
  };
  const editor={
    QuickPickItemKind:{Separator:-1},
    Range:class{constructor(...args){this.args=args;}},
    Uri:{from:value=>value},
    commands:{executeCommand:async(...args)=>commands.push(args)},
    workspace:{
      isTrusted:!!windows,
      registerTextDocumentContentProvider(scheme,provider){this.provider=provider;return {dispose(){}};},
      onDidCloseTextDocument(){return {dispose(){}};},
      async openTextDocument(uri){
        if(uri.scheme!=='ucli-report')return uri;
        const content=this.provider.provideTextDocumentContent(uri);
        return {content,lineAt:i=>({text:content.split('\n')[i]})};
      }
    },
    window:{
      showInformationMessage:async(title,options)=>{messages.push(title);if(options?.modal)return next({title,...options});},
      showWarningMessage:async(title,options)=>{messages.push(title);if(options?.modal)return next({title});},
      showTextDocument:async(doc,options)=>{shown.push(doc.content||doc.fsPath);selections.push(options?.selection?.args);},
      async showQuickPick(items,options){
        const choice=await next({...options,items});
        if(choice===undefined)return;
        if(items.includes(choice))return choice;
        const find=label=>{
          const item=items.find(i=>i.label===label);
          assert(item,options.title+' missing '+label+' in '+items.map(i=>i.label).join(', '));
          return item;
        };
        return options.canPickMany?choice.map(find):find(choice);
      },
      async showInputBox(options){
        inputs.push(options);
        const value=await next(options);
        if(value!==undefined)assert.equal(options.validateInput?.(value),undefined);
        return value;
      }
    }
  };
  let createAssistant;
  const load=Module._load,key=require.resolve('../extension/assistant');
  try{
    Module._load=function(name,...args){return name==='vscode'?editor:load.call(this,name,...args);};
    delete require.cache[key];
    ({createAssistant}=require(key));
    require('../extension/assistant-watch');
  }finally{Module._load=load;delete require.cache[key];}
  const assistant=createAssistant(context,{project:()=>owner,projects,activity,sessions,terminals,windows,speakResult,
    openAlert:async id=>{opened.push(id);await activity.markRead(id);},
    showSession:async id=>opened.push(id),snapshot:draft.snapshot,models:draft.models,
    appendDraft:draft.appendDraft||(()=>assert.fail('Unrequested Agent append'))});
  const close=()=>{for(const d of context.subscriptions.splice(0))d.dispose();};
  t.after(()=>{close();assert.equal(steps.length,0,'Unused UI actions');});
  await new Promise(resolve=>setImmediate(resolve));
  return {assistant,activity,projects,editor,sessions,terminals,disk,opened,shown,messages,inputs,close,commands,selections,
    data:()=>structuredClone(disk.get('ucli.assistant.v1')),
    run:async(command,...actions)=>{
      steps.push(...actions);
      await assistant[command]();
      assert.equal(steps.length,0,'Not all picker actions were handled');
    }};
}

test('interrupted linked reminder survives restart, completion, reopening and staged changes',async t=>{
  const app=await fixture(t);
  await app.run('notes','New local note…','Decide heading');
  const note=app.data().items[0];
  await app.run('notes','Decide heading','Make a linked checklist item…','Write heading',undefined);
  assert.equal(app.data().items.length,1);
  assert.equal(app.data().edits[0].source.id,note.id);
  app.close();
  const reopened=await fixture(t,app.disk);
  await reopened.run('reminders','Resume unfinished reminder…',o=>{
    assert.equal(o.value,'Write heading');return o.value;
  },'2099-04-14 12:30');
  const task=reopened.data().items[0];
  assert.equal(task.source.id,note.id);
  assert.equal(task.due,parseTime('2099-04-14 12:30'));
  assert.equal(reopened.data().edits.length,0);
  await reopened.run('reminders',task.text,'Complete reminder');
  assert.equal(reopened.data().items[0].done,true);
  await reopened.run('reminders',task.text,'Reopen reminder');
  assert.equal(reopened.data().items[0].done,false);
  await reopened.run('reminders',task.text,'Edit…','Rewrite heading',undefined);
  assert.equal(reopened.data().items[0].text,task.text);
  await reopened.run('reminders','Resume unfinished reminder…','Rewrite heading',o=>{
    assert.equal(o.value,'2099-04-14 12:30');return o.value;
  });
  assert.equal(reopened.data().items[0].id,task.id);
  assert.equal(reopened.data().items[0].text,'Rewrite heading');
  await reopened.run('reminders','Rewrite heading','Open original source',o=>{
    assert.match(o.title,/Decide heading/);return undefined;
  });
});

test('a private reply retains its origin, rejects a newer question and cannot be attached indirectly',async t=>{
  const app=await fixture(t);
  await app.activity.record(question);
  await app.run('home',question.title,'Save a private reply note…',async()=>{
    await app.activity.record(later);return 'Private response';
  });
  const reply=app.data().items[0];
  assert.equal(reply.source.turnId,question.turnId);
  assert.equal(reply.source.id,question.id);
  assert.doesNotMatch(briefing(first,app.data(),app.activity.list(),Date.now()).text,/Private response/);
  await app.run('notes',reply.text,o=>{
    assert(!o.items.some(i=>/linked checklist|Agent draft/.test(i.label)));
    return 'Review private reply';
  });
  assert.match(app.shown[0],/First question[\s\S]*Turn t1[\s\S]*Private response/);
  await assert.rejects(app.run('notes',reply.text,'Open original source'),/superseded/);
  assert.deepEqual(app.opened,[]);
  await app.run('home',later.title,'Review original prompt');
  assert.deepEqual(app.opened,[later.id]);
  assert.equal(app.activity.unread('p1'),1);
});

test('an event arriving during project switch cannot redirect an older prompt',async t=>{
  const app=await fixture(t);
  await app.activity.record(question);
  await app.projects.select(second.id);
  const select=app.projects.select;
  app.projects.select=async id=>{await select(id);await app.activity.record(later);};
  await assert.rejects(app.run('home',question.title,'Review original prompt'),/superseded/);
  assert.deepEqual(app.opened,[]);
  assert.equal(app.activity.unread('p1'),2);
});

test('snooze hides only one exact event after restart, and dismissal preserves other unread work',async t=>{
  const app=await fixture(t);
  await app.activity.record(question);
  await app.run('home',question.title,'Snooze in Assistant…','15 minutes');
  assert.equal(app.assistant.visible(app.activity.list()[0]),false);
  app.close();
  const restarted=await fixture(t,app.disk);
  await restarted.activity.record({...later,paneId:'agent2'});
  const [recent,old]=restarted.activity.list();
  assert(restarted.assistant.visible(recent));
  assert(!restarted.assistant.visible(old));
  assert.match(restarted.assistant.status().detail,/1 waiting/);
  await restarted.run('home',recent.title,'Dismiss alert');
  assert.equal(restarted.activity.unread('p1'),1);
  await restarted.run('home',old.title,'End snooze');
  assert(restarted.assistant.visible(old));
});


test('the project map and compact view share actions and reject replaced terminals',async t=>{
  const app=await fixture(t);
  await app.activity.record(question);
  await app.activity.record({...later,projectId:second.id,state:'failed',title:'Interrupted build'});
  app.sessions.set('term',{id:'term',projectId:second.id,name:'Release shell'});
  app.terminals.set('term',{});
  await app.run('home','Work map',o=>{
    const groups=o.items.filter(i=>i.kind===-1);
    assert(groups.some(i=>i.label.includes('/one/app')));
    assert(groups.some(i=>i.label.includes('/two/app')));
    assert.match(o.items.find(i=>i.label==='Interrupted build').description,/Blocked/);
    return 'Show compact list';
  },'Release shell');
  assert.deepEqual(app.opened,['term']);
  await assert.rejects(app.run('home','Work map',()=>{
    app.terminals.set('term',{});return 'Release shell';
  }),/no longer available/);
  assert.deepEqual(app.opened,['term']);
  await app.run('home','Only this project','Work map',o=>{
    assert(o.items.some(i=>i.label===question.title));
    assert(!o.items.some(i=>i.label==='Release shell'||i.label==='Interrupted build'));
    return question.title;
  },'Review original prompt');
  assert.deepEqual(app.opened,['term',question.id]);
  assert.equal(app.activity.unread(second.id),1);
});

test('return to code prefers files belonging to the selected project',async t=>{
  const app=await fixture(t);
  const openFile=p=>({document:{uri:{scheme:'file',fsPath:p.path+'/main.js',owner:p}}});
  app.editor.workspace.getWorkspaceFolder=uri=>({uri:{fsPath:uri.owner.path}});
  app.editor.window.activeTextEditor=openFile(second);
  app.editor.window.visibleTextEditors=[openFile(second),openFile(first)];
  await app.run('home','Return to code');
  assert.deepEqual(app.shown,[first.path+'/main.js']);
});

test('quiet delivery allows specific interruptions, logs private counts and catches up once',async t=>{
  const app=await fixture(t);
  const time=delta=>localTime(Date.now()+delta*60000).slice(-5);
  await app.run('quiet','Set quiet hours…',time(-90),time(90));
  await app.run('quiet','Choose notification types…',['Questions and permission requests','Failures']);
  await app.run('quiet','Allow through quiet hours…',['Questions and permission requests']);
  await app.run('quiet','Choose local log types…',['Failures']);
  await app.activity.record(question);
  await app.activity.record({...later,state:'failed',title:'Sensitive failure'});
  await app.run('home',undefined);
  assert.deepEqual(app.messages,['1 item needs attention in UCLI.']);
  assert.equal(app.data().held.length,1);
  assert.equal(app.data().localLog.length,1);
  assert.equal(app.data().localLog[0].kind,'failed');
  await app.run('quiet','View delivery log');
  assert.match(app.shown[0],/Failures · 1/);
  assert.doesNotMatch(app.shown[0],/Sensitive|First question|Review request/);
  app.close();
  const restarted=await fixture(t,app.disk);
  await restarted.run('quiet','Turn off quiet hours');
  await restarted.run('home',undefined);
  assert.deepEqual(restarted.messages,['Quiet hours ended. 1 item needs attention in UCLI.']);
  assert.equal(restarted.data().localLog.length,1);
  await restarted.run('quiet','Choose notification types…',[]);
  assert.deepEqual(restarted.data().interrupt,[]);
});

test('quiet log entries respect their retention limit and stay independent of notifications',async t=>{
  const app=await fixture(t);
  await app.run('quiet','Choose notification types…',[]);
  await app.run('quiet','Choose local log types…',['Questions and permission requests']);
  for(let i=0;i<103;i++){
    await app.activity.record({...question,id:'new'+i});
    await app.run('home',undefined);
  }
  assert.equal(app.data().localLog.length,100);
  assert(app.data().localLog.every(row=>row.count===1));
  assert.deepEqual(app.messages,[]);
});

test('a failed deadline commit preserves the submitted title for retry without a duplicate',async t=>{
  const disk=new Map();
  const app=await fixture(t,disk);
  await assert.rejects(app.run('reminders','New reminder or checklist item…','File report',()=>{
    disk.set=()=>{delete disk.set;throw new Error('Synthetic write failure');};
    return '2099-07-11 12:00';
  }),/Synthetic write failure/);
  assert.equal(app.data().edits[0].text,'File report');
  assert.deepEqual(app.data().items,[]);
  app.close();
  const restarted=await fixture(t,disk);
  await restarted.run('reminders','Resume unfinished reminder…','File report','2099-07-11 12:00');
  assert.equal(restarted.data().items.length,1);
  assert.equal(restarted.data().edits.length,0);
});

test('a removed source offers explicit unlinked recovery, never a same-title replacement',async t=>{
  const app=await fixture(t);
  await app.run('notes','New local note…','Source note');
  await app.run('notes','Source note','Make a linked checklist item…','Implement',undefined);
  await app.run('notes','Source note','Delete…','Delete');
  await app.run('notes','New local note…','Source note');
  await app.run('reminders','Recover without missing source…','Implement','');
  assert.equal(app.data().items[0].source,undefined);
  assert.equal(app.data().items[0].text,'Implement');
  assert.equal(app.data().edits.length,0);
});

test('the home overview includes other project checklists and notes until scoped',async t=>{
  const app=await fixture(t);
  await app.projects.select(second.id);
  await app.run('notes','New local note…','Topic draft');
  await app.run('reminders','New reminder or checklist item…','Topic task','');
  await app.projects.select(first.id);
  await app.run('home',o=>{
    for(const label of ['Topic draft','Topic task'])assert.match(o.items.find(i=>i.label===label).detail,/two/);
    return 'Only this project';
  },o=>{
    assert(!o.items.some(i=>i.label.startsWith('Topic ')));
  });
});

test('the actual schedule picker saves, inspects, pauses and manually runs a time-zone anchored job',async t=>{
  const app=await fixture(t);
  const time=localTime(Date.now()+3*3600000).slice(-5);
  const selectJob=o=>o.items.find(i=>i.label.startsWith('Daily · ')).label;
  await app.run('schedules','Schedule a local briefing…',time,'Every day',['Recent notes'],'Demo focus',o=>{
    assert.match(o.detail,/Demo focus/);return 'Save';
  });
  const original=app.data().jobs[0];
  assert.equal(original.recovery,'review');assert(original.zone);
  assert.deepEqual(original.sources,['notes']);
  await app.run('schedules',selectJob,'Time zone…','Asia/Kathmandu','Save');
  const saved=app.data().jobs[0];
  assert.match(saved.zone,/Kat(?:h)?mandu/);
  await app.run('schedules',selectJob,'Run now','Open full briefing');
  assert.match(app.shown.at(-1),/Demo focus/);
  assert.equal(app.data().jobs[0].next,saved.next);
  assert.equal(app.data().jobs[0].receipts[0].status,'manual');
  await app.run('schedules',selectJob,'Inspect schedule');
  assert.match(app.shown.at(-1),/Time zone · Asia\/Kat(?:h)?mandu/);
  assert.match(app.shown.at(-1),/manual/);
  await app.run('schedules',selectJob,'Pause');assert(app.data().jobs[0].paused);
  await app.run('schedules',selectJob,'Resume');assert(!app.data().jobs[0].paused);
});

test('missed schedules surface in What needs me and reopen without an implicit generation',async t=>{
  const job={id:'a',projectId:first.id,time:'08:00',zone:'UTC',weekdays:false,next:Date.now()-86400000,
    recovery:'review',history:[]};
  const disk=new Map([['ucli.assistant.v1',{jobs:[job],items:[],held:[],snoozes:[],notify:[],delivered:[]}]]);
  const app=await fixture(t,disk);
  assert.match(app.assistant.status().detail,/schedules to review/);
  assert.equal(app.data().jobs[0].history.length,0);
  await app.run('home','Daily · 08:00 · UTC','Review missed occurrence…','Prepare one catch-up','Open full briefing');
  const saved=app.data().jobs[0];
  assert.equal(saved.receipts[0].status,'recovered');assert(saved.next>Date.now());
  app.close();
  const reopened=await fixture(t,disk);
  assert.equal(reopened.data().jobs[0].history.length,1);
});

test('parallel team prompts keep their actor binding and refuse navigation after that member stops',async t=>{
  const app=await fixture(t);
  const a={...question,title:'Review changes',source:'Claude Code',
    native:{kind:'memberQuestion',team:'example',member:'reader',agentId:'alpha'}};
  const b={...a,id:'teammate',native:{...a.native,member:'builder',agentId:'beta'}};
  await app.activity.record(a);
  await app.run('home',a.title,'Save a private reply note…',async()=>{
    await app.activity.record(b);return 'Reader response';
  });
  await app.run('notes','Reader response','Review private reply');
  assert.match(app.shown.at(-1),/reader.*alpha/);
  await app.run('notes','Reader response','Open original source');
  assert.deepEqual(app.commands,[['ucli.nativeReview',a.id]]);
  await app.activity.record({...a,id:'stop',state:'log',native:{...a.native,kind:'memberStop'}});
  await assert.rejects(app.run('notes','Reader response','Open original source'),/superseded/);
  await app.run('home',o=>{
    const rows=o.items.filter(i=>i.label===a.title);
    assert.equal(rows.length,2);
    return rows.find(i=>i.detail.includes('builder'));
  },'Review original prompt');
  assert.deepEqual(app.commands,[['ucli.nativeReview',a.id],['ucli.nativeReview',b.id]]);
  assert.deepEqual(app.opened,[]);
});

test('Windows delivery requires explicit per-channel opt-in and rechecks workspace trust before sending',
  {skip:process.platform!=='win32'},async t=>{
    const batches=[];
    const app=await fixture(t,new Map(),{send:fn=>batches.push(fn),status:()=> 'Synthetic only',dispose(){}});
    const sounds='Choose Windows sound types…',banners='Choose Windows desktop types…';
    const waiting=['Questions and permission requests'];
    await app.run('quiet',sounds,waiting,undefined);
    await app.activity.record(question);
    await app.run('home',undefined);
    assert.equal(batches.length,0);
    await app.run('quiet',sounds,waiting,'Enable');
    await app.run('quiet',banners,waiting,'Enable');
    assert.equal(batches.length,0,'Enabling delivery replayed a backlog');
    await app.activity.record(later);
    await app.run('home',undefined);
    assert.equal(batches.length,1);
    assert.deepEqual(batches[0](),{count:1,cue:true});
    app.editor.workspace.isTrusted=false;
    assert.deepEqual(batches[0](),{count:0,cue:false});
    app.editor.workspace.isTrusted=true;
    await app.run('quiet',sounds,[]);
    await app.run('quiet',banners,[]);
    assert.deepEqual(batches[0](),{count:0,cue:false});
    await app.activity.record({...question,id:'third'});
    await app.run('home',undefined);assert.equal(batches.length,1);
  });

test('saved briefing review binds to the original project and survives interruption after reservation',async t=>{
  const now=Date.now(),run={id:'run',at:now,text:'First immutable briefing',refs:[],read:true};
  const job={id:'j',projectId:first.id,time:'08:00',zone:'UTC',weekdays:false,next:now+86400000,history:[run]};
  const disk=new Map([['ucli.assistant.v1',{jobs:[job],items:[],held:[],snoozes:[],notify:[],delivered:[]}]]);
  const requests=[],review=request=>requests.push(request);
  const app=await fixture(t,disk,undefined,review);
  await app.run('schedules','Daily · 08:00 · UTC',localTime(now),'Read briefing aloud once…');
  const [request]=requests;
  assert.equal(request.projectId,first.id);assert.equal(request.value,run.text);
  await app.projects.select(second.id);
  await assert.rejects(request.claim(()=>{}),/original briefing/);
  await app.projects.select(first.id);
  await assert.rejects(request.claim(()=>{throw new Error('Cancelled');}),/Cancelled/);
  assert(!app.data().jobs[0].history[0].speech);
  await request.claim(()=>{});await request.check();
  assert(app.data().jobs[0].history[0].speech);
  await assert.rejects(request.claim(()=>{}),/already reserved/);
  app.close();
  const reopened=await fixture(t,disk,undefined,review);
  await reopened.run('schedules','Daily · 08:00 · UTC',localTime(now),o=>{
    assert(!o.items.some(i=>i.label.startsWith('Read briefing')));
    return 'Inspect generation and delivery';
  });
  assert.match(reopened.shown.at(-1),/Voice · Reserved/);
  assert.equal(reopened.data().jobs[0].history[0].text,run.text);
  assert.equal(requests.length,1);
});

test('Voice saves a reviewed reply for the chosen teammate and keeps it private across restart',async t=>{
  const {fakeHost,destination}=require('./voice-fixture');
  const disk=new Map(),app=await fixture(t,disk);app.editor.workspace.isTrusted=true;
  const a={...question,title:'Review changes',source:'Claude Code',
    native:{kind:'memberQuestion',team:'demo',member:'reader',agentId:'alpha'}};
  const b={...a,id:'teammate',native:{...a.native,member:'builder',agentId:'beta'}};
  await app.activity.record(a);await app.activity.record(b);
  const h=fakeHost({project:first,activity:app.activity,saveReply:app.assistant.saveVoiceReply});
  t.after(h.end);
  h.results.choice=options=>{
    assert.equal(options.length,2);
    return options.find(o=>o.description.includes('reader'));
  };
  await destination(h,'question');
  assert.match(h.last().targetLabel,/reader.*alpha/);
  await h.send('edit',{text:'Keep the earlier change.'});
  h.results.review=(title,{detail},...buttons)=>{
    assert.match(detail,/reader.*alpha[\s\S]*Session s1[\s\S]*Turn t1[\s\S]*Keep the earlier change/);
    assert(buttons.includes('Save private reply'));return 'Save private reply';
  };
  await h.send('question');assert.match(h.last().detail,/Private reply saved/);
  assert.equal(app.activity.unread(first.id),2);
  await h.send('question');assert.match(h.last().detail,/already saved/);
  assert.equal(app.data().items.length,1);
  const note=app.data().items[0];
  assert.equal(note.source.id,a.id);assert.equal(note.source.actor,'demo · reader · alpha');
  assert.equal(note.text,'Keep the earlier change.');
  assert.doesNotMatch(briefing(first,app.data(),app.activity.list(),Date.now()).text,/earlier change/);
  assert.equal(h.calls.length+h.children.length+h.drafts.length,0);
  app.close();
  const reopened=await fixture(t,disk);
  await reopened.run('notes',note.text,o=>{
    assert(!o.items.some(i=>/linked checklist|Agent draft/.test(i.label)));
    return 'Review private reply';
  });
  assert.match(reopened.shown.at(-1),/reader.*alpha[\s\S]*Turn t1[\s\S]*earlier change/);
  await reopened.run('notes',note.text,'Open original source');
  assert.deepEqual(reopened.commands,[['ucli.nativeReview',a.id]]);
});

test('private reply commit rechecks trust, owner, cancellation, current turn and unread state',async t=>{
  const {binding}=require('../extension/assistant-store');
  const app=await fixture(t);
  await app.activity.record(question);
  const ref=binding(app.activity.list()[0]);
  const save=async(verify=()=>{})=>app.assistant.saveVoiceReply({ref,text:'Private answer',verify});
  await assert.rejects(save(),/trusted project/);
  app.editor.workspace.isTrusted=true;
  await app.projects.select(second.id);
  await assert.rejects(save(),/trusted project/);
  await app.projects.select(first.id);
  await assert.rejects(save(()=>{throw new Error('Stopped');}),/Stopped/);
  await app.activity.record(later);
  await assert.rejects(save(),/question changed/);
  await app.activity.markRead(later.id);
  await assert.rejects(app.assistant.saveVoiceReply({ref:binding(app.activity.list()[0]),text:'Answer',verify(){}}),/was read/);
  assert.equal(app.data()?.items.length||0,0);
});

test('offline digest picker highlights removed source text and shares reviewed delivery with the full result',async t=>{
  const now=Date.now(),writes=[];
  const job={id:'job',projectId:first.id,time:'08:00',zone:'UTC',weekdays:false,next:now+86400000,
    sources:['notes','activity']};
  const item={id:'deleted',kind:'note',text:'My original sentence',updated:now,projectId:first.id};
  const run={id:'run',...briefing(first,{items:[item]},[],now,job)};
  const disk=new Map([['ucli.assistant.v1',{jobs:[{...job,history:[run]}],items:[],held:[],snoozes:[],notify:[],delivered:[]}]]);
  const live={projectId:first.id,conversation:{id:'conversation',title:'Draft target'},draft:'Existing'};
  const services={snapshot:()=>live,appendDraft:async(...args)=>writes.push(args),
    models:{status:()=>({enabled:true,label:'Test model'}),send:()=>assert.fail('Unexpected model request')}};
  const app=await fixture(t,disk,undefined,undefined,services);
  const source=['schedules','Daily · 08:00 · UTC',localTime(now)];
  const select=o=>{
    assert(o.items.some(i=>i.label==='Request model summary…'&&i.description==='Test model'));
    return 'Offline digest…';
  };
  await app.run(...source,select,'Open offline digest');
  const text=app.shown.at(-1);
  assert.match(text,/\[Recent notes 1\].*My original sentence/);
  assert.match(text,/Unread activity · No matching items/);
  await app.run(...source,select,o=>{
    const entry=o.items.find(i=>i.label==='[Recent notes 1]');
    assert.equal(entry.description,'Current source unavailable');return entry;
  });
  assert.equal(app.shown.at(-1),run.text);
  const lines=run.text.split('\n'),n=lines.findIndex(line=>line.endsWith(item.text));
  assert.deepEqual(app.selections.at(-1),[n,0,n,lines[n].length]);
  const review=choice=>o=>{
    assert.equal(o.title,'Append offline digest to Agent?');
    assert(o.detail.includes(text)&&o.detail.includes('Draft target'));return choice;
  };
  await app.run(...source,select,'Preview digest in Agent draft…',review(undefined));
  assert.equal(app.data().jobs[0].history[0].delivery,undefined);
  await app.run(...source,select,'Preview digest in Agent draft…',o=>{
    live.draft='Changed';return review('Append')(o);
  });
  assert.equal(app.data().jobs[0].history[0].delivery.status,'failed');
  assert.deepEqual(writes,[]);
  await app.run(...source,select,'Retry digest handoff…',review('Append'));
  assert.deepEqual(writes,[[text,first.id,'briefing/run']]);
  assert.equal(app.data().jobs[0].history[0].text,run.text);
  app.close();
  const restart=await fixture(t,disk,undefined,undefined,services);
  await restart.run(...source,o=>{
    assert(!o.items.some(i=>i.label.includes('Preview in Agent')));
    return select(o);
  },o=>{
    assert(!o.items.some(i=>i.label.includes('handoff')||i.label.includes('Preview digest')));
    return 'Inspect generation and delivery';
  });
  assert.match(restart.shown.at(-1),/Offline digest · Added to the reviewed local draft/);
  assert.equal(writes.length,1);
});
