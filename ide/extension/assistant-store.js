'use strict';
const {randomUUID} = require('node:crypto');
const {current:nativeCurrent}=require('./workNative');
const {localZone,nextRun,missed,logReceipt}=require('./assistant-schedule');

const KEY = 'ucli.assistant.v1';
const MINUTE = 60000;
const pad = n => String(n).padStart(2,'0');
function localTime(ms) {
  const d = new Date(ms);
  return [d.getFullYear(), pad(d.getMonth()+1), pad(d.getDate())].join('-') +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function parseTime(input) {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(input)) return;
  const ms = new Date(input.replace(' ','T')).getTime();
  if (Number.isFinite(ms) && localTime(ms) === input) return ms;
}

function quietAt(policy, now) {
  if (!policy) return false;
  const time = localTime(now).slice(-5);
  return policy.start < policy.end ? policy.start <= time && time < policy.end :
    policy.start <= time || time < policy.end;
}

const effectiveDue = item => item.snooze || item.due;
const isDue = (item, now) => !item.done && !!effectiveDue(item) && effectiveDue(item) <= now;
function binding(event) {
  return {id:event.id,projectId:event.projectId,paneId:event.paneId,sessionId:event.sessionId,
    turnId:event.turnId,at:event.at,source:event.source,title:event.title,
    ...(event.native?{nativeKey:JSON.stringify([event.native,event.state,event.file,event.line]),
      actor:[event.native.team,event.native.member,event.native.agentType,event.native.agentId].filter(Boolean).join(' · ')}:{})};
}
function sameEvent(event, ref) {
  if(!event||!ref)return false;
  const bound=binding(event),target=ref.native?binding(ref):ref;
  return bound.nativeKey===target.nativeKey&&Object.entries(bound).every(([k,v])=>target[k]===v);
}
const sourceLabels = Object.freeze({
  activity:'Unread activity',due:'Due now',upcoming:'Next actions',notes:'Recent notes'
});
function recipe(job={}) {
  // Existing schedules included all four sections. Explicit selections must
  // never silently broaden if a key later becomes unsupported.
  const sources=Object.keys(sourceLabels).filter(k=>job.sources===undefined ||
    Array.isArray(job.sources)&&job.sources.includes(k));
  const instructions=typeof job.instructions==='string'?job.instructions.trim().slice(0,500):'';
  return {sources,instructions};
}
function briefing(project, state, events, now, job) {
  const {sources,instructions}=recipe(job);
  const items = state.items.filter(i=>i.projectId===project.id&&!i.done);
  const urgent = events.filter(e=>e.projectId===project.id && e.unread);
  const due = items.filter(i=>i.kind==='task'&&isDue(i,now));
  const upcoming = items.filter(i=>i.kind==='task'&&!isDue(i,now))
    .sort((a,b)=>(effectiveDue(a)||Infinity)-(effectiveDue(b)||Infinity));
  const notes = items.filter(i=>i.kind==='note'&&!i.source?.paneId).sort((a,b)=>b.updated-a.updated);
  const lines = [project.name + ' · ' + localTime(now), project.path];
  const refs = [],coverage=[];
  if(instructions)lines.push('', 'Instructions for review', instructions);
  function section(key, rows, format) {
    if(!sources.includes(key))return;
    const shown=rows.slice(0,8);
    coverage.push({key,count:rows.length,shown:shown.length});
    lines.push('', sourceLabels[key]+' ('+rows.length+')');
    for (const [index,row] of shown.entries()) {
      const line=format(row);
      lines.push((index+1)+'. '+line.slice(0,240)+(line.length>240?'…':''));
      refs.push(row.kind ? {kind:'item',id:row.id} : {kind:'alert',ref:binding(row)});
    }
    if (rows.length>8) lines.push('… and '+(rows.length-8)+' more');
  }
  section('activity',urgent,e=>e.source+' · '+e.title+' · '+localTime(e.at));
  const describe = i=> (effectiveDue(i) ? localTime(effectiveDue(i))+' · ' : '')+i.text;
  section('due',due,describe);
  section('upcoming',upcoming,describe);
  section('notes',notes,i=>localTime(i.updated)+' · '+i.text);
  return {at:now,text:lines.join('\n'),refs,sources,instructions,coverage};
}
function makeRun(job, project, state, events, now, manual=false) {
  const due = manual ? null : job.next;
  if (!manual && job.history.some(r=>r.due===due)) throw new Error('This occurrence was already recorded.');
  if(project.id!==job.projectId)throw new Error('Schedule belongs to another project.');
  if(!recipe(job).sources.length)throw new Error('No supported inputs. Edit schedule and sources.');
  const next=manual?job.next:nextRun(job,now);
  const status=manual?'manual':missed(job,now)?'recovered':now-due>=5*MINUTE?'automatic catch-up':'scheduled';
  const run = {id:randomUUID(),due,at:now,zone:job.zone||localZone(),status,
    generation:'saved',...briefing(project,state,events,now,job)};
  const history=[run,...job.history];
  if(history.length>8){
    const index=history.findLastIndex((r,i)=>i>0&&r.delivery?.status!=='pending'&&
      r.modelReview?.status!=='pending'&&(!manual||!r.due||r.read));
    if(index<0)throw new Error('Review saved results before creating another manual briefing.');
    history.splice(index,1);
  }
  job.history=history;
  logReceipt(job,{status,at:now,due,id:run.id});
  if(!manual){job.next=next;delete job.failure;}
  return run;
}

