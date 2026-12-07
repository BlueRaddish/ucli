'use strict';
// v1 plans without a specification keep their existing evidence and launch policy.
const types={text:'Text',integer:'Whole number',revision:'Git commit ID',artifact:'Verified file receipt'};
const tools={manual:'Manual evidence',command:'Pinned project command',native:'Reviewed terminal',
  handoff:'Reviewed draft',files:'Saved files',patches:'Committed patches',selection:'Editor selection',note:'Notes'};
const accounts={local:'Local review and drafts only',owner:'Owner reviews the external account'};
const additions=['files','patches','selection','note'];
const portName=v=>typeof v==='string'&&/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(v);
const namePrompt='Use a letter first, then letters, digits, _ or - (up to 48 characters).';
const source=(plan,id)=>plan.steps.find(s=>s.id===id);
const proof=s=>s?.attempts.at(-1)?.state==='verified'?s.attempts.at(-1).proof:undefined;

function spec(step){
  return step.spec||{output:{name:'result',type:'text'},inputs:[],
    tools:step.kind==='handoff'?[step.kind,...additions]:[step.kind],
    account:['native','command'].includes(step.kind)?'owner':'local'};
}
function typed(type,value){
  if(typeof value!=='string'||!value.trim()||value.length>800||/[\p{Cc}\p{Cf}]/u.test(value))return false;
  switch(type){
    case 'text':return true;
    case 'integer':return /^-?(?:0|[1-9]\d*)$/.test(value)&&Number.isSafeInteger(Number(value));
    case 'revision':return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
    case 'artifact':return /^.+ · [1-9]\d* bytes · SHA-256 [a-f0-9]{64}$/i.test(value);
    default:return false;
  }
}
function validateSpec(step){
  if(step.spec===undefined)return;
  const s=step.spec;
  const validPort=p=>p&&portName(p.name)&&typeof p.type==='string'&&Object.hasOwn(types,p.type);
  if(!s||!validPort(s.output)||!Array.isArray(s.inputs)||s.inputs.length>16||
     !Array.isArray(s.tools)||s.tools.length>8||s.tools.some(x=>typeof x!=='string'||!Object.hasOwn(tools,x))||
     !Object.hasOwn(accounts,s.account)||typeof s.account!=='string'||
     (s.conversation!==undefined&&(typeof s.conversation!=='string'||!s.conversation||s.conversation.length>180))||
     s.inputs.some(i=>!validPort(i)||(i.from!==undefined&&(typeof i.from!=='string'||!i.from||
       i.value!==undefined||!step.after.includes(i.from)))||
       (i.value!==undefined&&!typed(i.type,i.value)))||
     new Set(s.inputs.map(i=>i.name.toLowerCase())).size!==s.inputs.length)
    throw new Error('Invalid workflow ports or constraints. The saved plan has been preserved.');
  if(proof(step)&&!typed(s.output.type,proof(step)))throw new Error('Verified evidence does not match its output type.');
}

function inputs(plan,step){
  return spec(step).inputs.map(port=>{
    const parent=port.from&&source(plan,port.from);
    return {...port,output:parent?spec(parent).output.name:undefined,
      value:port.from?proof(parent):port.value};
  });
}
function problems(plan,step){
  const s=spec(step),errors=[];
  if(!s.tools.includes(step.kind)||s.tools.some(t=>t!==step.kind&&!(step.kind==='handoff'&&additions.includes(t))))
    errors.push('Incompatible tools · review the allowed tools for this step');
  if(s.account==='local'&&['native','command'].includes(step.kind))
    errors.push('Local-only policy excludes terminals and commands');
  if(s.conversation&&step.kind!=='handoff')errors.push('Only an Agent draft can use a conversation destination');
  for(const port of inputs(plan,step)){
    if(!port.from&&!port.value)errors.push('Missing input · '+port.name);
    if(!port.from&&port.type==='artifact')errors.push('Connect a verified file output · '+port.name);
    if(port.from){
      const parent=source(plan,port.from);
      if(!parent||!step.after.includes(port.from))errors.push('Missing producer · '+port.name);
      else if(spec(parent).output.type!==port.type)errors.push('Incompatible input · '+port.name+' expects '+types[port.type]);
      else if(port.value!==undefined&&!typed(port.type,port.value))errors.push('Invalid evidence · '+port.name);
    }
  }
  return errors;
}
function describeInputs(plan,step){
  return inputs(plan,step).map(i=>{
    if(!typed(i.type,i.value))throw new Error('A verified input is required · '+i.name);
    return i.name+' ('+types[i.type]+') · '+i.value;
  });
}
function copySpec(step,ids){
  const s=structuredClone(step.spec);
  for(const port of s.inputs){
    if(port.from)port.from=ids.get(port.from);
    else delete port.value;
  }
  return s;
}
function connect(plan,step,from,name){
  const parent=source(plan,from);
  if(!parent||parent===step)throw new Error('Choose a separate step in this plan.');
  const seen=new Set();
  function visit(node){
    if(node===step)throw new Error('This connection would create a cycle.');
    if(seen.has(node.id))return;
    seen.add(node.id);
    node.after.forEach(id=>visit(source(plan,id)));
  }
  visit(parent);
  const s=structuredClone(spec(step));
  if(!portName(name))throw new Error(namePrompt);
  if(s.inputs.some(i=>i.name.toLowerCase()===name.toLowerCase()))throw new Error('Choose a unique input name.');
  if(s.inputs.length>=16)throw new Error('Each step supports 16 inputs.');
  const managed=!step.after.includes(from)||s.inputs.some(i=>i.from===from&&i.managed);
  s.inputs.push({name,type:spec(parent).output.type,from,managed});
  if(!step.after.includes(from))step.after.push(from);
  step.spec=s;
}
function disconnect(step,name){
  const s=structuredClone(spec(step));
  const port=s.inputs.find(i=>i.name===name);
  if(!port)throw new Error('Input no longer exists.');
  s.inputs=s.inputs.filter(i=>i!==port);
  if(port.managed&&port.from&&!s.inputs.some(i=>i.from===port.from))
    step.after=step.after.filter(id=>id!==port.from);
  step.spec=s;
}

module.exports={types,tools,accounts,additions,portName,namePrompt,spec,typed,validateSpec,inputs,problems,describeInputs,copySpec,connect,disconnect};
