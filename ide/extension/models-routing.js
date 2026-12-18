'use strict';

// Only structured observations from an explicit connection check qualify.
// Never infer spare capacity from token counts, plan names or display strings.
const lifetime = 5 * 60 * 1000;
const pool = route => route?.provider === 'codex' && route.digest ? route.digest : undefined;

function observed(route,info) {
  return {...route,usage:info.usage,quota:info.quota,checkedAt:info.checkedAt ?? Date.now()};
}

function capacity(route,now) {
  const age = now - route.checkedAt;
  const quota = route.quota;
  if (!Number.isSafeInteger(route.checkedAt) || age < 0 || typeof quota?.blocked !== 'boolean') return {detail:'Quota unknown'};
  const when = ' · checked ' + new Date(route.checkedAt).toLocaleTimeString();
  if (age >= lifetime) return {detail:'Stale quota' + when};
  const windows = quota.windows;
  const valid = Array.isArray(windows) && windows.length && windows.every(w=>
    Number.isFinite(w?.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100 &&
    Number.isSafeInteger(w.resetsAt) && w.resetsAt > 0 && w.resetsAt <= 8640000000000);
  if (!valid) return {detail:(quota.blocked ? 'Limit reached' : 'Quota or reset unknown') + when};
  if (windows.some(w=>w.resetsAt * 1000 <= now)) return {detail:'Reset passed · recheck usage' + when};
  const strictest = windows.reduce((a,b)=>a.usedPercent > b.usedPercent ? a : b);
  const reset = ' · reset ' + new Date(strictest.resetsAt * 1000).toLocaleString();
  if (quota.blocked || strictest.usedPercent === 100) return {detail:'Limit reached' + reset + when};
  const remaining = 100 - strictest.usedPercent;
  return {remaining,resetAt:strictest.resetsAt*1000,detail:remaining + '% left' + reset + when};
}

function compare({route:current,presets},now=Date.now(),reason=()=>'') {
  const entries = [...(current ? [{title:'Current pin',route:current,current:true}] : []),...presets];
  const pools = new Map();
  for (const {route} of entries) {
    const key = pool(route);
    if (!key) continue;
    const prior = pools.get(key);
    const value = capacity(route,now);
    const time = Number.isSafeInteger(route.checkedAt) ? route.checkedAt : 0;
    // One account shares a pool. At equal timestamps use the more cautious reading.
    if (!prior || time > prior.time || (time === prior.time && (value.remaining ?? 0) < (prior.remaining ?? 0)))
      pools.set(key,{time,...value,route});
  }
  // Apply the reservation to the freshest observation for the whole pool,
  // including aliases that were checked at a different time.
  for (const [key,sample] of pools) {
    const unavailable=reason(sample.route);
    if (unavailable) pools.set(key,{route:sample.route,detail:unavailable});
  }
  const seen = new Set();
  const rows = entries.map(entry=>{
    const {route} = entry;
    const key = pool(route);
    const sample = pools.get(key);
    let reason;
    if (!route.provider) reason = 'Local · capacity unknown';
    else if (route.provider === 'anthropic') reason = 'Paid API · excluded';
    else if (!sample) reason = 'Quota unknown';
    else if (entry.current) reason = 'Current';
    else if (key === pool(current)) reason = 'Shares current quota';
    else if (current && (current.provider !== route.provider || current.name !== route.name ||
      (current.effort ?? null) !== (route.effort ?? null))) reason = 'Different provider, model or effort';
    else if (seen.has(key)) reason = 'Shared quota already listed';
    else if (!sample.remaining) reason = 'Unavailable';
    else seen.add(key);
    return {...entry,eligible:!reason,remaining:sample?.remaining,resetAt:sample?.resetAt,latest:sample?.route,
      detail:[reason,sample?.detail].filter(Boolean).join(' · ')};
  });
  return rows.sort((a,b)=>Number(!!b.current)-Number(!!a.current) ||
    Number(b.eligible)-Number(a.eligible) || (b.remaining || 0)-(a.remaining || 0));
}

module.exports = {compare,observed,pool};
