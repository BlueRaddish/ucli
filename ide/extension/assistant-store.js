'use strict';
const {randomUUID} = require('node:crypto');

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

// Anchor daily schedules to local calendar boundaries, including when the
// local UTC offset changes. A nonexistent local time moves to the next day.
function nextRun(schedule, after) {
  const date = new Date(after);
  date.setHours(12,0,0,0);
  for (let i=0; i<9; i++, date.setDate(date.getDate()+1)) {
    if (schedule.weekdays && [0,6].includes(date.getDay())) continue;
    const ms = parseTime(localTime(date).slice(0,10)+' '+schedule.time);
    if (ms > after) return ms;
  }
  throw new Error('Choose a valid local schedule time.');
}
const effectiveDue = item => item.snooze || item.due;
const isDue = (item, now) => !item.done && !!effectiveDue(item) && effectiveDue(item) <= now;
function binding(event) {
  return {id:event.id,projectId:event.projectId,paneId:event.paneId,sessionId:event.sessionId,
    turnId:event.turnId,at:event.at,source:event.source,title:event.title};
}
function sameEvent(event, ref) {
  return event && ref && Object.entries(binding(event)).every(([k,v])=>ref[k]===v);
}
function briefing(project, state, events, now) {
  const items = state.items.filter(i=>i.projectId===project.id&&!i.done);
  const urgent = events.filter(e=>e.projectId===project.id && e.unread);
  const due = items.filter(i=>i.kind==='task'&&isDue(i,now));
  const upcoming = items.filter(i=>i.kind==='task'&&!isDue(i,now))
    .sort((a,b)=>(effectiveDue(a)||Infinity)-(effectiveDue(b)||Infinity));
  const notes = items.filter(i=>i.kind==='note'&&!i.source?.paneId).sort((a,b)=>b.updated-a.updated);
  const lines = [project.name + ' · ' + localTime(now), project.path];
  const refs = [];
  function section(label, rows, format) {
    lines.push('', label+' ('+rows.length+')');
    for (const row of rows.slice(0,8)) {
      lines.push('• '+format(row).slice(0,240));
      refs.push(row.kind ? {kind:'item',id:row.id} : {kind:'alert',ref:binding(row)});
    }
    if (rows.length>8) lines.push('… and '+(rows.length-8)+' more');
  }
  section('Unread activity',urgent,e=>e.source+' · '+e.title+' · '+localTime(e.at));
  const describe = i=> (effectiveDue(i) ? localTime(effectiveDue(i))+' · ' : '')+i.text;
  section('Due now',due,describe);
  section('Next actions',upcoming,describe);
  section('Recent notes',notes,i=>localTime(i.updated)+' · '+i.text);
  return {text:lines.join('\n'),refs};
}
function makeRun(job, project, state, events, now, manual=false) {
  const due = manual ? null : job.next;
  if (!manual && job.history.some(r=>r.due===due)) throw new Error('This occurrence was already recorded.');
  const run = {id:randomUUID(),due,at:now,...briefing(project,state,events,now)};
  job.history = [run,...job.history].slice(0,8);
  if (!manual) job.next = nextRun(job,now);
  return run;
}

function createStore(storage, changed) {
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
          draft.jobs.every((j,i)=>j.history===data.jobs[i].history) &&
          ['held','delivered'].every(k=>draft[k].length===data[k].length &&
            draft[k].every((v,i)=>v===data[k][i])))return result;
      if (draft.items.length>400 || draft.jobs.length>12)
        throw new Error('Keep up to 400 notes and reminders and 12 schedules. Remove a saved item first.');
      if (Buffer.byteLength(JSON.stringify(draft))>6*1024*1024)
        throw new Error('Assistant storage is full. Remove older items before adding more.');
      await storage.update(KEY,draft);
      data = draft;
      changed();
      return result;
    });
    pending = op.catch(()=>{});
    return op;
  }
  return {read:()=>data,update,tick:(projects,events,now)=>update(s=>advance(s,projects(),events(),now),true)};
}

// A digest and its next due time share one local commit. Delivery is a
// non-authoritative toast. Closing it never removes a reminder or result.
function advance(state,projects,events,now) {
  const open = new Map(projects.map(p=>[p.id,p]));
  const unread = events.filter(e=>open.has(e.projectId)&&e.unread);
  state.snoozes = state.snoozes.filter(s=>s.until>now && unread.some(e=>sameEvent(e,s.ref)));
  const messages = [];
  for (const job of state.jobs) {
    if (!job.paused && open.has(job.projectId) && job.next<=now) {
      makeRun(job,open.get(job.projectId),state,events,now);
    }
    const last=job.history[0];
    if (open.has(job.projectId)&&last?.due&&!last.read)
      messages.push({id:last.id,kind:'digest'});
  }
  for (const e of unread) {
    if(!state.snoozes.some(s=>sameEvent(e,s.ref)))
      messages.push({id:'alert/'+e.id+'/'+e.at,kind:e.state});
  }
  for (const item of state.items) {
    if (item.kind==='task'&&open.has(item.projectId)&&isDue(item,now))
      messages.push({id:'task/'+item.id+'/'+effectiveDue(item),kind:'task'});
  }
  const eligible = messages.filter(m=>state.notify.includes(m.kind)).map(m=>m.id);
  const seen = new Set(state.delivered);
  const newIds = eligible.filter(id=>!seen.has(id));
  const pending = new Set([...state.held,...newIds]);
  const catchup = state.held.length>0;
  state.delivered = eligible;
  state.held = eligible.filter(id=>pending.has(id));
  if (quietAt(state.quiet,now)||!state.held.length) return;
  const count = state.held.length;
  state.held = [];
  return {count,catchup};
}
function watchItems(storage,projectId) {
  const items=storage.get(KEY,{items:[]}).items;
  return items.filter(item=>item.kind==='task' && !item.done && item.projectId===projectId &&
    Number.isSafeInteger(effectiveDue(item))).slice(0,400);
}
module.exports = {watchItems,MINUTE,localTime,parseTime,quietAt,nextRun,effectiveDue,isDue,binding,sameEvent,
  briefing,makeRun,createStore,advance};
