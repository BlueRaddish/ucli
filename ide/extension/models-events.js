'use strict';

// The timeline contains editor observations, never tool names from providers,
// arguments, output, file paths, reasoning, remote timestamps or error text.
const toolTypes = new Map([
  ['commandExecution','Command'],['fileChange','File change'],['mcpToolCall','MCP tool'],
  ['dynamicToolCall','Dynamic tool'],['collabAgentToolCall','Agent tool'],
  ['webSearch','Web search'],['imageView','Image view'],['imageGeneration','Image generation']
]);
const labels = new Map([
  ['error','Codex reported an error'],
  ['steerRequest','Instruction review approved'],['steerAck','Codex accepted the instruction for this turn'],
  ['steerUnknown','Instruction unconfirmed · check the native turn'],
  ['interruptRequest','Interrupt review approved'],['interruptAck','Codex acknowledged the interrupt request'],
  ['interruptUnknown','Interrupt unconfirmed · check the native turn']
]);
for (const [type,label] of toolTypes) {
  labels.set(type+'Start','Codex · '+label+' started');
  labels.set(type+'End','Codex · '+label+' ended');
}
function codexEvent(method,item) {
  if (method==='error') return 'error';
  if (!toolTypes.has(item?.type)) return;
  if (method==='item/started') return item.type+'Start';
  if (method==='item/completed') return item.type+'End';
}

const maxActivity = 6;
function record(run,kind) {
  if (run.route.provider!=='codex' || !labels.has(kind)) return false;
  const activity = run.activity ||= [];
  if (activity.at(-1)?.kind === kind) return false;
  activity.push({kind,at:new Date().toISOString(),afterText:!!run.firstTextAt});
  if (activity.length > maxActivity) activity.shift();
  return true;
}

const stamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;
function priorActivity(run) {
  if (run.route.provider!=='codex' || !Array.isArray(run.activity)) return [];
  return run.activity.slice(-maxActivity).filter(entry=>labels.has(entry?.kind)&&stamp(entry.at))
    .map(({kind,at,afterText})=>({kind,at,afterText:afterText===true}));
}
const clock = {hour:'2-digit',minute:'2-digit',second:'2-digit'};
const first = new Intl.DateTimeFormat(undefined,{...clock,year:'numeric',month:'short',day:'numeric'});
const time = new Intl.DateTimeFormat(undefined,clock);
const endings = new Map([['finished','Finished'],['failed','Failed'],['interrupted','Interrupted'],
  ['unknown','Outcome uncertain'],['not sent','Not sent']]);
