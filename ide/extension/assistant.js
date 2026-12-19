'use strict';
const vscode = require('vscode');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const {windowsDelivery}=require('./assistant-notify');
const {current:nativeCurrent}=require('./workNative');
const {questionCurrent}=require('./voice-review');
const {deliveryRequest,deferDelivery,MINUTE,localTime,parseTime,quietAt,nextRun,effectiveDue,isDue,binding,sameEvent,
  briefing,makeRun,createStore,recipe,sourceLabels} = require('./assistant-store');
const {canDeliver,deliveryLabel,deliver}=require('./assistant-delivery');
const {offlineDigest,validTopic}=require('./assistant-digest');
const {localZone,canonicalZone,zoneTime,missed,skipMissed,logReceipt,claimStore,modelPrompt,summaryAttempt,summarize}=require('./assistant-schedule');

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
const alertSource=e=>[e.source,e.actor||binding(e).actor].filter(Boolean).join(' · ');
const historical=(events,e)=>e.native&&e.state==='waiting'&&!nativeCurrent(events,e);
function createAssistant(context,{project,projects,activity,openAlert,openChat,appendDraft,snapshot,refresh=()=>{},sessions,terminals,showSession,browserProfiles,models,speakResult,windows=windowsDelivery()}) {
  // Reports and private replies should never enter the unsaved-file backup
  // flow just because someone inspected them.
  const reports=new Map(),scheme='ucli-report';
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(scheme,{
    provideTextDocumentContent:uri=>reports.get(uri.path)??'Reopen this report in Assistant.'
  }),vscode.workspace.onDidCloseTextDocument(doc=>{
    if(doc.uri.scheme===scheme)reports.delete(doc.uri.path);
  }));
  async function openText(content,citation){
    const uri=vscode.Uri.from({scheme,path:'/Assistant report '+randomUUID()+'.txt'});
    reports.set(uri.path,content);
    try{
      const doc=await vscode.workspace.openTextDocument(uri);
      const options={preview:true};
      if(citation){
        if(doc.lineAt(citation.line).text!==citation.raw)throw new Error('Open the full briefing to inspect this entry.');
        options.selection=new vscode.Range(citation.line,0,citation.line,citation.raw.length);
      }
      return await ui.showTextDocument(doc,options);
    }catch(error){reports.delete(uri.path);throw error;}
  }
  let stopped=false, ticking=false, lastError, lastQuiet;
  const allowWindows=()=>process.platform==='win32'&&vscode.workspace.isTrusted&&!vscode.env?.remoteName;
  const transferring=new Set();
  const claims=context.storageUri?.scheme==='file'?claimStore(context.storageUri.fsPath):undefined;
  const store=createStore(context.workspaceState,()=>{
    refresh();
    require('./assistant-watch').syncWatch(context);
  },claims);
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
    const events=activity.list();
    const alerts=events.filter(e=>matches(e)&&e.unread&&visible(e));
    const waiting=alerts.filter(e=>e.state==='waiting'&&!historical(events,e)).length;
    const failed=alerts.filter(e=>e.state==='failed').length;
    const digests=data.jobs.filter(matches).flatMap(j=>j.history).filter(r=>r.due&&!r.read).length;
    const recoveries=data.jobs.filter(j=>matches(j)&&!j.paused&&(j.failure||missed(j,now))).length;
    const count=alerts.length+due+digests+recoveries;
    const parts=[[waiting,'waiting'],[failed,'failed'],[alerts.length-waiting-failed,'to review'],
      [due,'due'],[digests,'briefings'],[recoveries,'schedules to review']].filter(([n])=>n).map(([n,label])=>n+' '+label);
    if(quietAt(data.quiet,now))parts.push('Quiet hours');
    return {label:count?'Needs attention ('+count+')':'Assistant',due,detail:parts.join(' · ')||'Nothing due'};
  }
  function recheck(batch){
    return deliveryRequest(batch,store.read(),projects.list(),activity.list(),Date.now(),delayed=>{
      void store.update(s=>deferDelivery(s,delayed)).catch(()=>{
        if(!stopped)void ui.showWarningMessage('Could not save the quiet-hours summary. Review pending items in Assistant.');
      });
    });
  }
  async function tick(){
    if(ticking||stopped)return;
    ticking=true;
    try{
      const notify=await store.tick(projects.list,activity.list,Date.now(),true);
      lastError=undefined;
      const quietNow=quietAt(store.read().quiet,Date.now());
      if(lastQuiet!==undefined&&lastQuiet!==quietNow)refresh();
      lastQuiet=quietNow;
      if(notify?.windows&&!stopped&&allowWindows()){
        windows.send(()=>stopped||!allowWindows()?{count:0,cue:false}:recheck(notify.windows));
      }
      if(notify?.editor&&!stopped){
        const {count}=recheck({editor:notify.editor});
        if(!count)return;
        const title=(notify.catchup&&!quietNow?'Quiet hours ended. ':'')+count+' item'+
          (count===1?' needs':'s need')+' attention in UCLI.';
        void ui.showInformationMessage(title,'Review').then(value=>{
          if(value&&!stopped)void home().catch(err=>ui.showWarningMessage(err.message));
        });
      }
    }catch(err){
      if(lastError!==err.message){lastError=err.message;void ui.showWarningMessage('Assistant paused. '+lastError);}
    }finally{ticking=false;}
  }
  const timer=setInterval(tick,15000);
  context.subscriptions.push({dispose(){stopped=true;clearInterval(timer);windows.dispose();}});
  void tick();

  async function attach(text,id,verify) {
    const p=getProject(id);
    const choice=await ui.showInformationMessage('Append to the Agent draft in '+p.name+'?',
      {modal:true,detail:p.path+'\n\n'+text+'\n\nReview the editable draft before sending.'},'Append');
    if(choice!=='Append')return;
    if(project()?.id!==id)await projects.select(id);
    if(project()?.id!==id)throw new Error('The project changed. Nothing was attached.');
    await verify?.();
    if(project()?.id!==id)throw new Error('The project changed. Nothing was attached.');
    await appendDraft(text,id);
  }
  function alertFor(ref) {
    getProject(ref.projectId);
    const e=activity.list().find(item=>sameEvent(item,ref));
    if(!e)throw new Error('This alert expired. No other session was selected.');
    return e;
  }
  async function saveVoiceReply({ref,text,verify}) {
    if(typeof text!=='string'||validTitle(text))throw new Error('Keep a private reply to 1–500 characters.');
    await store.update(state=>{
      verify();
      const owner=getProject(ref.projectId);
      if(!vscode.workspace.isTrusted||project()?.id!==owner.id||project()?.path!==owner.path)
        throw new Error('Reopen Voice in the original trusted project.');
      const event=alertFor(ref);
      if(!questionCurrent(activity.list(),ref,sameEvent))
        throw new Error('The question changed or was read. Review the current question.');
      if(state.items.some(i=>i.kind==='note'&&i.text===text.trim()&&sameEvent(event,i.source)))
        throw new Error('This private reply is already saved in Notes.');
      state.items.unshift({kind:'note',id:randomUUID(),projectId:owner.id,text:text.trim(),
        updated:Date.now(),due:null,source:binding(event),done:false});
    });
  }
  async function snoozeTime() {
    const choice=await choose('Snooze until',[15,60,240,1440].map(n=>({
      label:n===15?'15 minutes':n===60?'1 hour':n===240?'4 hours':'24 hours',
      description:localTime(Date.now()+n*MINUTE),minutes:n
    })));
    return choice&&Date.now()+choice.minutes*MINUTE;
  }
  async function follow(ref){
    if(ref.type==='note'){
      const note=lookup(store.read().items,ref.id);
      if(note.kind!=='note'||(ref.projectId&&note.projectId!==ref.projectId)||note.source?.paneId)
        throw new Error('This note is no longer available.');
      return itemMenu(note);
    }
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
    const check=()=>{
      const e=alertFor(ref);
      if(e.state==='waiting'){
        const events=activity.list();
        const stillCurrent=e.source==='Claude Code'?nativeCurrent(events,e):
          sameEvent(events.find(a=>a.projectId===e.projectId&&a.paneId===e.paneId&&a.state!=='log'),ref);
        if(!stillCurrent)
          throw new Error('This prompt was superseded. Inspect its saved details or choose the current prompt.');
      }
      return e;
    };
    check();
    if(project()?.id!==ref.projectId)await projects.select(ref.projectId);
    if(project()?.id!==ref.projectId)throw new Error('The project changed. Reopen the original alert.');
    const event=check();
    if(event.source==='Claude Code'&&event.state==='waiting')
      return vscode.commands.executeCommand('ucli.nativeReview',event.id);
    return openAlert(event.id);
  }
  async function alertMenu(ref) {
    const e=alertFor(ref),expired=historical(activity.list(),e);
    const options=[
      row('Show alert details',()=>openText([e.title,getProject(e.projectId).path,alertSource(e),
        localTime(e.at),'Session '+(e.sessionId||'unknown'),'Turn '+(e.turnId||'unknown'),
        e.detail,'Account, tool arguments and permissions must be verified in the original client.'].join('\n')),
        expired?'Historical request · '+alertSource(e):undefined),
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
    if(!expired)options.unshift(row(e.state==='waiting'?'Review original prompt':'Open original activity',
      ()=>follow(ref),alertSource(e),'Only the native agent can approve, deny or accept a reply.'));
    const action=await choose(e.title+' · '+display(getProject(e.projectId)),options,'Choose an action for this exact alert');
    if(action)await action.action();
  }
  // Stage only submitted titles. Interrupting the date prompt never updates the
  // original item or creates a second live deadline.
  function editActions(p,draft){
    const resume=()=>{
      const item=draft.itemId?lookup(store.read().items,draft.itemId):undefined;
      if(item&&item.updated!==draft.revision)
        throw new Error('The original reminder changed. Discard the unfinished edit and reopen the reminder.');
      return edit('task',p.id,item,draft.source,draft.text,draft);
    };
    const source=draft.source;
    const missing=source&&!draft.itemId&&(source.type==='note'?
      !store.read().items.some(i=>i.id===source.id&&i.projectId===p.id):
      !source.type&&!activity.list().some(e=>sameEvent(e,source)));
    return [
      missing?row('Recover without missing source…',()=>edit('task',p.id,undefined,undefined,draft.text,draft),
        'Create an unlinked reminder',draft.text):
        row('Resume unfinished reminder…',resume,localTime(draft.at),draft.text),
      row('Discard unfinished reminder…',async()=>{
        if(await ui.showWarningMessage('Discard this unfinished change?',{modal:true,detail:draft.text},'Discard')==='Discard')
          await store.update(s=>{s.edits=s.edits.filter(e=>e.id!==draft.id);});
      },'Keep the original',draft.text)
    ];
  }
  async function edit(kind,projectId,existing,source,seed='',resuming) {
    const owner=getProject(projectId);
    const task=kind==='task';
    const title=(existing?'Edit ':'New ')+(task?'reminder':'note')+' · '+display(owner);
    const text=await ask(title,task?'What needs doing? Enter saves an unfinished title locally.':'Saved locally in plain text. Leave secrets out.',
      resuming?.text||existing?.text||seed,validTitle);
    if(text===undefined)return;
    let due=null,stage;
    if(task){
      stage={id:randomUUID(),projectId,itemId:existing?.id,revision:existing?.updated,source,text:text.trim(),at:Date.now()};
      await store.update(s=>{
        getProject(projectId);
        if(existing&&lookup(s.items,existing.id).updated!==existing.updated)
          throw new Error('The reminder changed. Reopen it first.');
        s.edits??=[];
        if(resuming)lookup(s.edits,resuming.id);
        s.edits=s.edits.filter(e=>e.id!==resuming?.id);
        if(s.edits.length>=12)throw new Error('Resume or discard an unfinished reminder before adding another.');
        if(existing&&s.edits.some(e=>e.itemId===existing.id))
          throw new Error('Resume the unfinished change in Reminders first.');
        s.edits.unshift(stage);
      });
      const when=await ask(title,'Local time YYYY-MM-DD HH:mm, or leave empty for an undated checklist item. Esc keeps the title.',
        existing?.due?localTime(existing.due):'',
        v=>v&&!parseTime(v)?'Enter a valid local date and time, e.g. '+localTime(Date.now()+3600000):undefined);
      if(when===undefined){message('Unfinished change saved in Reminders.');return;}
      due=when?parseTime(when):null;
    }
    await store.update(s=>{
      getProject(projectId);
      if(stage){
        lookup(s.edits,stage.id);
        s.edits=s.edits.filter(e=>e.id!==stage.id);
      }
      if(existing){
        const record=lookup(s.items,existing.id);
        if(record.updated!==existing.updated)throw new Error('The note or reminder changed. Reopen it first.');
        if(record.due!==due)record.snooze=null;
        Object.assign(record,{text:text.trim(),updated:Math.max(record.updated+1,Date.now()),due});
      }else{
        if(source&&!source.type)alertFor(source);
        if(source?.type==='note'){
          const note=lookup(s.items,source.id);
          if(note.kind!=='note'||note.projectId!==projectId||note.source?.paneId)
            throw new Error('The original note is unavailable.');
        }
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
        Object.assign(current,patch,{updated:Math.max(current.updated+1,Date.now())});
      });await tick();
    };
    const actions=[row('Edit…',()=>edit(item.kind,p.id,item))];
    if(item.kind==='task'){
      actions.unshift(row(item.done?'Reopen reminder':'Complete reminder',()=>change({done:!item.done,snooze:null})));
      if(!item.done){
        actions.push(row('Snooze…',async()=>{const until=await snoozeTime();if(until)await change({snooze:until});}));
        if(item.snooze)actions.push(row('Clear snooze',()=>change({snooze:null})));
      }
    }else if(item.source?.paneId){
      const ref=item.source;
      actions.push(row('Review private reply',()=>openText([
        'Local reply note · '+p.path,alertSource(ref)+' · '+localTime(ref.at),ref.title,
        'Session '+(ref.sessionId||'unknown'),'Turn '+(ref.turnId||'unknown'),'',
        item.text,'','Review the original prompt in the native client. Nothing has been sent.'
      ].join('\n')),ref.source,'Private · Excluded from briefings and Agent drafts'));
    }else{
      actions.push(row('Make a linked checklist item…',
        ()=>edit('task',p.id,undefined,{type:'note',id:item.id,projectId:p.id},item.text)));
    }
    if(item.source)actions.push(row('Open original source',()=>follow(item.source),
      item.source.title||item.source.file||'Linked note'));
    if(!item.source?.paneId)actions.push(row('Preview in Agent draft…',()=>attach(item.text,p.id)));
    actions.push(row('Delete…',async()=>{
      if(await ui.showWarningMessage('Delete this item?',{modal:true,detail:item.text},'Delete')==='Delete'){
        await store.update(s=>{
          if(lookup(s.items,item.id).updated!==item.updated)throw new Error('The item changed. Reopen it first.');
          s.items=s.items.filter(i=>i.id!==item.id);
          if(s.edits)s.edits=s.edits.filter(e=>e.itemId!==item.id);
        });await tick();
      }
    }));
    const answer=await choose(display(p)+' · '+oneLine(item.text),actions,item.text);
    if(answer)await answer.action();
  }

  const inputLabel=job=>recipe(job).sources.map(k=>sourceLabels[k]).join(', ')||'No supported sources';
  async function configure(existing){
    const prior=recipe(existing);
    const choices=await ui.showQuickPick(Object.entries(sourceLabels).map(([key,label])=>({
      label,key,picked:prior.sources.includes(key)
    })),{canPickMany:true,title:'Local briefing sources',placeHolder:'Select one or more sections for this project'});
    if(!choices)return;
    if(!choices.length)throw new Error('Choose at least one briefing source.');
    const instructions=await ask('Briefing instructions',
      'Optional review note included verbatim. It does not run a model or command.',prior.instructions,
      v=>v.length>500?'Use up to 500 characters.':undefined);
    if(instructions===undefined)return;
    return {sources:choices.map(i=>i.key),instructions:instructions.trim()};
  }
  function draftTarget(id){
    if(project()?.id!==id)return;
    const live=snapshot?.();
    if(live&&live.projectId!==id)return;
    const saved=context.workspaceState.get('ucli.book.'+id);
    const conversation=live?live.conversation:saved?.conversations?.find(c=>c.id===saved.currentID);
    return {id:conversation?.id||'',title:conversation?.title||'New conversation',
      draft:live?live.draft||'':conversation?.draft||saved?.scratch||''};
  }
  async function handoff(p,jobId,run,digestText,topic){
    if(project()?.id!==p.id)throw new Error('Switch to the original project before reviewing this draft.');
    const reviewed=draftTarget(p.id);
    if(!reviewed)throw new Error('The draft changed. Review this briefing in its original project.');
    const detail=[p.path,'Conversation · '+reviewed.title,
      'Choose one draft handoff for this run. The full briefing and its digest share a receipt.',
      'The draft stays editable. No prompt will be sent.',digestText||run.text].join('\n\n');
    const title=digestText?'Append offline digest to Agent?':'Append briefing to Agent?';
    if(await ui.showInformationMessage(title,{modal:true,detail},'Append')!=='Append')return;
    if(transferring.has(run.id))throw new Error('A transfer for this briefing is in progress.');
    transferring.add(run.id);
    let result;
    try{result=await deliver({store,projectId:p.id,jobId,run,reviewed,digestText,topic,target:()=>draftTarget(p.id),appendDraft});}
    finally{transferring.delete(run.id);}
    if(result.status==='delivered')message(result.detail);
    else void ui.showWarningMessage(result.detail);
  }
  const runInfo=run=>[
    'Receipt · '+(run.id||'Unsaved preview'),
    'Created · '+zoneTime(run.at,run.zone)+' · '+(run.zone||localZone()),
    run.due?'Occurrence · '+zoneTime(run.due,run.zone)+' · '+(run.status||'scheduled'):'Manual run',
    'Generation · Saved locally without a model',
    run.speech?'Voice · Reserved '+localTime(run.speech.at)+' · Playback completion unconfirmed':'',
    'Sources · '+inputLabel(run),
    ...(run.coverage||[]).map(c=>sourceLabels[c.key]+' · '+c.shown+' of '+c.count+
      (!c.count?' · No matching items':c.shown<c.count?' · Partial section':'')),
    run.modelReview?'Optional model review · '+run.modelReview.label+' · '+run.modelReview.status:'',
    'Review instructions · '+(run.instructions||'None'),
    'Draft handoff · '+(run.delivery?deliveryLabel(run):'Not requested'),
    run.delivery?'Attempts · '+run.delivery.attempts+' · '+localTime(run.delivery.at):'',
    run.delivery?'Conversation · '+(run.delivery.conversation||'New conversation'):'',
    run.delivery?.detail||'',
    run.delivery?.status==='pending'?'Check the original draft. No automatic retry.':''
  ].filter(Boolean).join('\n');
  async function editSchedule(projectId,existing) {
    const p=getProject(projectId);
    const title='Local briefing · '+display(p);
    const zone=existing?.zone||localZone();
    const time=await ask(title,'Time HH:mm · '+zone,existing?.time||'09:00',
      v=>clock(v)?undefined:'Use a 24-hour time, for example 09:00.');
    if(time===undefined)return;
    const frequencies=[{label:'Every weekday',weekdays:true},{label:'Every day',weekdays:false}];
    if(existing?.weekdays===false)frequencies.reverse();
    const frequency=await choose(title,frequencies);
    if(!frequency)return;
    const inputs=await configure(existing);
    if(!inputs)return;
    const recovery=existing?existing.recovery||'auto':'review';
    const schedule={time,zone,recovery,weekdays:frequency.weekdays,...inputs};
    const sameTiming=existing?.time===time&&existing.weekdays===schedule.weekdays;
    schedule.next=sameTiming?existing.next:nextRun(schedule,Date.now());
    const detail=[p.path,frequency.label+' at '+time+' · '+zone,
      existing?.paused?'Remains paused':'Next occurrence '+zoneTime(schedule.next,zone),
      'Sources · '+inputLabel(schedule),
      'Instructions · '+(schedule.instructions||'None'),
      'Local text only. Agent drafts require separate confirmation.',
      'Runs in this workspace while open.',
      recovery==='review'?'Missed by five minutes or more · Review before recovery':'Missed runs combine into one local briefing.',
      existing&&!sameTiming&&existing.next<=Date.now()?'Changing timing skips the overdue occurrence.':''].join('\n\n');
    if(await ui.showInformationMessage('Save this local schedule?',{modal:true,detail},'Save')!=='Save')return;
    await store.update(s=>{
      getProject(p.id);
      if(s.jobs.some(j=>j.projectId===p.id && j.id!==existing?.id && j.time===time && (j.zone||localZone())===zone))
        throw new Error('This project already has a briefing at that time.');
      if(existing){
        const target=currentJob(s,existing);
        if(!sameTiming&&target.next<=Date.now())logReceipt(target,{status:'rescheduled',at:Date.now(),due:target.next});
        Object.assign(target,schedule);
        delete target.failure;
      }
      else s.jobs.unshift({id:randomUUID(),projectId:p.id,history:[],paused:false,...schedule});
    });
    message('Schedule saved. View results in Assistant → Schedules.');
  }
  async function requestSummary(p,jobId,run){
    if(project()?.id!==p.id)throw new Error('Select the original project before requesting a summary.');
    const route=models.status();
    if(!route.enabled)throw new Error('Select an available model before requesting a summary.');
    const detail=[p.path,route.label,route.detail,
      'This optional turn can use credits. It is retained in Model Attempts. Local scheduling stays model-free.',
      modelPrompt(run)].join('\n\n');
    if(await ui.showInformationMessage('Review one model summary?',{modal:true,detail},'Continue')!=='Continue')return;
    if(transferring.has(run.id))throw new Error('A transfer for this briefing is in progress.');
    transferring.add(run.id);
    try{
      await summarize({store,models,projectId:p.id,jobId,run,label:route.label,
        current:()=>project()?.id,conversationId:'briefing-'+randomUUID()});
    }finally{transferring.delete(run.id);}
    const saved=lookup(lookup(store.read().jobs,jobId).history,run.id);
    const attempt=project()?.id===p.id&&summaryAttempt(models,saved);
    if(attempt?.state==='finished'&&attempt.answer)await openText(attempt.answer);
    else message('Model review · '+saved.modelReview.status+'. The local briefing is unchanged.');
  }
  function speakBriefing(p,jobId,run){
    const saved=state=>{
      if(project()?.id!==p.id||getProject(p.id).path!==p.path)
        throw new Error('Switch back to the original briefing project.');
      const job=lookup(state.jobs,jobId),row=lookup(job.history,run.id);
      if(job.projectId!==p.id||row.at!==run.at||row.text!==run.text)
        throw new Error('The saved briefing changed. Review it again.');
      return row;
    };
    if(saved(store.read()).speech)throw new Error('This briefing was already reserved for speech.');
    return speakResult({projectId:p.id,title:'Saved briefing · '+localTime(run.at),value:run.text,
      policy:'Read the saved local text, including its project path. No model request or draft change.',
      claim:verify=>store.update(state=>{
        verify();
        const row=saved(state);
        if(row.speech)throw new Error('This briefing was already reserved for speech.');
        row.speech={at:Date.now()};row.read=true;
      }),
      check:()=>{saved(store.read());}});
  }
  async function showDigest(p,jobId,run,digest){
    const actions=[row('Open offline digest',()=>openText(digest.text),
      digest.entries.length?'Saved excerpts only':'No matching items',
      'Up to two entries per selected section. Check omissions and empty sections in the report.')];
    actions.push(row('Rank by topic…',async()=>{
      const topic=await ask('Local BM25 model','Enter a topic to rank matching entries within each selected source.',digest.topic||'',
        value=>validTopic(value)?undefined:'Enter up to 120 characters with a word or number.');
      if(topic===undefined)return;
      const result=offlineDigest(run,topic.trim());
      if(!result||project()?.id!==p.id)throw new Error('Open the saved briefing in its original project.');
      await showDigest(p,jobId,run,result);
    },'Local BM25 model',digest.topic?'Current topic · '+digest.topic:'Search the saved briefing. No account or credits required.'));
    if(digest.topic)actions.push(row('Use saved order',()=>showDigest(p,jobId,run,offlineDigest(run)),
      'First two per section','Remove the topic filter.'));
    if(digest.entries.length&&canDeliver(run)){
      actions.push(row(run.delivery?'Retry digest handoff…':'Preview digest in Agent draft…',
        ()=>handoff(p,jobId,run,digest.text,digest.topic),'Manual review','Shares one draft handoff with the full briefing.'));
    }else if(run.delivery){
      actions.push(row('Inspect generation and delivery',()=>openText(runInfo(run)),deliveryLabel(run)));
    }
    actions.push(row('Open full briefing',()=>openText(run.text),'Original saved text'));
    if(digest.entries.length)actions.push(section('Select an entry to highlight its original text'));
    const events=activity.list(),items=store.read().items;
    for(const entry of digest.entries){
      const {ref}=entry;
      const available=ref.kind==='alert'?events.some(e=>e.projectId===p.id&&sameEvent(e,ref.ref)):
        items.some(i=>i.projectId===p.id&&i.id===ref.id&&!i.source?.paneId);
      actions.push(row(entry.citation,()=>openText(run.text,entry),
        available?'Saved entry':'Current source unavailable',entry.excerpt));
    }
    const choice=await choose('Offline digest · '+display(p)+' · '+localTime(run.at),actions,
      'Search saved excerpts or open the digest for section coverage');
    if(choice)await choice.action();
  }
  async function viewBriefing(p,run,jobId) {
    const actions=[row('Open full briefing',()=>openText(run.text),'Local text'),
      row('Inspect generation and delivery',()=>openText(runInfo(run)),deliveryLabel(run))];
    if(jobId&&speakResult&&!run.speech)actions.push(row('Read briefing aloud once…',
      ()=>speakBriefing(p,jobId,run),'Voice · Review first','Reserves this result even if playback is interrupted.'));
    if(jobId&&canDeliver(run))actions.push(row(run.delivery?'Retry draft handoff…':'Preview in Agent draft…',
      ()=>handoff(p,jobId,run),'Manual review','Uses the saved result without regenerating it.'));
    else if(jobId)actions.push(row('Review existing Agent draft',async()=>{
      if(project()?.id!==p.id||draftTarget(p.id)?.id!==run.delivery.conversation)
        throw new Error('Select the original conversation before reviewing this delivery.');
      await openChat();
    },'No automatic retry'));
    if(jobId){
      const digest=offlineDigest(run);
      actions.push(digest?row('Offline digest…',()=>showDigest(p,jobId,run,digest),'No model',
        'Review saved excerpts and trace each one to a numbered entry.'):
        row('Offline digest unavailable',()=>openText(run.text),'Open full briefing',
          'The saved sections could not be matched to their sources.'));
    }
    if(jobId&&models&&project()?.id===p.id){
      const route=models.status(),review=run.modelReview;
      if(!review||review.status==='not sent'){
        if(route.enabled)actions.push(row(review?'Retry model summary…':'Request model summary…',
          ()=>requestSummary(p,jobId,run),route.label,'Review the exact saved text before one optional model request.'));
        actions.push(row('Choose project model…',()=>{
          if(project()?.id!==p.id)throw new Error('Switch back to the original project first.');
          return models.pick();
        },route.label,route.detail));
      }else{
        const attempt=summaryAttempt(models,run);
        actions.push(row(attempt?.answer&&attempt.state==='finished'?'Open model summary':'Inspect model attempt',()=>{
          if(project()?.id!==p.id)throw new Error('Switch back to the original project first.');
          const latest=summaryAttempt(models,run);
          if(latest?.state==='finished'&&latest.answer)return openText(latest.answer);
          return latest?.id?models.attempt(latest.id):models.attempts();
        },review.label,(attempt?.state||review.status)+' · Original briefing retained'));
      }
    }
    const sources=[],events=activity.list();
    const missing=label=>row(label,()=>openText(run.text),'Source unavailable','View the saved briefing instead');
    for(const source of run.refs){
      if(source.kind==='alert'){
        if(events.some(e=>e.projectId===p.id&&sameEvent(e,source.ref)))
          sources.push(row(source.ref.title,()=>alertMenu(source.ref),source.ref.source,
            'Recorded '+localTime(source.ref.at)));
        else sources.push(missing(source.ref.title));
      }else{
        const item=store.read().items.find(i=>i.id===source.id&&i.projectId===p.id);
        if(item)sources.push(row(item.text,()=>itemMenu(item),item.kind,'Current version'));
        else sources.push(missing('Removed note or reminder'));
      }
    }
    if(sources.length)actions.push(section('Sources'),...sources);
    const choice=await choose('Briefing · '+display(p)+' · '+localTime(run.at),actions,'View full text or inspect a source');
    if(choice)await choice.action();
  }
  function currentJob(state,job){
    const current=lookup(state.jobs,job.id);
    if(current.projectId!==job.projectId||current.paused!==job.paused||current.next!==job.next||
      current.time!==job.time||current.zone!==job.zone||current.recovery!==job.recovery||
      current.weekdays!==job.weekdays||JSON.stringify(recipe(current))!==JSON.stringify(recipe(job)))
      throw new Error('This schedule changed. Open it again to review the latest occurrence.');
    return current;
  }
  const scheduledAt=(job,at=job.next)=>zoneTime(at,job.zone)+' · '+(job.zone||localZone());
  async function changeZone(job){
    const value=await ask('Time zone','Enter UTC or an IANA name, for example Asia/Kathmandu.',
      job.zone||localZone(),v=>canonicalZone(v)?undefined:'Enter a supported time zone.');
    if(value===undefined)return;
    const zone=canonicalZone(value);
    const next=nextRun({...job,zone},Date.now());
    const detail=[getProject(job.projectId).path,job.time+' · '+zone,
      'Next · '+zoneTime(next,zone)+' · '+localTime(next)+' local',
      job.paused?'Remains paused':'',job.next<=Date.now()?'This change skips the overdue occurrence.':''].filter(Boolean);
    if(await ui.showInformationMessage('Use this time zone?',{modal:true,detail:detail.join('\n')},'Save')!=='Save')return;
    await store.update(s=>{
      const current=currentJob(s,job);
      if(s.jobs.some(j=>j.id!==job.id&&j.projectId===job.projectId&&j.time===job.time&&(j.zone||localZone())===zone))
        throw new Error('Another schedule already uses that time and zone.');
      if(current.next<=Date.now())logReceipt(current,{status:'rescheduled',due:current.next,at:Date.now()});
      current.zone=zone;current.next=next;delete current.failure;
    });
    message('Time zone saved · '+zone);
  }
  async function recover(job){
    const p=getProject(job.projectId);
    const choice=await choose('Review missed occurrence · '+display(p),[
      {label:'Prepare one catch-up',detail:'Use current sources once for all missed occurrences.'},
      {label:'Skip missed occurrences',skip:true,detail:'Keep earlier results and resume at the next future occurrence.'}
    ],'Due '+scheduledAt(job)+' · No model requests');
    if(!choice)return;
    const result=await store.update(s=>{
      const target=currentJob(s,job),now=Date.now();
      if(!missed(target,now))throw new Error('The occurrence is no longer pending.');
      if(choice.skip)return skipMissed(target,now);
      return makeRun(target,getProject(p.id),s,activity.list(),now);
    });
    if(result)await viewBriefing(p,result,job.id);
    else message('Skipped. Next · '+scheduledAt(lookup(store.read().jobs,job.id)));
  }
  function scheduleLabel(job) {
    return (job.weekdays?'Weekdays':'Daily')+' · '+job.time+' · '+(job.zone||localZone())+(job.paused?' · Paused':'');
  }
  async function scheduleMenu(job) {
    const p=getProject(job.projectId);
    const options=[
      row('Run now',async()=>{
        const result=await store.update(s=>makeRun(currentJob(s,job),getProject(p.id),s,activity.list(),Date.now(),true));
        await viewBriefing(p,result,job.id);
      },'One extra briefing','The next scheduled time stays unchanged.'),
      row('Inspect schedule',()=>openText([display(p),p.path,scheduleLabel(job),
        'Host · This editor workspace on this computer',
        'Schedule ID · '+job.id,
        'Time zone · '+(job.zone||localZone()+' (system)'),
        job.paused?'Paused':'Next · '+scheduledAt(job)+' · '+localTime(job.next)+' local',
        'Inputs · '+inputLabel(job),
        'Instructions · '+(job.instructions||'None'),
        'Processing · Local summary without a model',
        'Delivery · Assistant → Schedules, up to eight recent results',
        'When closed · '+(job.recovery==='review'?'Review if five minutes late':'One local catch-up on next open'),
        'Occurrence claims · '+(claims?'Exclusive local workspace markers':'This editor process only'),
        'Scheduler status · '+(lastError?'Last update failed. '+lastError:job.paused?'Paused':
          job.failure?'Generation failed. '+job.failure.reason:missed(job)?'Awaiting review':'Watching while open'),
        ...(job.receipts||[]).map(r=>localTime(r.at)+' local · '+r.status+(r.due?' · Due '+localTime(r.due)+' local':'')+
          (r.reason?' · '+r.reason:'')+(r.id?' · '+r.id:'')),
        'Last result · '+(job.history.length?localTime(job.history[0].at):'No runs yet'),
        ...job.history.map(run=>'\n'+runInfo(run))].join('\n'))),
      row('Edit schedule and sources…',()=>editSchedule(p.id,job)),
      row('Time zone…',()=>changeZone(job),job.zone||localZone()),
      row(job.recovery==='review'?'Enable automatic local catch-up':'Review missed runs first',async()=>{
        if(!job.paused&&job.next<=Date.now())throw new Error('Resolve the pending occurrence before changing recovery.');
        await store.update(s=>{currentJob(s,job).recovery=job.recovery==='review'?'auto':'review';});
      },'For future occurrences'),
      row(job.paused?'Resume':'Pause',()=>store.update(s=>{
        const target=currentJob(s,job);
        target.paused=!job.paused;
        if(!target.paused){
          if(target.next<=Date.now())logReceipt(target,{status:'skipped on resume',at:Date.now(),due:target.next});
          target.next=nextRun(target,Date.now());delete target.failure;
        }
      })),
      row('Delete schedule and results…',async()=>{
        if(await ui.showWarningMessage('Delete this schedule and its local history?',
          {modal:true,detail:p.path+'\n'+scheduleLabel(job)+'\nSaved model attempts and Agent drafts will remain.'},'Delete')==='Delete'){
          await store.update(s=>{
            const current=currentJob(s,job);
            if(current.history.some(r=>transferring.has(r.id)))
              throw new Error('A handoff is pending. Inspect its outcome before deleting.');
            s.jobs=s.jobs.filter(j=>j.id!==job.id);
          });
        }
      })
    ];
    if(job.failure)options.unshift(row('Repair failed generation…',()=>editSchedule(p.id,job),
      'Edit inputs and retry',job.failure.reason));
    else if(missed(job))options.unshift(row('Review missed occurrence…',()=>recover(job),'Due '+scheduledAt(job)));
    if(job.history.length)options.push(section('Saved briefings'));
    for(const run of job.history)options.push(row(localTime(run.at),async()=>{
      const current=await store.update(s=>{
        const record=lookup(lookup(s.jobs,job.id).history,run.id);
        record.read=true;return record;
      });
      await viewBriefing(p,current,job.id);
    },run.due?'Scheduled '+localTime(run.due):'Manual',deliveryLabel(run)+' · '+run.refs.length+' source items'));
    const choice=await choose(display(p)+' · '+scheduleLabel(job),options,'Saved result times are local · This workspace only');
    if(choice)await choice.action();
  }

  async function quiet() {
    const data=store.read();
    const deferred=new Set([...data.held,...(data.cueHeld||[]),...(data.desktopHeld||[])]);
    const enabled=(s,type)=>['notify','desktopTypes','cueTypes'].some(key=>s[key]?.includes(type));
    const pickTypes=async(key,title,placeHolder)=>{
      const choices=Object.entries(rules).filter(([type])=>key!=='interrupt'||enabled(data,type))
        .map(([type,label])=>({label,key:type,picked:data[key]?.includes(type)}));
      if(!choices.length){message('Enable an editor or Windows notification type first.');return;}
      const picked=await ui.showQuickPick(choices,{title,canPickMany:true,placeHolder});
      if(!picked)return;
      const channel=key==='cueTypes'?'cue':key==='desktopTypes'?'desktop':undefined;
      if(channel&&picked.some(i=>!data[key]?.includes(i.key))){
        const interrupts=picked.filter(i=>data.interrupt?.includes(i.key)).map(i=>i.label);
        const detail=[channel==='cue'?'Play a short cue for new activity, skipping it when Voice owns audio.':
          'Show a silent Windows banner with only an item count. Windows may hide or retain the notification.',
          'Selected types · '+picked.map(i=>i.label).join(', '),
          'Allowed during quiet hours · '+(interrupts.join(', ')||'None'),
          'This workspace only. Uncheck all to disable. Existing items will stay silent.'].join('\n\n');
        if(await ui.showInformationMessage('Enable Windows '+(channel==='cue'?'sounds':'banners')+'?',
          {modal:true,detail},'Enable')!=='Enable')return;
        if(!allowWindows())throw new Error('Windows notifications need a trusted local workspace.');
      }
      await store.update(s=>{
        if(channel){
          delete s[channel+'Seen'];
          if(!picked.length)delete s[channel+'Held'];
        }
        s[key]=picked.map(i=>i.key);
        if(s.interrupt)s.interrupt=s.interrupt.filter(type=>enabled(s,type));
      });
    };
    const options=[
      row('Set quiet hours…',async()=>{
        const read=(label,initial)=>ask('Quiet hours',label,initial,v=>clock(v)?undefined:'Use local time HH:mm.');
        const start=await read('Start, local time',data.quiet?.start||'22:00');
        if(!start)return;
        const end=await read('End, local time',data.quiet?.end||'08:00');
        if(!end)return;
        if(start===end)throw new Error('Use different start and end times.');
        await store.update(s=>{s.quiet={start,end};});
      },data.quiet?data.quiet.start+'–'+data.quiet.end:'Off','Applies to Assistant messages except allowed interruptions.'),
      row('Choose notification types…',()=>pickTypes('notify','Show editor notifications',
        'Uncheck all to disable editor messages. Inbox items remain available.'),
        data.notify.length+' enabled','Editor messages · One grouped catch-up after quiet hours'),
      row('Allow through quiet hours…',()=>pickTypes('interrupt','Allow interruptions',
        'All enabled banners, sounds and editor messages for selected types can interrupt quiet hours.'),
        data.interrupt?.map(type=>rules[type]).join(', ')||'None',deferred.size+' currently deferred'),
      row('Choose local log types…',()=>pickTypes('logTypes','Record activity counts',
        'Keep up to 100 local entries with time, type and count only. Uncheck all to stop.'),
        (data.logTypes?.length||0)+' enabled','Independent of notifications and quiet hours')
    ];
    if(allowWindows()){
      options.push(row('Choose Windows desktop types…',()=>pickTypes('desktopTypes','Windows desktop banners',
        'Count only · Uncheck all to disable. Windows controls visibility.'),
        (data.desktopTypes?.length||0)+' enabled','Silent, grouped banners'),
        row('Choose Windows sound types…',()=>pickTypes('cueTypes','Windows sound cues',
          'One short sound per group. Uncheck all to disable.'),
          (data.cueTypes?.length||0)+' enabled','Independent of editor messages and banners'),
        row('Windows delivery status',()=>openText(windows.status()),'This window',windows.status()));
    }else if(data.desktopTypes?.length||data.cueTypes?.length){
      options.push(row('Turn off Windows delivery',()=>store.update(s=>{
        s.desktopTypes=[];s.cueTypes=[];
        if(s.interrupt)s.interrupt=s.interrupt.filter(type=>enabled(s,type));
      }),'Unavailable here','Windows delivery requires a trusted local Windows workspace.'));
    }
    if(data.localLog?.length){
      options.push(row('View delivery log',()=>openText(['Local activity counts · This workspace','',
        ...data.localLog.map(r=>localTime(r.at)+' · '+rules[r.kind]+' · '+r.count)].join('\n')),
        data.localLog.length+' entries','Counts newly eligible events, including quiet hours.'),
        row('Clear delivery log…',async()=>{
          if(await ui.showWarningMessage('Clear local activity counts?',{modal:true},'Clear')==='Clear')
            await store.update(s=>{s.localLog=[];});
        },'Keep delivery settings'));
    }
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
    return row(scheduleLabel(job),()=>scheduleMenu(job),job.paused?'Paused':job.failure?'Generation failed':missed(job)?'Review missed occurrence':'Next '+localTime(job.next)+' local',
      display(getProject(job.projectId))+(job.history.length?' · Last '+localTime(job.history[0].at):' · No runs yet'));
  }
  async function collection(kind) {
    const p=selected(), data=store.read(),limit=p.id;
    const options=[];
    if(kind==='job'){
      options.push(row('Schedule a local briefing…',()=>editSchedule(p.id)),
        row('Preview a briefing now',async()=>{
          const inputs=await configure();
          if(inputs)await viewBriefing(p,briefing(p,store.read(),activity.list(),Date.now(),inputs));
        },'No model','Choose sources and instructions for an unsaved preview'));
      options.push(...data.jobs.filter(j=>j.projectId===limit).map(scheduleRow));
    }else{
      const task=kind==='task';
      options.push(row(task?'New reminder or checklist item…':'New local note…',()=>edit(kind,p.id)));
      if(!task)options.push(row('Search memory…',()=>require('./assistant-markdown').search(p,attach,()=>selected()),
        'Review linked notes','Select sources and verify any excerpt before attaching it.'));
      if(!task)options.push(row('Browse Markdown folder…',()=>require('./assistant-markdown').browse(p,attach),
        'Select a local folder','Search filenames, open the original or preview a draft excerpt.'));
      const capture=captureSelection(p);
      if(capture)options.push(row('Use selected text…',()=>edit(kind,p.id,undefined,capture.source,capture.text),
        capture.source.file,oneLine(capture.text)));
      const values=data.items.filter(i=>i.kind===kind&&i.projectId===limit);
      if(task){
        const drafts=(data.edits||[]).filter(d=>d.projectId===p.id);
        if(drafts.length)options.push(section('Unfinished changes'),...drafts.flatMap(d=>editActions(p,d)));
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


  function codeRow(p){
    const uris=[ui.activeTextEditor?.document.uri,...(ui.visibleTextEditors||[]).map(e=>e.document.uri),
      ...(ui.tabGroups?.all||[]).flatMap(g=>g.tabs.map(t=>t.input?.uri))];
    const file=uris.find(uri=>uri?.scheme==='file'&&vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath===p.path);
    if(!file)return row('Open code file…',()=>vscode.commands.executeCommand('workbench.action.quickOpen'),'Search workspace files');
    return row('Return to code',async()=>{
      const owner=getProject(p.id);
      if(vscode.workspace.getWorkspaceFolder(file)?.uri.fsPath!==owner.path)
        throw new Error('The file is outside the original project.');
      return ui.showTextDocument(file,{preview:false});
    },path.relative(p.path,file.fsPath));
  }
  async function workMap(scope,compact=false){
    const all=projects.list(),events=activity.list(),data=store.read();
    const options=[row(compact?'Group by project':'Show compact list',()=>workMap(scope,!compact))];
    const labels={waiting:'Needs input',failed:'Blocked',running:'Last reported running',result:'Result',ended:'Finished'};
    for(const p of all.filter(p=>!scope||p.id===scope)){
      const entries=[],seen=new Set(),name=display(p);
      const add=(text,action,status,detail,agent)=>{
        entries.push(row(text,action,[name,agent,status].filter(Boolean).join(' · '),compact?undefined:detail));
      };
      for(const e of events.filter(e=>e.projectId===p.id&&e.state!=='log')){
        // Include older unresolved events alongside the last known state of each pane.
        if(seen.has(e.paneId)&&!e.unread)continue;
        const latest=!seen.has(e.paneId),ref=binding(e);
        seen.add(e.paneId);
        const status=!visible(e)?'Snoozed':historical(events,e)?'Historical request':latest?labels[e.state]:'Earlier · '+labels[e.state];
        add(e.title,()=>alertMenu(ref),status,localTime(e.at)+' · '+
          (terminals?.has(e.paneId)?'Terminal open':'Saved activity'),alertSource(e));
      }
      for(const [id,session] of sessions||[]){
        const terminal=terminals?.get(id);
        if(session.projectId!==p.id||seen.has(id)||!terminal)continue;
        add(session.name,()=>{
          getProject(p.id);
          if(sessions.get(id)?.projectId!==p.id||terminals.get(id)!==terminal)
            throw new Error('The original terminal is no longer available.');
          return showSession(id);
        },'Terminal open','No tracked activity · '+p.path);
      }
      const tasks=data.items.filter(i=>i.kind==='task'&&i.projectId===p.id&&!i.done)
        .sort((a,b)=>(effectiveDue(a)||Infinity)-(effectiveDue(b)||Infinity));
      for(const task of tasks)add(task.text,()=>itemMenu(task),itemRow(task).description,'Checklist · '+p.path);
      for(const job of data.jobs.filter(j=>j.projectId===p.id))
        add(scheduleLabel(job),()=>scheduleMenu(job),scheduleRow(job).description,'Briefing · '+p.path);
      if(!compact)options.push(section(name+' · '+[p.branch,p.path].filter(Boolean).join(' · ')));
      if(!entries.length)add('Open project',()=>projects.select(p.id),'No tracked work',p.path);
      options.push(...entries);
    }
    options.push(section('Navigate'),codeRow(selected()),row('Back to Assistant',()=>home(scope)));
    const choice=await choose(compact?'Compact work list':'Work map',options,
      'Search by project, agent, status or title · Select work for its original actions');
    if(choice)await choice.action();
  }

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
      const notes=data.items.filter(i=>i.projectId===owner.id&&i.kind==='note'&&!i.source?.paneId);
      const items=[];
      for(const kind of ['waiting','failed','result','ended']){
        for(const e of alerts.filter(e=>e.state===kind&&visible(e))){
          const next=historical(events,e)?'Inspect history':kind==='waiting'?'Review prompt':kind==='failed'?'Inspect failure':'Review result';
          items.push(row(e.title,()=>alertMenu(binding(e)),next,display(owner)+' · '+alertSource(e)+' · '+localTime(e.at)));
        }
      }
      items.push(...tasks.filter(i=>isDue(i,now)).sort((a,b)=>effectiveDue(a)-effectiveDue(b)).map(itemRow));
      for(const job of jobs){
        if(!job.paused&&(job.failure||missed(job,now)))items.push(scheduleRow(job));
        const unread=job.history.filter(r=>r.due&&!r.read);
        if(unread.length)items.push(row('Briefing ready',()=>scheduleMenu(job),unread.length+' unread · '+localTime(unread[0].at)));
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
      if(items.length||tasks.length||jobs.some(j=>!j.paused)||notes.length||owner.id===p.id){
        options.push(section(display(owner)+' · '+(owner.branch||owner.path)),...items);
        options.push(...tasks.filter(i=>!isDue(i,now))
          .sort((a,b)=>(effectiveDue(a)||Infinity)-(effectiveDue(b)||Infinity)).slice(0,3).map(itemRow));
        options.push(...jobs.filter(j=>!j.paused&&!j.failure&&!missed(j,now)).sort((a,b)=>a.next-b.next).slice(0,2).map(scheduleRow));
        options.push(...notes.sort((a,b)=>b.updated-a.updated).slice(0,2).map(itemRow));
      }
    }
    options.push(section('Manage · '+display(p)),
      row('New reminder…',()=>edit('task',p.id)),
      row('Work map',()=>workMap(filtered?p.id:undefined),'Projects, agents, reminders and results'),
      codeRow(p),
      row('Reminders and checklist',reminders,(data.edits||[]).some(d=>d.projectId===p.id)?
        'Unfinished changes · Resume or discard':'Edit, snooze or complete'),
      row('Notes',notes,'Search or capture a selection'),
      row('Schedules',schedules,'Recurring local briefings'),
      row('Quiet hours and notifications',quiet,data.quiet?data.quiet.start+'–'+data.quiet.end:'No quiet hours'),
      row('Reminder watch…',()=>vscode.commands.executeCommand('ucli.watch'),'Optional 24-hour offline receipts'),
      row('Computer usage',()=>require('./assistant-resources').resources({sessions,terminals,projects,showSession,browserProfiles}),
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
  return {home,reminders,quiet,notes,schedules,status:summary,visible,saveVoiceReply};
}
module.exports={createAssistant};
