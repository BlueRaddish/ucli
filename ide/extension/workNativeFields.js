'use strict';
// The hook and editor both project native input onto this allowlist. Never
// include prompt, description, transcript, shell text or tool input values.
const kinds=Object.freeze({
  permission:'Permission requested',
  memberStart:'Subagent started',memberStop:'Subagent stopping',memberIdle:'Teammate going idle',
  taskCreated:'Task creation reported',taskCompleted:'Task completion reported',
  memberQuestion:'Agent input requested'
});
const tools=['Bash','PowerShell','Read','Edit','Write','MultiEdit','NotebookEdit','Glob','Grep','WebFetch','WebSearch',
  'Agent','TaskCreate','TaskUpdate','Task','AskUserQuestion','ExitPlanMode','External','Other'];
const modes=['default','acceptEdits','plan','dontAsk','bypassPermissions','auto'];
const fields=['command','file_path','notebook_path','path','pattern','url','query','content','old_string','new_string','prompt','taskId'];
const identifier=s=>typeof s==='string'&&/^[a-zA-Z0-9_.-]{1,80}$/.test(s)?s:undefined;
function clean(data){
  if(!data||typeof data.kind!=='string'||!Object.hasOwn(kinds,data.kind))return;
  const out={kind:data.kind};
  for(const key of ['agentId','agentType','member','team','taskId']){
    if(key==='taskId'&&!['taskCreated','taskCompleted'].includes(out.kind))continue;
    if(data[key]===undefined)continue;
    if(!identifier(data[key]))return;
    out[key]=data[key];
  }
  if(out.kind==='permission'){
    out.tool=tools.includes(data.tool)?data.tool:'Other';
    if(modes.includes(data.mode))out.mode=data.mode;
    out.fields=fields.filter(k=>Array.isArray(data.fields)&&data.fields.includes(k));
    Object.freeze(out.fields);
  }
  if(['taskCreated','taskCompleted'].includes(out.kind)&&!out.taskId)return;
  if(['memberStart','memberStop'].includes(out.kind)&&!out.agentId)return;
  if(['memberQuestion','memberIdle'].includes(out.kind)&&!out.member&&!out.agentId)return;
  return Object.freeze(out);
}
function observe(input,team){
  const kind=({
    PermissionRequest:'permission',SubagentStart:'memberStart',SubagentStop:'memberStop',
    TaskCreated:'taskCreated',TaskCompleted:'taskCompleted',TeammateIdle:'memberIdle'
  })[input.hook_event_name];
  const question=input.hook_event_name==='Notification'&&input.agent_id&&
    ['permission_prompt','idle_prompt','elicitation_dialog'].includes(input.notification_type);
  if(!kind&&!question)return;
  if(!team&&(kind!=='permission'||input.agent_id))return;
  const tool=typeof input.tool_name==='string'&&input.tool_name.startsWith('mcp__')?'External':input.tool_name;
  return clean({kind:question?'memberQuestion':kind,agentId:input.agent_id,agentType:team?identifier(input.agent_type):undefined,
    member:team?identifier(input.teammate_name):undefined,team:team?identifier(input.team_name):undefined,taskId:identifier(input.task_id),
    tool,mode:input.permission_mode,fields:Object.keys(input.tool_input||{})});
}
function allowed(meta,team){
  return team||meta.kind==='permission'&&!meta.agentId&&!meta.member&&!meta.team&&!meta.taskId;
}
function describe(meta){
  const title=kinds[meta.kind]+(meta.kind==='permission'?' · '+meta.tool:'');
  const scope=[meta.agentType,meta.member,meta.agentId&&'Agent '+meta.agentId,meta.taskId&&'Task '+meta.taskId].filter(Boolean).join(' · ');
  return {title,detail:scope||'Review in the original Claude Code terminal.',
    state:['permission','memberQuestion'].includes(meta.kind)?'waiting':'log'};
}
module.exports={clean,observe,allowed,describe};