function events(run) {
  const activity = priorActivity(run);
  const tools = afterText => activity.filter(entry=>entry.afterText===afterText).map(entry=>[entry.at,labels.get(entry.kind)]);
  const steps = [
    [run.at,'Preparing'],[run.dispatchIntentAt,'Dispatch recorded'],[run.acceptedAt,'Accepted'],
    ...tools(false),[run.firstTextAt,'First text'],...tools(true),
    [run.stopRequestedAt,'Stop requested'],[run.endedAt,endings.get(run.state)]
  ];
  let day;
  return steps.filter(([at,label])=>label && stamp(at)).map(([at,label])=>{
    const date = new Date(at), localDay = date.toDateString();
    const format = localDay === day ? time : first;
    day = localDay;
    return format.format(date)+' · '+label;
  });
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const reasons = new Set(['stop','length','other','completed','Codex reported failed','Codex reported interrupted',
  'end_turn','max_tokens','stop_sequence']);
function metrics(value) {
  if (!value || typeof value !== 'object') return;
  const result = {input:count(value.input),output:count(value.output),reason:reasons.has(value.reason)?value.reason:'other'};
  if (['failed','interrupted'].includes(value.outcome)) result.outcome = value.outcome;
  return result;
}
function quota(run) {
  const usage = metrics(run.metrics);
  return usage ? 'Input '+(usage.input??'unknown')+' · output '+(usage.output??'unknown')+' tokens · '+usage.reason :
    'Token counts unavailable';
}

// Map known failures to fixed descriptions. Never render arbitrary OS or
// provider errors from either a live stream or a saved workspace record.
const {HELD,STALE,UNAVAILABLE}=require('./models-capacity');
const causes = new Map([
  ['reserved',HELD],['recheck',STALE],['storage',UNAVAILABLE],
  ['limit','The output limit exceeds the reported context. Choose a lower limit.'],
  ['effort','The model no longer advertises that effort. Edit the model settings.'],
  ['digest','The pinned model is missing or changed. Choose it again to review the new digest.'],
  ['quota','Codex reported a usage limit. Wait for reset or choose another profile.'],
  ['account','The account or provider version changed. Select and review a new account pin.'],
  ['profile','Native application changed. Select the binary and profile again.'],
  ['dropped','The stream closed before a final response.'],
  ['tool','Unexpected model, tool request or invalid Ollama stream. No tools were run.'],
  ['policy','Codex did not confirm the selected model, work folder and read-only policy.'],
  ['rerouted','Codex reported a model reroute. Review the native turn.'],
  ['thread','The original Codex thread changed. Review it in the native client first.'],
  ['deadline','Provider exceeded its deadline.'],
  ['capacity','The answer exceeded the 192 KiB storage limit.'],
  ['local','Ollama changed after confirmation. Check the connection and review again.'],
  ['response','Model or effort is no longer available. Choose another route explicitly.']
]);
const failures = new Map([...causes].map(([kind,message])=>[message,kind]));
for (const message of ['Codex account changed. Reconnect before sending again.',
  'Codex account updated during execution.','Claude profile changed.','Claude account changed during this turn.',
  'The selected API credential changed.']) failures.set(message,'account');
for (const message of ['API stream ended without a complete response.','Codex closed the protocol stream.',
  'Claude exited without a verified result.']) failures.set(message,'dropped');

function failure(error) {
  return failures.get(error?.message) || 'other';
}

function recover(run) {
  // Dispatch intent is persisted before sending. A process loss while
  // preparing is the one unfinished state known to precede dispatch.
  if (run.state==='preparing') {
    run.state = 'not sent';
    run.cause = 'restart';
  } else if (!endings.has(run.state)) {
    run.state = 'unknown';
    run.cause = 'restart';
  } else if (!causes.has(run.cause) && !['restart','cancel'].includes(run.cause)) {
    if (run.state==='not sent' || run.state==='unknown') {
      run.cause = stamp(run.stopRequestedAt) ? 'cancel' : failure({message:run.note});
    } else delete run.cause;
  }
  // Rebuild the presentation on every read. Never reuse free-form labels.
  delete run.events;
  run.activity = priorActivity(run);
  run.metrics = metrics(run.metrics);
  run.note = note(run);
  return run;
}

function note(run) {
  switch (run.state) {
    case 'preparing': return 'Checking the selected route.';
    case 'dispatching': return 'Waiting for the provider to respond.';
    case 'accepted': return 'Waiting for the first text.';
    case 'running': {
      const last=run.activity?.at(-1);
      if (last?.kind==='error' && (last.afterText || !run.firstTextAt))
        return 'Codex reported an error. Waiting for the final status.';
      return run.firstTextAt ? 'Receiving the reply.' : 'Activity reported. Waiting for text.';
    }
    case 'stop requested': return 'Disconnecting. Provider cancellation is unconfirmed.';
    case 'finished': return (run.answer ? '' : 'Provider finished without a text answer. ')+quota(run);
    case 'failed': case 'interrupted': return quota(run)+'. Check the native turn before repeating this request.';
    case 'not sent':
      if (run.cause==='restart') return 'The window closed before dispatch.';
      if (run.cause==='cancel') return 'Cancelled before dispatch.';
      return causes.get(run.cause) || 'Request not sent. Check the connection and settings.';
    case 'unknown':
      if (run.reviewed) return 'Uncertain outcome reviewed. Repeating this request may duplicate work.';
      if (run.cause==='restart') return 'Interrupted before a final response was recorded. Check local activity before repeating.';
      if (run.cause==='cancel') return 'Stopped listening. Server cancellation is unconfirmed.';
      return (causes.get(run.cause) || 'No verified final response.')+' Verify the outcome before repeating.';
    default: return 'Check the original attempt before repeating.';
  }
}

module.exports = {codexEvent,record,recover,events,metrics,quota,failure,note};
