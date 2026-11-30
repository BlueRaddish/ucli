'use strict';
const vscode = require('vscode');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const {MINUTE,localTime,parseTime,quietAt,nextRun,effectiveDue,isDue,binding,sameEvent,
  briefing,makeRun,createStore} = require('./assistant-store');

const ui = vscode.window;
const plain = s => String(s||'').replace(/[\x00-\x1f\x7f]+/g,' ').replaceAll('$(','\\$(');
const oneLine = (s,max=120) => plain(s).slice(0,max);
const section = label => ({label:plain(label),kind:vscode.QuickPickItemKind.Separator});
const row = (label,action,description,detail) =>
  ({label:plain(label),description:plain(description),detail:plain(detail),action});
const choose = (title,items,placeHolder) => ui.showQuickPick(items,{
  title,placeHolder,matchOnDescription:true,matchOnDetail:true,ignoreFocusOut:true
});
const message = text => { void ui.showInformationMessage(text); };
const clock = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const ask = (title,prompt,value,validateInput) => ui.showInputBox({
  title,prompt,value,validateInput,ignoreFocusOut:true
});
const validTitle = s => !s.trim()||s.length>500 ? 'Enter 1–500 characters.' : undefined;
const rules = {task:'Due reminders',waiting:'Questions and permission requests',failed:'Failures',
  ended:'Ended turns',result:'Results',digest:'Local briefings'};
const openText = async content => ui.showTextDocument(await vscode.workspace.openTextDocument({
  content,language:'plaintext'}),{preview:true});

