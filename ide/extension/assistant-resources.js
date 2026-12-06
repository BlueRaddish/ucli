'use strict';
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const vscode = require('vscode');

const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
function cpu() {
  let idle=0,total=0;
  for(const core of os.cpus()){
    idle+=core.times.idle;
    total+=Object.values(core.times).reduce((a,b)=>a+b,0);
  }
  return {idle,total};
}
async function sample(pids) {
  if(process.platform!=='win32'||!pids.length||!vscode.workspace.isTrusted)return [];
  if(!pids.every(pid=>Number.isSafeInteger(pid)&&pid>0))return [];
  // No project executables, command lines, environment or process enumeration.
  // Only decimal process IDs supplied by owned terminal and browser handles.
  const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script='$ids=@('+pids.join(',')+'); '+
    'function Read-Usage { foreach ($n in $ids) { try { $p=[Diagnostics.Process]::GetProcessById($n); '+
    '[pscustomobject]@{pid=$n;memory=$p.WorkingSet64;ms=$p.TotalProcessorTime.TotalMilliseconds;'+
    'start=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds();at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()} '+
    '} catch {} } }; $one=@(Read-Usage); Start-Sleep -Milliseconds 500; '+
    '$two=@(Read-Usage); ConvertTo-Json -Compress -InputObject @($one+$two)';
  const {stdout}=await promisify(execFile)(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:5000,maxBuffer:65536});
  return JSON.parse(stdout.trim());
}
const mb = bytes=> Math.round(bytes/1048576)+' MiB';
async function resources({sessions,terminals,projects,showSession,browserProfiles=()=>[]}) {
  const selected=[];
  for(const [id,t] of terminals||[]){
    const session=sessions.get(id);
    if(session?.owned&&t.exitStatus===undefined&&vscode.window.terminals.includes(t)){
      selected.push({id,t,session});
    }
  }
  await Promise.all(selected.slice(0,64).map(async item=>{
    item.pid=await Promise.race([item.t.processId,delay(350)]);
  }));
  for(const browser of browserProfiles())selected.push({id:browser.id,browser,pid:browser.pid,
    session:{projectId:browser.projectId,name:browser.name,openedAt:new Date(browser.launched).toISOString()}});
  const pids=[...new Set(selected.map(item=>item.pid).filter(Number.isInteger))].slice(0,96);
  const first=cpu();
  const [samples]=await Promise.all([sample(pids).catch(()=>[]),delay(500)]);
  const end=cpu();
  const usage=end.total===first.total?'Unknown':Math.round(100*(1-(end.idle-first.idle)/(end.total-first.total)))+'%';
  let assigned=0;const counted=new Set();
  const rows=[{label:'This computer · CPU '+usage,description:mb(os.totalmem()-os.freemem())+' in use',
    detail:mb(os.totalmem())+' total · Includes unassigned processes, browser tabs and children'}];
  for(const {id,t,session,pid,browser} of selected){
    if(browser?!browser.alive():terminals.get(id)!==t||t.exitStatus!==undefined||!vscode.window.terminals.includes(t))continue;
    const [a,b]=samples.filter(s=>s.pid===pid);
    const owner=projects.list().find(p=>p.id===session.projectId);
    let description='Usage unavailable';
    if(a&&b&&a.start===b.start&&b.at>a.at&&Math.abs(a.start-Date.parse(session.openedAt))<120000){
      const fraction=(b.ms-a.ms)/(b.at-a.at)/Math.max(1,os.cpus().length);
      if(!counted.has(pid)){counted.add(pid);assigned+=fraction;}
      description='CPU '+(fraction*100).toFixed(1)+'% · '+mb(b.memory);
    }
    rows.push({id,t,browser,label:session.name.replaceAll('$(','\\$('),description,
      detail:(owner?.path||'Closed folder')+(browser?' · Browser PID ':' · Shell PID ')+(pid||'unknown')+' · Direct process only'});
  }
  const remaining=end.total===first.total?'Unknown':Math.max(0,100*(1-(end.idle-first.idle)/(end.total-first.total)-assigned)).toFixed(1)+'%';
  rows.splice(1,0,{label:'Unattributed CPU · ≈ '+remaining,
    detail:'Includes child processes, native tabs and other apps. Shared memory prevents an exact RAM split.'});
  rows.push({label:'Sample again',again:true});
  const choice=await vscode.window.showQuickPick(rows,{title:'Computer usage · One local sample',
    placeHolder:'Jump to a live shell or isolated browser. Sampling covers direct processes.'});
  if(choice?.again)return resources({sessions,terminals,projects,showSession,browserProfiles});
  if(choice?.browser)return choice.browser.focus();
  if(choice?.id&&terminals.get(choice.id)===choice.t)await showSession(choice.id);
}
module.exports={resources,sample};
