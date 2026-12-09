'use strict';

const {init,load}=require('./plan');
const {run,status}=require('./run');

const usage=[
  'node worker/cli.js init ABSOLUTE_NEW_FOLDER --input ABSOLUTE_TEXT_FILE --mode local|ollama',
  '  [--model ID --digest HEX --max-tokens N --max-total-tokens N]',
  '  [--start UTC_ISO [--every SECONDS --count N] [--grace SECONDS]]',
  'node worker/cli.js review ABSOLUTE_FOLDER',
  'node worker/cli.js run ABSOLUTE_FOLDER --approve REVIEW_HASH [--watch]',
  'node worker/cli.js status ABSOLUTE_FOLDER'
].join('\n');

function parse(action,args){
  const initFlags=['input','mode','model','digest','max-tokens','max-total-tokens','start','every','count','grace'];
  const allowed=action==='init'?initFlags:action==='run'?['approve','watch']:[];
  const result={};
  for(let i=0;i<args.length;i++){
    const flag=args[i],k=flag.slice(2);
    if(!flag.startsWith('--')||!allowed.includes(k)||Object.hasOwn(result,k))throw new Error('Unexpected or duplicate flag.');
    if(k==='watch'){result[k]=true;continue;}
    const value=args[++i];
    if(!value||value.startsWith('--'))throw new Error('Missing flag value.');
    if(['every','count','max-tokens','max-total-tokens','grace'].includes(k)){
      if(!/^[1-9][0-9]{0,8}$/.test(value))throw new Error('Use positive integer limits.');
      result[k]=Number(value);
    }else result[k]=value;
  }
  return result;
}

async function main([action,root,...args]){
  if(action==='--help'||!action){process.stdout.write(usage+'\n');return;}
  if(!root||!['init','review','run','status'].includes(action))throw new Error(usage);
  const opts=parse(action,args);
  let result;
  if(action==='init'){
    const {job}=init(root,{input:opts.input,mode:opts.mode,model:opts.model,digest:opts.digest,
      maxTokens:opts['max-tokens'],maxTotalTokens:opts['max-total-tokens'],startAt:opts.start,
      everySeconds:opts.every,count:opts.count,graceSeconds:opts.grace});
    result={jobId:job.jobId,state:'ready',note:'Review the saved input and limits on this host before approving a run.'};
  }else if(action==='review'){
    const saved=load(root);
    result={...saved,notice:saved.job.mode==='local'?'Offline counts only. No model calls.':
      'Each eligible occurrence can submit this exact snapshot to loopback Ollama. No tools or paid fallback.'};
  }else if(action==='status'){
    result=status(root);
  }else{
    const controller=new AbortController();
    const stop=()=>controller.abort();
    process.on('SIGINT',stop);process.on('SIGTERM',stop);
    try{
      result=await run(root,{approval:opts.approve,watch:!!opts.watch,signal:controller.signal});
      if(['failed','unknown'].includes(result.state))process.exitCode=2;
      else if(result.missed)process.exitCode=3;
    }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
  }
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}

if(require.main===module)main(process.argv.slice(2)).catch(error=>{
  process.stderr.write((error.code?'Worker operation failed ('+error.code+'). Check the local workspace.':error.message)+'\n');
  process.exitCode=1;
});
module.exports={main,parse};