function createAssistant(context,{project,projects,activity,openAlert,openChat,appendDraft,refresh=()=>{},sessions,terminals,showSession}) {
  let stopped=false, ticking=false, lastError, lastQuiet;
  const store=createStore(context.workspaceState,()=>{
    refresh();
    require('./assistant-watch').syncWatch(context);
  });
  const getProject = id => {
    const owner = projects.list().find(p=>p.id===id);
    if(!owner)throw new Error('Reopen the original project folder to use this item.');
    return owner;
  };
  const selected = () => getProject(project()?.id);
  function display(p) {
    return projects.list().some(other=>other.id!==p.id && other.name===p.name)?
      path.join(path.basename(path.dirname(p.path)),p.name):p.name;
  }
  function lookup(list,id) {
    const found=list.find(i=>i.id===id);
    if(!found)throw new Error('This item is no longer available.');
    return found;
  }
  const visible = e => !store.read().snoozes.some(s=>s.until>Date.now()&&sameEvent(e,s.ref));
  function summary(scope) {
    const ids=new Set(projects.list().map(p=>p.id));
    const matches=item=>ids.has(item.projectId)&&(!scope||item.projectId===scope);
    const now=Date.now(),data=store.read();
    const due=data.items.filter(i=>matches(i)&&i.kind==='task'&&isDue(i,now)).length;
    const alerts=activity.list().filter(e=>matches(e)&&e.unread&&visible(e));
    const waiting=alerts.filter(e=>e.state==='waiting').length;
    const failed=alerts.filter(e=>e.state==='failed').length;
    const digests=data.jobs.filter(j=>matches(j)&&j.history[0]?.due&&!j.history[0]?.read).length;
    const count=alerts.length+due+digests;
    const parts=[[waiting,'waiting'],[failed,'failed'],[alerts.length-waiting-failed,'to review'],
      [due,'due'],[digests,'briefings']].filter(([n])=>n).map(([n,label])=>n+' '+label);
    if(quietAt(data.quiet,now))parts.push('Quiet hours');
    return {label:count?'Needs attention ('+count+')':'Assistant',due,detail:parts.join(' · ')||'Nothing due'};
  }
  async function tick(){
    if(ticking||stopped)return;
    ticking=true;
    try{
      const notify=await store.tick(projects.list,activity.list,Date.now());
      lastError=undefined;
      const quietNow=quietAt(store.read().quiet,Date.now());
      if(lastQuiet!==undefined&&lastQuiet!==quietNow)refresh();
      lastQuiet=quietNow;
      if(notify&&!stopped){
        const title=(notify.catchup?'Quiet hours ended. ':'')+notify.count+' item'+
          (notify.count===1?' needs':'s need')+' attention in UCLI.';
        void ui.showInformationMessage(title,'Review').then(value=>{
          if(value&&!stopped)void home().catch(err=>ui.showWarningMessage(err.message));
        });
      }
    }catch(err){
      if(lastError!==err.message){lastError=err.message;void ui.showWarningMessage('Assistant paused. '+lastError);}
    }finally{ticking=false;}
  }
  const timer=setInterval(tick,15000);
  context.subscriptions.push({dispose(){stopped=true;clearInterval(timer);}});
  void tick();

  async function attach(text,id) {
    const p=getProject(id);
    const choice=await ui.showInformationMessage('Append to the Agent draft in '+p.name+'?',
      {modal:true,detail:p.path+'\n\n'+text+'\n\nReview the editable draft before sending.'},'Append');
    if(choice!=='Append')return;
    if(project()?.id!==id)await projects.select(id);
    if(project()?.id!==id)throw new Error('The project changed. Nothing was attached.');
    await appendDraft(text,id);
  }
  function alertFor(ref) {
    getProject(ref.projectId);
    const e=activity.list().find(item=>sameEvent(item,ref));
    if(!e)throw new Error('This alert expired. No other session was selected.');
    return e;
  }
  async function snoozeTime() {
    const choice=await choose('Snooze until',[15,60,240,1440].map(n=>({
      label:n===15?'15 minutes':n===60?'1 hour':n===240?'4 hours':'24 hours',
      description:localTime(Date.now()+n*MINUTE),minutes:n
    })));
    return choice&&Date.now()+choice.minutes*MINUTE;
  }
  async function follow(ref){
    if(ref.type==='note')return itemMenu(lookup(store.read().items,ref.id));
    if(ref.type==='file'){
      const owner=getProject(ref.projectId);
      const uri=vscode.Uri.file(path.resolve(owner.path,ref.file));
      if(vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath!==owner.path)
        throw new Error('The source is outside this workspace.');
      const [root,target]=await Promise.all([fs.realpath(owner.path),fs.realpath(uri.fsPath)]);
      const relative=path.relative(root,target);
      if(path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep))
        throw new Error('The source moved outside the original project.');
      const doc=await vscode.workspace.openTextDocument(uri);
      const line=Math.max(0,Math.min(ref.line,doc.lineCount-1));
      return ui.showTextDocument(doc,{selection:new vscode.Range(line,0,line,0)});
    }
    return openAlert(alertFor(ref).id);
  }
  async function alertMenu(ref) {
    const e=alertFor(ref);
    const options=[
      row(e.state==='waiting'?'Review original prompt':'Open original activity',()=>follow(ref),
        e.source,'Only the native agent can approve, deny or accept a reply.'),
      row('Show alert details',()=>openText([e.title,getProject(e.projectId).path,e.source,
        localTime(e.at),'Session '+(e.sessionId||'unknown'),'Turn '+(e.turnId||'unknown'),
        e.detail,'Account, tool arguments and permissions must be verified in the original client.'].join('\n'))),
      row('Create linked reminder…',()=>edit('task',e.projectId,undefined,ref,e.title)),
      row('Save a private reply note…',()=>edit('note',e.projectId,undefined,ref),'Never sent automatically')
    ];
    if(e.unread){
      const awake=visible(e);
      options.push(row(awake?'Snooze in Assistant…':'End snooze',async()=>{
        const until=awake?await snoozeTime():0;
        if(awake&&!until)return;
        await store.update(s=>{
          if(!alertFor(ref).unread)throw new Error('The alert was already read.');
          s.snoozes=s.snoozes.filter(x=>!sameEvent(e,x.ref));
          if(until)s.snoozes.push({ref,until});
        });
        await tick();
      }));
      options.push(row('Dismiss alert',()=>activity.markRead(alertFor(ref).id),'Mark read only'));
    }
    const action=await choose(e.title+' · '+display(getProject(e.projectId)),options,'Choose an action for this exact alert');
    if(action)await action.action();
  }
  async function edit(kind,projectId,existing,source,seed='') {
    const owner=getProject(projectId);
    const task=kind==='task';
    const title=(existing?'Edit ':'New ')+(task?'reminder':'note')+' · '+display(owner);
    const text=await ask(title,task?'What needs doing?':'Saved locally in plain text. Leave secrets out.',
      existing?.text||seed,validTitle);
    if(text===undefined)return;
    let due=null;
    if(task){
      const when=await ask(title,'Local time YYYY-MM-DD HH:mm, or leave empty for an undated checklist item',
        existing?.due?localTime(existing.due):'',
        v=>v&&!parseTime(v)?'Enter a valid local date and time, e.g. '+localTime(Date.now()+3600000):undefined);
      if(when===undefined)return;
      due=when?parseTime(when):null;
    }
    await store.update(s=>{
      getProject(projectId);
      if(existing){
        const record=lookup(s.items,existing.id);
        if(record.updated!==existing.updated)throw new Error('The note or reminder changed. Reopen it first.');
        if(record.due!==due)record.snooze=null;
        Object.assign(record,{text:text.trim(),updated:Date.now(),due});
      }else{
        if(source&&!source.type)alertFor(source);
        s.items.unshift({kind,id:randomUUID(),projectId,text:text.trim(),updated:Date.now(),due,source,done:false});
      }
    });
    await tick();
    message(task?'Reminder saved.':'Note saved.');
  }
  async function itemMenu(item) {
    const p=getProject(item.projectId);
    const change=async patch=>{
      await store.update(s=>{
        const current=lookup(s.items,item.id);
        if(current.updated!==item.updated)throw new Error('This item changed. Reopen it first.');
        Object.assign(current,patch,{updated:Date.now()});
      });await tick();
    };
    const actions=[row('Edit…',()=>edit(item.kind,p.id,item))];
    if(item.kind==='task'){
      actions.unshift(row(item.done?'Reopen reminder':'Complete reminder',()=>change({done:!item.done,snooze:null})));
      if(!item.done){
        actions.push(row('Snooze…',async()=>{const until=await snoozeTime();if(until)await change({snooze:until});}));
        if(item.snooze)actions.push(row('Clear snooze',()=>change({snooze:null})));
      }
    }else{
      actions.push(row('Make a linked checklist item…',
        ()=>edit('task',p.id,undefined,{type:'note',id:item.id},item.text)));
    }
    if(item.source)actions.push(row('Open original source',()=>follow(item.source),
      item.source.title||item.source.file||'Linked note'));
    if(!item.source?.paneId)actions.push(row('Preview in Agent draft…',()=>attach(item.text,p.id)));
    actions.push(row('Delete…',async()=>{
      if(await ui.showWarningMessage('Delete this item?',{modal:true,detail:item.text},'Delete')==='Delete'){
        await store.update(s=>{s.items=s.items.filter(i=>i.id!==item.id);});await tick();
      }
    }));
    const answer=await choose(display(p)+' · '+oneLine(item.text),actions,item.text);
    if(answer)await answer.action();
  }

  async function editSchedule(projectId,existing) {
    const p=getProject(projectId);
    const title='Local briefing · '+display(p);
    const time=await ask(title,'Local time HH:mm',existing?.time||'09:00',
      v=>clock(v)?undefined:'Use a 24-hour time, for example 09:00.');
    if(time===undefined)return;
    const frequency=await choose(title,[{label:'Every weekday',weekdays:true},{label:'Every day',weekdays:false}]);
    if(!frequency)return;
    const schedule={time,weekdays:frequency.weekdays};
    schedule.next=nextRun(schedule,Date.now());
    const detail=[p.path,frequency.label+' at '+time+' · '+Intl.DateTimeFormat().resolvedOptions().timeZone,
      'Next occurrence '+localTime(schedule.next),
      'Summarize unread activity, reminders and recent local notes. No model or external delivery.',
      'Runs in this workspace while open. Missed occurrences combine into one briefing on reopen.'].join('\n\n');
    if(await ui.showInformationMessage('Save this local schedule?',{modal:true,detail},'Save')!=='Save')return;
    await store.update(s=>{
      getProject(p.id);
      if(s.jobs.some(j=>j.projectId===p.id && j.id!==existing?.id && j.time===time))
        throw new Error('This project already has a briefing at that time.');
      if(existing)Object.assign(lookup(s.jobs,existing.id),schedule);
      else s.jobs.unshift({id:randomUUID(),projectId:p.id,history:[],paused:false,...schedule});
    });
    message('Schedule saved. View results in Assistant → Schedules.');
  }
  async function viewBriefing(p,run) {
    const actions=[row('Open full briefing',()=>openText(run.text),'Local text'),
      row('Preview in Agent draft…',()=>attach(run.text,p.id))];
    const sources=[];
    for(const source of run.refs){
      if(source.kind==='alert'){
        sources.push(row(source.ref.title,()=>alertMenu(source.ref),source.ref.source,
          'Recorded '+localTime(source.ref.at)));
      }else{
        const item=store.read().items.find(i=>i.id===source.id&&i.projectId===p.id);
        if(item)sources.push(row(item.text,()=>itemMenu(item),item.kind,'Current version'));
      }
    }
    if(sources.length)actions.push(section('Sources'),...sources);
    const choice=await choose('Briefing · '+display(p)+' · '+localTime(run.at),actions,'View full text or inspect a source');
    if(choice)await choice.action();
  }
  function scheduleLabel(job) {
    return (job.weekdays?'Weekdays':'Daily')+' · '+job.time+(job.paused?' · Paused':'');
  }
  async function scheduleMenu(job) {
    const p=getProject(job.projectId);
    const options=[
      row('Run now',async()=>{
        const result=await store.update(s=>makeRun(lookup(s.jobs,job.id),getProject(p.id),s,activity.list(),Date.now(),true));
        await viewBriefing(p,result);
      },'One extra briefing','The next scheduled time stays unchanged.'),
      row('Inspect schedule',()=>openText([display(p),p.path,scheduleLabel(job),
        'Host · This editor workspace on this computer',
        'Local time · '+Intl.DateTimeFormat().resolvedOptions().timeZone,
        job.paused?'Paused':'Next · '+localTime(job.next),
        'Inputs · Unread alerts, reminders and saved local notes',
        'Processing · Local summary without a model',
        'Delivery · Assistant → Schedules, up to eight recent results',
        'When closed · One catch-up on next open',
        'Last result · '+(job.history.length?localTime(job.history[0].at):'No runs yet')].join('\n'))),
      row('Edit time and frequency…',()=>editSchedule(p.id,job)),
      row(job.paused?'Resume':'Pause',()=>store.update(s=>{
        const target=lookup(s.jobs,job.id);
        target.paused=!job.paused;
        if(!target.paused)target.next=nextRun(target,Date.now());
      })),
      row('Delete schedule and results…',async()=>{
        if(await ui.showWarningMessage('Delete this schedule and its local history?',
          {modal:true,detail:p.path+'\n'+scheduleLabel(job)},'Delete')==='Delete'){
          await store.update(s=>{s.jobs=s.jobs.filter(j=>j.id!==job.id);});
        }
      })
    ];
    if(job.history.length)options.push(section('Saved briefings'));
    for(const run of job.history)options.push(row(localTime(run.at),async()=>{
      await store.update(s=>{lookup(lookup(s.jobs,job.id).history,run.id).read=true;});
      await viewBriefing(p,run);
    },run.due?'Scheduled '+localTime(run.due):'Manual',run.refs.length+' sources'));
    const choice=await choose(display(p)+' · '+scheduleLabel(job),options,'Local time · This workspace only');
    if(choice)await choice.action();
  }

  async function quiet() {
    const data=store.read();
    const options=[
      row('Set quiet hours…',async()=>{
        const read=(label,initial)=>ask('Quiet hours',label,initial,v=>clock(v)?undefined:'Use local time HH:mm.');
        const start=await read('Start, local time',data.quiet?.start||'22:00');
        if(!start)return;
        const end=await read('End, local time',data.quiet?.end||'08:00');
        if(!end)return;
        if(start===end)throw new Error('Use different start and end times.');
        await store.update(s=>{s.quiet={start,end};});
      },data.quiet?data.quiet.start+'–'+data.quiet.end:'Off','Quiet hours suppress Assistant notifications only.'),
      row('Choose notification types…',async()=>{
        const picked=await ui.showQuickPick(Object.entries(rules).map(([key,label])=>({
          label,key,picked:data.notify.includes(key)
        })),{title:'Show editor notifications',canPickMany:true,
          placeHolder:'Uncheck all for Assistant only. Existing agent Inbox items remain available.'});
        if(picked)await store.update(s=>{s.notify=picked.map(i=>i.key);});
      },data.notify.length+' enabled','One grouped catch-up after quiet hours')
    ];
    if(data.quiet)options.push(row('Turn off quiet hours',()=>store.update(s=>{s.quiet=null;})));
    const selected=await choose('Assistant delivery',options,'Applies in this workspace while the editor is open');
    if(selected){await selected.action();await tick();refresh();}
  }

  function captureSelection(p) {
    const editor=ui.activeTextEditor;
    if(!editor||editor.selection.isEmpty||editor.document.uri.scheme!=='file'||
       vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath!==p.path)return;
    const file=path.relative(p.path,editor.document.uri.fsPath);
    const source={type:'file',projectId:p.id,file,line:editor.selection.start.line};
    if(editor.document.offsetAt(editor.selection.end)-editor.document.offsetAt(editor.selection.start)>500)return;
    const text=editor.document.getText(editor.selection).replace(/\s+/g,' ').trim();
    return text?{source,text}:undefined;
  }
  function itemRow(item) {
    const due=effectiveDue(item);
    const suffix=item.done?'Completed':item.kind==='note'?'Updated '+localTime(item.updated):
      due?(item.snooze?'Snoozed to ':isDue(item,Date.now())?'Due · ':'')+localTime(due):'No deadline';
    return row(item.text,()=>itemMenu(item),suffix,display(getProject(item.projectId))+
      (item.source?' · '+(item.source.title||item.source.file||'Linked note'):''));
  }
  function scheduleRow(job) {
    return row(scheduleLabel(job),()=>scheduleMenu(job),job.paused?'Paused':'Next '+localTime(job.next),
      display(getProject(job.projectId))+(job.history.length?' · Last '+localTime(job.history[0].at):' · No runs yet'));
  }
  async function collection(kind) {
    const p=selected(), data=store.read(),limit=p.id;
    const options=[];
    if(kind==='job'){
      options.push(row('Schedule a local briefing…',()=>editSchedule(p.id)),
        row('Preview a briefing now',()=>viewBriefing(p,briefing(p,store.read(),activity.list(),Date.now())),
          'No model','Unread activity, due reminders, next actions and recent notes'));
      options.push(...data.jobs.filter(j=>j.projectId===limit).map(scheduleRow));
    }else{
      const task=kind==='task';
      options.push(row(task?'New reminder or checklist item…':'New local note…',()=>edit(kind,p.id)));
      if(!task)options.push(row('Browse Markdown folder…',()=>require('./assistant-markdown').browse(p,attach),
        'Select a local folder','Search filenames, open the original or preview a draft excerpt.'));
      const capture=captureSelection(p);
      if(capture)options.push(row('Use selected text…',()=>edit(kind,p.id,undefined,capture.source,capture.text),
        capture.source.file,oneLine(capture.text)));
      const values=data.items.filter(i=>i.kind===kind&&i.projectId===limit);
      if(task){
        const open=values.filter(i=>!i.done).sort((a,b)=>(effectiveDue(a)||Infinity)-(effectiveDue(b)||Infinity));
        const done=values.filter(i=>i.done).sort((a,b)=>b.updated-a.updated);
        if(open.length)options.push(section('Open'),...open.map(itemRow));
        if(done.length)options.push(section('Completed'),...done.map(itemRow));
      }else options.push(...values.sort((a,b)=>b.updated-a.updated).map(itemRow));
    }
    const title={job:'Schedules',task:'Reminders',note:'Local notes'}[kind];
    const choice=await choose(title+' · '+display(p),options,'Search this project or choose an action');
    if(choice)await choice.action();
  }
  const notes=()=>collection('note'),reminders=()=>collection('task'),schedules=()=>collection('job');


  async function home(scope) {
    await tick();
    const p=selected(),data=store.read(),all=projects.list();
    const filtered=scope===p.id;
    const options=[],now=Date.now(),events=activity.list();
    const summaryText=summary(filtered?p.id:undefined).detail;
    for(const owner of all.filter(r=>!filtered||r.id===p.id)){
      const alerts=events.filter(e=>e.projectId===owner.id&&e.unread);
      const tasks=data.items.filter(i=>i.projectId===owner.id&&i.kind==='task'&&!i.done);
      const jobs=data.jobs.filter(j=>j.projectId===owner.id);
      const notes=data.items.filter(i=>i.projectId===owner.id&&i.kind==='note');
      const items=[];
      for(const kind of ['waiting','failed','result','ended']){
        for(const e of alerts.filter(e=>e.state===kind&&visible(e))){
          const next=kind==='waiting'?'Review prompt':kind==='failed'?'Inspect failure':'Review result';
          items.push(row(e.title,()=>alertMenu(binding(e)),next,e.source+' · '+localTime(e.at)));
        }
      }
      items.push(...tasks.filter(i=>isDue(i,now)).sort((a,b)=>effectiveDue(a)-effectiveDue(b)).map(itemRow));
      for(const job of jobs){
        const run=job.history[0];
        if(run?.due&&!run.read)items.push(row('Briefing ready',()=>scheduleMenu(job),localTime(run.at)));
      }
      const recent=new Set();
      for(const e of events.filter(e=>e.projectId===owner.id&&e.state!=='log')){
        if(recent.has(e.paneId))continue;
        recent.add(e.paneId);
        if(e.state==='running')items.push(row(e.title,()=>follow(binding(e)),'Last reported running',
          e.source+' · '+localTime(e.at)+' · Verify in the original terminal'));
      }
      for(const snooze of data.snoozes.filter(s=>s.ref.projectId===owner.id&&s.until>now)){
        const e=alerts.find(e=>sameEvent(e,snooze.ref));
        if(e)items.push(row(e.title,()=>alertMenu(snooze.ref),'Snoozed to '+localTime(snooze.until)));
      }
      if(items.length || owner.id===p.id){
        options.push(section(display(owner)+' · '+(owner.branch||owner.path)),...items);
      }
      if(owner.id===p.id){
        options.push(...tasks.filter(i=>!isDue(i,now))
          .sort((a,b)=>(effectiveDue(a)||Infinity)-(effectiveDue(b)||Infinity)).slice(0,3).map(itemRow));
        options.push(...jobs.filter(j=>!j.paused).sort((a,b)=>a.next-b.next).slice(0,2).map(scheduleRow));
        options.push(...notes.sort((a,b)=>b.updated-a.updated).slice(0,2).map(itemRow));
      }
    }
    options.push(section('Manage · '+display(p)),
      row('New reminder…',()=>edit('task',p.id)),
      row('Reminders and checklist',reminders,'Edit, snooze or complete'),
      row('Notes',notes,'Search or capture a selection'),
      row('Schedules',schedules,'Recurring local briefings'),
      row('Quiet hours and notifications',quiet,data.quiet?data.quiet.start+'–'+data.quiet.end:'No quiet hours'),
      row('Reminder watch…',()=>vscode.commands.executeCommand('ucli.watch'),'Optional 24-hour offline receipts'),
      row('Computer usage',()=>require('./assistant-resources').resources({sessions,terminals,projects,showSession}),
        'One local sample'),
      row('Return to Agent',()=>openChat()));
    if(all.length>1){
      options.push(row(filtered?'Include all projects':'Only this project',()=>home(filtered?undefined:p.id)));
      options.push(row('Switch project…',async()=>{
        await projects.select();await home();
      }));
    }
    const choice=await choose('What needs me? · '+summaryText,options,
      'Search work or choose an action · Local to this editor workspace');
    if(choice)await choice.action();
  }
  return {home,reminders,quiet,notes,schedules,status:()=>summary(),visible};
}
module.exports={createAssistant};
