'use strict';
// This file is also the standalone Node entrypoint. It needs no editor API,
// network access, source text or project filesystem permissions to run.
const path=require('node:path');
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');

const MAX_DURATION=24*60*60*1000;
const validId=s=>typeof s==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const validProject=s=>typeof s==='string'&&/^project-[0-9a-f]{24}$/.test(s);
function files(root,lease){
  if(!validId(lease))throw new Error('Invalid local watch ID.');
  const prefix=path.join(root,lease);
  return {plan:prefix+'.plan.json',status:prefix+'.status.json',stop:prefix+'.stop'};
}
async function read(file){
  try{
    const info=await fs.lstat(file);
    if(!info.isFile()||info.size>128*1024)throw new Error('Invalid reminder watch data.');
    return JSON.parse(await fs.readFile(file,'utf8'));
  }catch(error){if(error.code!=='ENOENT')throw error;}
}
async function write(file,data){
  const tmp=file+'.'+randomUUID()+'.tmp';
  await fs.writeFile(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
  try{await fs.rename(tmp,file);}
  finally{await fs.rm(tmp,{force:true});}
}
async function owner(root){
  const state=await read(path.join(root,'current.json'));
  if(!state)return;
  if(!validId(state.lease)||!validProject(state.projectId)||
      !Number.isSafeInteger(state.started)||!Number.isSafeInteger(state.until)||
      state.until<=state.started||state.until-state.started>MAX_DURATION)
    throw new Error('The reminder watch record is damaged.');
  return state;
}
async function stopRequested(file){
  try{await fs.lstat(file);return true;}
  catch(error){if(error.code==='ENOENT')return false;throw error;}
}

async function run(root,lease){
  if(!path.isAbsolute(root))throw new Error('Use an absolute watch folder.');
  const loc=files(root,lease),initial=await owner(root);
  if(initial?.lease!==lease||initial.started>Date.now()+60000||initial.until<=Date.now())return;
  const started=process.hrtime.bigint();
  const duration=BigInt(initial.until-Date.now())*1000000n;
  // An exclusive initial heartbeat prevents a second copy of the same launch.
  const status={lease,projectId:initial.projectId,pid:process.pid,at:Date.now(),phase:'starting',receipts:[]};
  await fs.writeFile(loc.status,JSON.stringify(status),{flag:'wx',mode:0o600});
  const due=new Map();
  let stopping=false;
  for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{stopping=true;});
  for(;;){
    const current=await owner(root);
    if(current?.lease!==lease||current.projectId!==initial.projectId)return;
    const now=Date.now();
    const expired=now>=initial.until||process.hrtime.bigint()-started>=duration;
    if(stopping||expired||await stopRequested(loc.stop)){
      status.phase=expired?'expired':'stopped';
      status.at=now;
      await write(loc.status,status);
      return;
    }
    const plan=await read(loc.plan);
    if(plan?.lease!==lease||plan.projectId!==initial.projectId||!Array.isArray(plan.tasks)||plan.tasks.length>400)
      throw new Error('Invalid watch plan.');
    const eligible=new Set();
    for(const item of plan.tasks){
      if(!validId(item.id)||!Number.isSafeInteger(item.due)||item.due>now)continue;
      const key=item.id+'/'+item.due;
      eligible.add(key);
      if(!due.has(key))due.set(key,{id:item.id,due:item.due,at:now});
    }
    for(const key of due.keys())if(!eligible.has(key))due.delete(key);
    status.receipts=[...due.values()];
    status.at=now;
    status.phase='running';
    await write(loc.status,status);
    await new Promise(resolve=>setTimeout(resolve,5000));
  }
}
if(require.main===module){
  run(process.argv[2],process.argv[3]).catch(()=>{process.exitCode=1;});
}
module.exports={MAX_DURATION,validId,validProject,read,write,owner,files,stopRequested};
