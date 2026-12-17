'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {spawn}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createActivity}=require('../extension/activity');
const {createNativeWork,current,group}=require('../extension/workNative');
function context(){
  const storage=new Map();
  return {storage,subscriptions:[],workspaceState:{get:(k,d)=>structuredClone(storage.get(k)??d),
    update:async(k,v)=>storage.set(k,structuredClone(v))}};
}
const p={id:'p',name:'Demo',path:'/project'};
const base={id:'event',projectId:p.id,paneId:'pane',source:'Claude Code',turnId:'t',sessionId:'s',
  title:'Permission requested',state:'waiting',native:{kind:'permission',tool:'Bash',fields:['command'],mode:'default'}};
async function setup(t,team){
  const temp=await fs.realpath(os.tmpdir()),cwd=await fs.mkdtemp(path.join(temp,'ucli-native-'));
  const ctx=context(),activity=createActivity(ctx);
  const saved=process.env.PATH;
  const binary=path.join(cwd,process.platform==='win32'?'claude.exe':'claude');
  const example=path.join(cwd,'read me.js');
  t.after(async()=>{
    process.env.PATH=saved;
    activity.dispose();
    assert.equal(path.dirname(cwd),temp);
    assert.match(path.basename(cwd),/^ucli-native-[a-zA-Z0-9]+$/);
    await fs.rm(cwd,{recursive:true,force:true,maxRetries:5});
  });
  await fs.writeFile(binary,'Fixture never executed',{mode:0o700});
  await fs.writeFile(example,'synthetic');
  process.env.PATH=[cwd,path.dirname(process.execPath)].join(path.delimiter);
  const launch=await activity.prepareClaude({projectId:p.id,paneId:'pane',cwd,nativeTeam:team});
  assert.equal(launch.shellPath,binary);
  const hooks=JSON.parse(await fs.readFile(launch.shellArgs[1],'utf8')).hooks;
  const emit=(kind,extra={})=>new Promise((resolve,reject)=>{
    const hook=hooks[kind][0].hooks[0];
    assert.equal(hook.command.toLowerCase(),process.execPath.toLowerCase());
    const child=spawn(hook.command,hook.args,{shell:false,windowsHide:true});
    let stdout='',stderr='';
    child.on('error',reject);
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.on('close',code=>resolve({code,stdout,stderr}));
    child.stdin.end(JSON.stringify({hook_event_name:kind,session_id:'s',prompt_id:'t',cwd,
      transcript_path:'private transcript',message:'private message',last_assistant_message:'private answer',
      prompt:'private prompt',task_subject:'private task',task_description:'private details',...extra}));
  });
  const observe=async(...args)=>assert.deepEqual(await emit(...args),{code:0,stdout:'',stderr:''});
  return {ctx,activity,example,hooks,emit,observe};
}
test('real hook helper observes permission scope without forwarding raw arguments or decisions',async t=>{
  const {ctx,activity,example,hooks,emit,observe}=await setup(t,false);
  for(const key of ['TaskCreated','TaskCompleted','TeammateIdle','SubagentStart','SubagentStop'])assert.ok(!hooks[key]);
  await observe('UserPromptSubmit');
  await observe('PermissionRequest',{tool_name:'Edit',permission_mode:'acceptEdits',agent_type:'private-role',team_name:'private-team',teammate_name:'private-member',
    tool_input:{file_path:example,old_string:'private before',new_string:'private after',other_secret:'private value'}});
  const alert=activity.list()[0];
  assert.equal(alert.file,'read me.js');
  assert.equal(alert.state,'waiting');
  assert.deepEqual(alert.native,{kind:'permission',mode:'acceptEdits',tool:'Edit',fields:['file_path','old_string','new_string']});
  const bash={tool_name:'Bash',tool_input:{command:'private command'}};
  await observe('PermissionRequest',bash);
  await observe('PermissionRequest',bash);
  assert.notEqual(activity.list()[0].id,activity.list()[1].id);
  assert.equal(current(activity.list(),alert),false);
  await observe('PermissionRequest',{tool_name:'mcp__private__synthetic',tool_input:{token:'private token'}});
  assert.equal(activity.list()[0].native.tool,'External');
  await observe('PermissionRequest',{...bash,agent_id:'subagent'});
  await observe('PermissionRequest',{...bash,prompt_id:'old'});
  assert.equal(activity.unread(),4);
  assert.doesNotMatch(JSON.stringify([...ctx.storage.entries()]),/private|other_secret|token/);
  const restored=createActivity(ctx);
  assert.deepEqual(restored.list(),activity.list());
  assert.throws(()=>restored.list()[1].native.fields.push('injected'));
  activity.closePane('pane');
  const expired=await emit('PermissionRequest',bash);
  assert.equal(expired.code,1);assert.equal(expired.stdout,'');
  assert.doesNotMatch(expired.stderr,/private/);
});
test('observed subagents, member attention, task IDs and idle reports never collapse distinct launches',async t=>{
  const {ctx,activity,observe}=await setup(t,true);
  const agent={agent_id:'sub-1',agent_type:'Explore'};
  const task={...agent,task_id:'42',teammate_name:'reviewer',team_name:'group-1'};
  await observe('UserPromptSubmit');
  await observe('SubagentStart',agent);
  await observe('TaskCreated',task);
  await observe('PermissionRequest',{...agent,tool_name:'Read',tool_input:{file_path:'private path'}});
  const request=activity.list()[0];
  await observe('Notification',{agent_id:'sub-2',notification_type:'elicitation_dialog'});
  assert.equal(current(activity.list(),request),true);
  await observe('TaskCompleted',task);
  assert.equal(current(activity.list(),request),false);
  await observe('TeammateIdle',task);
  await observe('SubagentStop',agent);
  const rows=group(activity.list(),p.id);
  assert.equal(rows.length,1);
  assert.equal(rows[0].members.size,2);
  const reviewer=rows[0].members.get('id:sub-1');
  assert.match(reviewer.name,/reviewer/);
  assert.equal(reviewer.tasks.get('42'),'taskCompleted');
  assert.equal(reviewer.attention,undefined);
  assert.equal(reviewer.latest.native.kind,'memberStop');
  assert.equal(rows[0].members.get('id:sub-2').attention.native.kind,'memberQuestion');
  const entries=activity.list();
  assert.equal(group([...entries,{...request,paneId:'other'}],p.id).length,2);
  assert.equal(group([...entries,{...request,sessionId:'other'}],p.id).length,2);
  assert.deepEqual(group(entries,'other'),[]);
  assert.doesNotMatch(JSON.stringify([...ctx.storage.entries()]),/private/);
});
function editor(){
  const ctx=context(),ui={terminals:[]};
  const state={shown:[],active:p,sessions:new Map(),terminals:new Map(),ui};
  const projects={onChange(fn){state.change=fn;return {dispose(){}};}};
  const activity=createActivity(ctx);
  const terminal={};ui.terminals.push(terminal);
  state.terminals.set(base.paneId,terminal);
  state.sessions.set(base.paneId,{id:base.paneId,owned:true,projectId:p.id});
  ui.showInformationMessage=async(title,opts,...buttons)=>{
    assert.equal(opts.modal,true);
    state.detail=opts.detail;state.buttons=buttons;
    await state.during?.();
    return buttons[0];
  };
  ui.showQuickPick=async rows=>rows[0];
  const panel={webview:{onDidReceiveMessage(fn){state.message=fn;}},onDidDispose(fn){state.closed=fn;},
    onDidChangeViewState(){},dispose(){state.closed();}};
  ui.createWebviewPanel=()=>panel;
  const vscode={window:ui,workspace:{isTrusted:true},ViewColumn:{Beside:2}};
  const commands=createNativeWork(ctx,{...state,activity,project:()=>state.active,projects,vscode,
    showSession:async id=>{state.shown.push(id);ui.activeTerminal=state.terminals.get(id);await state.after?.();}});
  return Object.assign(state,{commands,activity,panel});
}
test('review has a single native focus action and acknowledges only the original event',async()=>{
  const s=editor();
  await s.activity.record(base);
  await s.commands.review();
  assert.deepEqual(s.buttons,['Show original terminal']);
  assert.deepEqual(s.shown,['pane']);
  assert.match(s.detail,/Argument names · command/);
  assert.match(s.detail,/Account · check in the native terminal/);
  assert.match(s.detail,/Task · Unknown/);
  assert.equal(s.activity.unread(),0);
});
test('newer requests, changed projects and replaced terminals invalidate approval before focus',async()=>{
  for(const mutation of [
    s=>s.activity.record({...base,id:'new'}),
    s=>s.activity.record({...base,id:'later',state:'running',turnId:'new',native:undefined}),
    s=>s.activity.record({...base,id:'later',state:'ended',native:undefined}),
    s=>{s.active={...p,id:'other'};},
    s=>{const replacement={};s.terminals.set('pane',replacement);s.ui.terminals.push(replacement);}
  ]){
    const s=editor();
    await s.activity.record(base);
    s.during=()=>mutation(s);
    await assert.rejects(s.commands.review('event'),/changed|original trusted/);
    assert.deepEqual(s.shown,[]);
    assert.ok(s.activity.list().find(e=>e.id==='event').unread);
  }
});
test('expired and closing panes retain history without acknowledging an unanswered prompt',async()=>{
  const s=editor();
  await s.activity.record(base);
  s.after=()=>s.activity.record({...base,id:'next',turnId:'other'});
  await assert.rejects(s.commands.review('event'),/remains unread/);
  assert.equal(s.activity.unread(),2);
  await s.commands.review('event');
  assert.deepEqual(s.buttons,[]);
  assert.match(s.detail,/Historical/);
  s.terminals.clear();
  await s.commands.review('next');
  assert.deepEqual(s.buttons,[]);
  assert.equal(s.shown.length,1);
  await assert.rejects(s.commands.review('expired'),/expired/);
});
test('native panel escapes labels, reports only observed state and clears its content on project change',async()=>{
  const s=editor();
  await s.activity.record({...base,sessionId:'session<unsafe>',native:{kind:'permission',tool:'Bash',agentId:'id-1',member:'reviewer'}});
  s.commands.team();
  const html=s.panel.webview.html;
  assert.match(html,/session&lt;unsafe&gt;/);
  assert.doesNotMatch(html,/<unsafe>/);
  assert.match(html,/reviewer/);
  assert.match(html,/Review request/);
  assert.match(html,/default-src 'none'/);
  s.active={...p,id:'other'};s.change();
  assert.doesNotMatch(s.panel.webview.html,/reviewer/);
});
test('request picker freezes the terminal handle and related reports never assert an assignment',async()=>{
  const s=editor();
  const agentId='agent';
  await s.activity.record({...base,id:'task',state:'log',native:{agentId,kind:'taskCreated',taskId:'42'}});
  await s.activity.record({...base,native:{...base.native,agentId}});
  s.ui.showQuickPick=async rows=>{
    const other={};s.terminals.set('pane',other);s.ui.terminals.push(other);
    return rows[0];
  };
  await s.commands.review();
  assert.deepEqual(s.buttons,[]);
  assert.match(s.detail,/Task · Unknown/);
  assert.match(s.detail,/Other task reports for this member · 42/);
  assert.equal(s.activity.unread(),1);
  assert.equal(s.shown.length,0);
});

