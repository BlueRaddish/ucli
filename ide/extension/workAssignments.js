'use strict';
// Team-only owner changes. Acknowledged native results are observations,
// never authority to change tasks. Unknown owners replace stale matches.
const {createHash}=require('node:crypto');
const label=value=>typeof value==='string'&&/^[a-zA-Z0-9_.-]{1,80}$/.test(value);
const key=value=>createHash('sha256').update(value).digest('hex');
function observeOwner(input){
  if(input.hook_event_name!=='PostToolUse'||input.tool_name!=='TaskUpdate')return;
  const submitted=input.tool_input,response=input.tool_response;
  if(!label(submitted?.taskId)||submitted.taskId!==response?.taskId||response.success!==true||
    !Array.isArray(response.updatedFields)||!response.updatedFields.includes('owner'))return;
  return {kind:'owner',taskId:submitted.taskId,match:label(submitted.owner)?key(submitted.owner):''};
}
function assignments(refresh){
  const latest=new Map();
  function record({projectId,paneId,sessionId,turnId,taskId,match}){
    if(!label(taskId)||typeof match!=='string'||(match&&!/^[a-f0-9]{64}$/.test(match)))return;
    const id=JSON.stringify([projectId,paneId,sessionId,taskId]);
    latest.delete(id);
    latest.set(id,{projectId,paneId,sessionId,turnId,taskId,match,at:Date.now()});
    if(latest.size>300)latest.delete(latest.keys().next().value);
    refresh();
  }
  function list(projectId){
    return [...latest.values()].filter(item=>item.projectId===projectId).map(item=>({...item}));
  }
  return {record,list,clear:()=>latest.clear()};
}
// Only match an observed member identifier or teammate name. An agent
// type such as "reviewer" can refer to many people in the same session.
function owners(session,reports,events){
  const result=[];
  for(const report of reports){
    if(report.paneId!==session.pane||report.sessionId!==session.session)continue;
    const candidates=new Set();
    let replaced=false;
    for(const e of events){
      if(e.paneId!==report.paneId||e.sessionId!==report.sessionId||e.projectId!==report.projectId||
        e.source!=='Claude Code'||!e.native)continue;
      const meta=e.native;
      if(meta.taskId===report.taskId&&Date.parse(e.at)>report.at&&
          ['taskCreated','taskCompleted'].includes(meta.kind))replaced=true;
      if([meta.agentId,meta.member].some(v=>label(v)&&key(v)===report.match)){
        const id=meta.agentId?'id:'+meta.agentId:JSON.stringify(['member',meta.team,meta.member]);
        if(session.members.has(id))candidates.add(id);
      }
    }
    if(!replaced)result.push({taskId:report.taskId,at:report.at,
      member:candidates.size===1?session.members.get([...candidates][0]):undefined});
  }
  return result;
}
module.exports={observeOwner,assignments,owners};