function createStore(storage, changed, claim) {
  const initial = {items:[],jobs:[],snoozes:[],delivered:[],quiet:null,
    notify:['task','digest'],held:[]};
  let data = storage.get(KEY,initial);
  let pending = Promise.resolve();
  function update(mutate, clockOnly=false) {
    const op = pending.then(async()=>{
      // The timer replaces notification arrays and job history, never edits
      // a saved item or result. Avoid cloning all note bodies on every tick.
      const draft = clockOnly ? {...data,jobs:data.jobs.map(j=>({...j}))} : structuredClone(data);
      const result = mutate(draft);
      if(clockOnly && draft.snoozes.length===data.snoozes.length &&
          draft.jobs.every((j,i)=>j.history===data.jobs[i].history&&j.next===data.jobs[i].next&&j.failure===data.jobs[i].failure) &&
          draft.localLog===data.localLog&&
          ['desktopSeen','cueSeen'].every(k=>!!data[k]===!!draft[k])&&
          ['held','delivered','logged','desktopSeen','cueSeen','desktopHeld','cueHeld'].every(k=>(draft[k]||[]).length===(data[k]||[]).length &&
            (draft[k]||[]).every((v,i)=>v===data[k][i])))return result;
      if (draft.items.length>400 || draft.jobs.length>12)
        throw new Error('Keep up to 400 notes and reminders and 12 schedules. Remove a saved item first.');
      if (Buffer.byteLength(JSON.stringify(draft))>6*1024*1024)
        throw new Error('Assistant storage is full. Remove older items before adding more.');
      const rollback=await claim?.(data,draft);
      try{await storage.update(KEY,draft);}
      catch(error){await rollback?.();throw error;}
      data = draft;
      changed();
      return result;
    });
    pending = op.catch(()=>{});
    return op;
  }
  return {read:()=>data,update,tick:(projects,events,now,includeEditor=false)=>
    update(s=>advance(s,projects(),events(),now,includeEditor),true)};
}