test('team mode records only acknowledged task owners, matching exact members in the same session',async t=>{
  const {owners}=require('../extension/workAssignments');
  const {activity,ctx,observe,hooks}=await setup(t,true);
  assert.match(hooks.PostToolUse[0].matcher,/TaskUpdate/);
  const ack={success:true,taskId:'17',updatedFields:['owner']};
  const change=(owner,extra={})=>observe('PostToolUse',{tool_name:'TaskUpdate',tool_input:{owner,taskId:'17'},
    tool_response:ack,...extra});
  await observe('UserPromptSubmit');
  await observe('SubagentStart',{agent_id:'member-one',agent_type:'qa',teammate_name:'reviewer'});
  const reports=()=>activity.taskOwners('p');
  function owner(){
    const rows=activity.list(),session=group(rows,'p')[0];
    return owners(session,reports(),rows)[0]?.member?.name;
  }
  await change('member-one',{tool_response:{...ack,success:false}});
  await change('member-one',{tool_response:{...ack,taskId:'11'}});
  await change('member-one',{tool_response:{...ack,updatedFields:['status']}});
  await change('member-one',{prompt_id:'old'});
  await change('member-one',{session_id:'other'});
  assert.equal(reports().length,0);
  await change('reviewer');
  assert(owner().includes('member-one'));
  await observe('SubagentStart',{agent_id:'member-two',agent_type:'qa',teammate_name:'reviewer'});
  assert.equal(owner(),undefined);
  await change('member-two');
  assert(owner().includes('member-two'));
  await change('qa');
  assert.equal(owner(),undefined);
  await change('unknown-actor');
  assert.equal(owner(),undefined);
  assert.equal(reports().length,1);
  assert.equal(activity.taskOwners('other').length,0);
  assert(!JSON.stringify([reports(),[...ctx.storage.entries()]]).includes('unknown-actor'));
  assert.equal(createActivity(ctx).taskOwners('p').length,0);
  await change('member-one');
  await observe('Stop');
  await change('member-two');
  assert(owner().includes('member-one'));
});

test('ordinary Claude activity excludes TaskUpdate owners even when the helper receives an extra event',async t=>{
  const {activity,observe,hooks}=await setup(t,false);
  assert(!hooks.PostToolUse[0].matcher.includes('TaskUpdate'));
  await observe('UserPromptSubmit');
  await observe('PostToolUse',{tool_name:'TaskUpdate',tool_input:{owner:'private',taskId:'3'},
    tool_response:{taskId:'3',success:true,updatedFields:['owner']}});
  assert.deepEqual(activity.taskOwners('p'),[]);
});
