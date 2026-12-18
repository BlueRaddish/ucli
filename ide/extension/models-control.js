'use strict';

const {validSteer}=require('./models-codex');
const {record}=require('./models-events');
const {accountTag}=require('./models-providers');

function available(task,run) {
  return !!run && task?.run===run && !!task.controls && !task.pendingControl &&
    !task.controlClosed && !task.controller.signal.aborted && run.route.provider==='codex' &&
    !!run.sessionId && !!run.turnId && ['accepted','running'].includes(run.state);
}

// A review belongs to one running turn. Never carry a decision to another
// task, repeat after an uncertain response, or treat acknowledgement as exit.
async function reviewControl({task,run,kind,ui,check,refresh}) {
  const steering=kind==='steer';
  if (!steering && kind!=='interrupt') throw Error('Unknown turn action.');
  check(task);
  if (!available(task,run)) throw Error('This turn is no longer available for control.');
  const controls=task.controls;
  task.pendingControl=true;
  function recheck(){
    check(task);
    if (task.run!==run || task.controls!==controls || !['accepted','running'].includes(run.state))
      throw Error('The active Codex turn changed. Reopen the attempt.');
  }
  try {
    let text;
    if (steering) {
      text=await ui.showInputBox({title:'Steer this Codex turn',
        prompt:'Add an instruction to this turn only. Your Agent draft stays separate.',
        validateInput:value=>validSteer(value)?undefined:'Enter up to 16 KiB of plain text.'});
      if (text===undefined) return;
      if (!validSteer(text)) throw Error('Enter up to 16 KiB of plain text.');
      recheck();
    }
    const button=steering?'Send instruction':'Request interrupt';
    const details=[accountTag(run.route)+' · '+run.route.name,run.sessionId+' · '+run.turnId,
      steering?'Codex can use this instruction while the current turn is active. Previous output and actions remain. Subscription usage or overages may apply.':
        'Ask Codex to interrupt this turn and keep listening for the final status. It may still finish.',
      steering?'The native client may retain your instruction. UCLI records the control status only.':null,
      steering?text:null];
    if (await ui.showWarningMessage(steering?'Steer the current Codex turn?':'Interrupt the current Codex turn?',
      {modal:true,detail:details.filter(Boolean).join('\n\n')},button)!==button) return;
    recheck();
    record(run,kind+'Request');
    try { await task.checkpoint(); }
    catch { throw Error('The control could not be recorded. Nothing was sent.'); }
    recheck();
    try {
      if (steering) await controls.steer(text);
      else await controls.interrupt();
    } catch {
      task.controlClosed=true;
      if (task.controls===controls && !task.controller.signal.aborted) {
        record(run,kind+'Unknown');
        await task.checkpoint();
        refresh();
      }
      throw Error('Codex did not confirm this control. Check the native turn before taking another action.');
    }
    if (task.controls!==controls || task.controller.signal.aborted) return;
    if (!steering) task.controlClosed=true;
    record(run,kind+'Ack');
    try { await task.checkpoint(); }
    catch { task.controlClosed=true; throw Error('Codex acknowledged the control but its receipt could not be saved. Check the original turn.'); }
    refresh();
  } finally { task.pendingControl=false; }
}

module.exports={available,reviewControl};