// A digest and its next due time share one local commit. Delivery is a
// non-authoritative toast. Closing it never removes a reminder or result.
function advance(state,projects,events,now,includeEditor=false) {
  const open = new Map(projects.map(p=>[p.id,p]));
  const unread = events.filter(e=>open.has(e.projectId)&&e.unread);
  state.snoozes = state.snoozes.filter(s=>s.until>now && unread.some(e=>sameEvent(e,s.ref)));
  for (const job of state.jobs) {
    if (!job.paused && open.has(job.projectId) && job.next<=now) {
      const recorded=job.history.some(r=>r.due===job.next);
      if(!job.failure&&(recorded||!missed(job,now))){
        try{
          if(recorded)job.next=nextRun(job,now);
          else makeRun(job,open.get(job.projectId),state,events,now);
        }catch(error){
          job.failure={due:job.next,at:now,reason:error.message};
          logReceipt(job,{...job.failure,status:'generation failed'});
        }
      }
    }
  }
  const messages=attention(state,projects,events,now);
  // The optional log records counts only. Never copy titles, prompts, note
  // bodies or terminal output into receipts. Preserve no-op timer writes.
  const logged=new Set(state.logged||[]),counts=new Map();
  const loggable=messages.filter(m=>state.logTypes?.includes(m.kind));
  for(const m of loggable){
    if(!logged.has(m.id))counts.set(m.kind,(counts.get(m.kind)||0)+1);
  }
  state.logged=loggable.map(m=>m.id);
  if(counts.size){
    const receipts=Array.from(counts,([kind,count])=>({kind,count,at:now}));
    state.localLog=[...receipts,...(state.localLog||[])].slice(0,100);
  }
  const quiet=quietAt(state.quiet,now);
  function channel(types,seenKey,heldKey){
    const eligible=messages.filter(m=>types.includes(m.kind));
    const ids=eligible.map(m=>m.id);
    // Native channels baseline existing work on opt-in or reconfiguration.
    // Changing settings should never replay a backlog of sounds or banners.
    const seen=new Set(state[seenKey]??ids),held=new Set(state[heldKey]||[]);
    const pending=eligible.filter(m=>held.has(m.id)||!seen.has(m.id));
    const defer=m=>quiet&&!state.interrupt?.includes(m.kind);
    const ready=pending.filter(m=>!defer(m));
    state[seenKey]=ids;
    state[heldKey]=pending.filter(defer).map(m=>m.id);
    return {ready,catchup:!quiet&&ready.some(m=>held.has(m.id))};
  }
  const editor=channel(state.notify,'delivered','held');
  const native={desktop:[],cue:[]};
  for(const name of ['desktop','cue']){
    const types=state[name+'Types']||[];
    if(types.length||state[name+'Seen'])
      native[name]=channel(types,name+'Seen',name+'Held').ready;
  }
  const windows=native.desktop.length+native.cue.length;
  if(!editor.ready.length&&!windows)return;
  return {count:editor.ready.length,catchup:editor.catchup,...(windows?{windows:native}:{}),
    ...(includeEditor&&editor.ready.length?{editor:editor.ready}:{})};
}
function attention(state,projects,events,now){
  const messages=[];
  const open=new Set(projects.map(p=>p.id));
  const unread=events.filter(e=>open.has(e.projectId)&&e.unread);
  for(const job of state.jobs){
    if(open.has(job.projectId)&&!job.paused&&(job.failure||missed(job,now)))
      messages.push({id:'recover/'+job.id+'/'+job.next,kind:'digest'});
    if(open.has(job.projectId))for(const run of job.history){
      if(run.due&&!run.read)messages.push({id:run.id,kind:'digest'});
    }
  }
  for (const e of unread) {
    // Keep expired team requests in history without announcing them as live
    // questions when a quiet period ends or a helper finishes starting.
    if(e.native&&e.state==='waiting'&&!nativeCurrent(events,e))continue;
    if(!state.snoozes.some(s=>s.until>now&&sameEvent(e,s.ref)))
      messages.push({id:'alert/'+e.id+'/'+e.at,kind:e.state});
  }
  for (const item of state.items) {
    if (item.kind==='task'&&open.has(item.projectId)&&isDue(item,now))
      messages.push({id:'task/'+item.id+'/'+effectiveDue(item),kind:'task'});
  }
  return messages;
}

// The storage write or Windows startup can span a quiet-hours boundary.
// Recheck before dispatch. Only a still-live item blocked solely by quiet
// hours returns to the held list. Never retry after a helper submission.
function deliveryRequest(batch,state,projects,events,now,defer){
  const active=new Map(attention(state,projects,events,now).map(m=>[m.id,m.kind]));
  const quiet=quietAt(state.quiet,now);
  const delayed={};
  function count(channel){
    const types=channel==='editor'?state.notify:state[channel+'Types'];
    let total=0;
    for(const m of batch[channel]){
      if(active.get(m.id)!==m.kind||!types?.includes(m.kind))continue;
      if(quiet&&!state.interrupt?.includes(m.kind))(delayed[channel]??=[]).push(m);
      else total++;
    }
    return total;
  }
  const result=batch.editor?{count:count('editor')}:{count:count('desktop'),cue:count('cue')>0};
  if(Object.keys(delayed).length)defer?.(delayed);
  return result;
}
function deferDelivery(state,delayed){
  for(const [channel,items] of Object.entries(delayed)){
    const editor=channel==='editor';
    const types=editor?state.notify:state[channel+'Types'];
    const seen=new Set(state[editor?'delivered':channel+'Seen']);
    const key=editor?'held':channel+'Held';
    const held=new Set(state[key]);
    for(const item of items){
      if(seen.has(item.id)&&types?.includes(item.kind))held.add(item.id);
    }
    state[key]=[...held];
  }
}
function watchItems(storage,projectId) {
  const items=storage.get(KEY,{items:[]}).items;
  return items.filter(item=>item.kind==='task' && !item.done && item.projectId===projectId &&
    Number.isSafeInteger(effectiveDue(item))).slice(0,400);
}
module.exports = {windowsRequest:deliveryRequest,deliveryRequest,deferDelivery,sourceLabels,recipe,watchItems,MINUTE,localTime,parseTime,quietAt,nextRun,effectiveDue,isDue,binding,sameEvent,
  briefing,makeRun,createStore,advance};
