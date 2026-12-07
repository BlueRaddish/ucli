'use strict';
const {newStep,layers,latest}=require('./workflowCore');
const {spec,types,tools,accounts,additions,problems,portName,namePrompt,typed,connect,disconnect}=require('./workflowPorts');

function deliveryTemplate(){
  const start=newStep('Confirm scope','manual',[],'Record the approved scope in one sentence.');
  const result=newStep('Review the change','manual',[],'Record the result and remaining risks.');
  const delivery=newStep('Prepare delivery','handoff',[],'Review the editable Agent draft and record the local receipt.');
  const steps=[start,result,delivery];
  for(const [i,s] of steps.entries())s.spec={...spec(s),output:{name:['scope','findings','receipt'][i],type:'text'}};
  start.spec.inputs=[{name:'brief',type:'text'}];
  connect({steps},result,start.id,'approvedScope');
  connect({steps},delivery,result.id,'summary');
  return steps;
}

function design({ui,ask,conversation,ensure,launchers}){
  async function preflight(p,plan){
    ensure(p);
    if(!plan.steps.length)throw new Error('Add at least one step.');
    layers(plan);
    for(const s of plan.steps){
      const issues=problems(plan,s);
      if(issues.length)throw new Error(s.name+' · '+issues.join(' · '));
    }
    const commands=plan.steps.filter(s=>s.kind==='command'&&latest(s)?.state!=='verified');
    if(commands.length){
      const {items}=await launchers.list();
      ensure(p);
      for(const s of commands)if(!items.some(c=>c.id===s.commandId))
        throw new Error(s.name+' · Command changed. Edit this step to review the new definition.');
    }
  }

  async function name(title,value){
    const text=await ask(title,namePrompt,value,48);
    if(text&&!portName(text))throw new Error(namePrompt);
    return text;
  }
  async function type(title,prior){
    return (await ui.showQuickPick(Object.entries(types).filter(([id])=>id!=='artifact'||title==='Output type')
      .map(([id,label])=>({id,label})).sort((a,b)=>Number(b.id===prior)-Number(a.id===prior)),
      {title,placeHolder:'Git commit IDs must have 40 or 64 hexadecimal digits'}))?.id;
  }
  async function configure(p,plan,s,m){
    ensure(p);
    if(latest(s)&&!['failed','skipped'].includes(latest(s).state))throw new Error('Copy this run before changing a started step.');
    const config=structuredClone(spec(s));
    if(m.action==='connect'){
      const parent=plan.steps.find(x=>x.id===m.source);
      if(!parent)throw new Error('Choose a valid source output.');
      const output=spec(parent).output;
      const value=await name('Connect output',output.name);
      if(!value)return;
      connect(plan,s,parent.id,value);
      return true;
    }
    if(m.action==='dropInput'){
      if(await ui.showWarningMessage('Remove input '+m.input+'?',{modal:true,
        detail:'The dependency is also removed if this was its last named connection and it was created by connecting steps.'},'Remove')!=='Remove')return;
      disconnect(s,m.input);return true;
    }
    if(m.action==='setInput'){
      const input=config.inputs.find(i=>i.name===m.input&&!i.from);
      if(!input)throw new Error('Select a run input to set.');
      const value=await ask('Input · '+input.name,types[input.type]+' · stored in this run. Avoid secrets.',input.value,800);
      if(!value)return;
      if(!typed(input.type,value))throw new Error('Expected '+types[input.type]+' for '+input.name+'.');
      input.value=value;
    }else if(m.action==='addInput'){
      if(config.inputs.length>=16)throw new Error('Each step supports 16 inputs.');
      const id=await name('Name required input','input');
      if(!id)return;
      if(config.inputs.some(i=>i.name.toLowerCase()===id.toLowerCase()))throw new Error('Choose a unique input name.');
      const kind=await type('Input type');
      if(!kind)return;
      config.inputs.push({name:id,type:kind});
    }else if(m.action==='output'){
      const id=await name('Name output',config.output.name);
      if(!id)return;
      const kind=await type('Output type',config.output.type);
      if(!kind)return;
      config.output={name:id,type:kind};
    }else if(m.action==='policy'){
      const allowed=await ui.showQuickPick(Object.entries(accounts).map(([id,label])=>({id,label,
        detail:id==='local'?'Block command and terminal launches':'UCLI cannot verify CLI identity. Confirm the account manually.'}))
        .sort((a,b)=>Number(b.id===config.account)-Number(a.id===config.account)),
        {title:'Account constraint',placeHolder:'Owner review is required for external tools'});
      if(!allowed)return;
      config.account=allowed.id;
      config.tools=[s.kind];
      if(s.kind==='handoff'){
        const selected=await ui.showQuickPick(additions.map(id=>({id,label:tools[id],picked:spec(s).tools.includes(id)})),
          {title:'Allowed draft additions',canPickMany:true,placeHolder:'Select none for instructions and connected evidence only'});
        if(!selected)return;
        config.tools.push(...selected.map(x=>x.id));
        const current=conversation();
        const destination=await ui.showQuickPick([{label:'Current Agent draft at delivery',value:undefined},
          ...(current?[{label:'Only this saved conversation',description:current,value:current}]:[])],
          {title:'Delivery destination',placeHolder:'Each append requires a fresh preview. No automatic send.'});
        if(!destination)return;
        config.conversation=destination.value;
      }else delete config.conversation;
    }else return;
    s.spec=config;
    return true;
  }
  return {preflight,configure};
}

module.exports={deliveryTemplate,design};
