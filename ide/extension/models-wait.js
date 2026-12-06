'use strict';

// A wait pauses local submissions to one account. It never queues a request.
function resetTime(route,now=Date.now()) {
  if (route?.provider !== 'codex' || !route.quota?.blocked || !Array.isArray(route.quota.windows) ||
      !Number.isSafeInteger(route.checkedAt) || route.checkedAt > now || now-route.checkedAt >= 300000) return;
  const exhausted = route.quota.windows.filter(w=>w?.usedPercent === 100);
  if (!exhausted.length || exhausted.some(w=>!Number.isSafeInteger(w.resetsAt))) return;
  const until = Math.max(...exhausted.map(w=>w.resetsAt*1000));
  if (until > now && until <= now+366*86400000) return until;
}

function createWaits(context,{ensure,project,refresh,ui}) {
  const timers = new Map();
  const key = (id,route)=>'ucli.ide.models.wait.v1.'+id+'.'+route.digest;
  context.subscriptions.push({dispose(){
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }});
  function until(id,route) {
    if (route?.provider !== 'codex') return;
    const k = key(id,route), timestamp = context.workspaceState.get(k);
    if (!Number.isSafeInteger(timestamp) || timestamp <= Date.now()) return;
    if (!timers.has(k)) {
      const timer=setTimeout(()=>{
        timers.delete(k);
        if (project()?.id !== id) return;
        refresh();
        if (timestamp <= Date.now() && context.workspaceState.get(k) === timestamp)
          void ui.showInformationMessage('The Codex wait ended. Recheck usage before sending. Nothing was queued.');
      },Math.min(2147483647,timestamp-Date.now()));
      timer.unref?.();
      timers.set(k,timer);
    }
    return timestamp;
  }
  async function change(id,route) {
    ensure(id);
    const prior=until(id,route);
    const when=prior || resetTime(route);
    if (!when) throw new Error('No fresh reset time is available. Check account usage again.');
    const action=prior ? 'End wait' : 'Wait for reset';
    const answer=await ui.showWarningMessage(action+' · '+route.profile.label+'?',{modal:true,detail:[
      new Date(when).toLocaleString(),
      'This pause covers the same Codex account across presets in this project. It survives a restart. No draft is queued and no request will run at reset. Recheck availability yourself.'
    ].join('\n\n')},action);
    if (answer !== action) return;
    ensure(id);
    if (!prior && resetTime(route)!==when) throw new Error('Usage expired. Check the account again.');
    const k=key(id,route);
    await context.workspaceState.update(k,prior ? undefined : when);
    clearTimeout(timers.get(k));
    timers.delete(k);
    until(id,route);
    refresh();
  }
  return {until,change};
}

module.exports = {createWaits,resetTime};
