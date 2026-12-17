'use strict';
// Standalone Windows acceptance. An installed, explicitly selected client
// talks to a disposable Messages responder. Never use a stored profile.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createActivity}=require('../../ide/extension/activity');
const loop='127.0.0.1';
async function test(team,driver){
  assert.equal(process.platform,'win32');
  const exe=path.resolve(driver?.exe||process.argv[2]);
  assert(path.isAbsolute(exe)&&path.basename(exe).toLowerCase()==='claude.exe');
  assert((await fs.stat(exe)).isFile());
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'ucli-hooks-'));
  const cwd=path.join(home,'work'),config=path.join(home,'profile');
  for(const folder of [cwd,config])await fs.mkdir(folder);
  const system=process.env.SystemRoot;
  const git=path.join(process.env.ProgramFiles,'Git','bin');
  const search=[path.dirname(exe),path.join(system,'System32'),git].join(';');
  if(!driver)process.env.PATH=path.dirname(process.execPath)+';'+search;
  const projectId=driver?.projectId||'test',paneId='client-'+require('node:crypto').randomUUID();
  const store=new Map();
  const activity=driver?.activity||createActivity({subscriptions:[],workspaceState:{get:(k,d)=>store.get(k)??d,update:async(k,v)=>store.set(k,v)}});
  const prompt='Local UCLI hook acceptance only',answer='Response from local test service.';
  const key='synthetic-ucli-local-fixture';
  let requests=0,unexpected=0;
  const server=http.createServer((req,res)=>{
    req.on('error',()=>{});
    if(req.socket.remoteAddress!==loop||req.headers.host!==loop+':'+server.address().port||
       req.method!=='POST'||req.url.split('?')[0]!=='/v1/messages'||req.headers['x-api-key']!==key){
      unexpected++;
      res.writeHead(403);return res.end();
    }
    let data='';
    req.on('data',c=>{if(data.length>2000000)req.destroy();else data+=c;});
    req.on('end',()=>{
      let body;
      try{body=JSON.parse(data);}catch{res.writeHead(400);return res.end();}
      if(!JSON.stringify(body.messages).includes(prompt)||++requests>7){res.writeHead(403);return res.end();}
      const message={id:'msg_test_'+requests,type:'message',role:'assistant',model:body.model,
        content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:1}};
      const sub=team&&!body.tools.some(x=>x.name==='Agent');
      const task=sub&&body.messages.length===2;
      const assign=sub&&body.messages.length===4;
      const ask=sub&&body.messages.length===6;
      const write=requests===1||task||ask||assign;
      const events=activity.list().filter(e=>e.paneId===paneId);
      const taskId=events.find(e=>e.native?.kind==='taskCreated')?.native.taskId;
      const owner=events.find(e=>e.native?.kind==='memberStart')?.native.agentId;
      const tool=assign?{name:'TaskUpdate',input:{taskId,owner,status:'in_progress'}}:task?{name:'TaskCreate',input:{subject:'Test job',description:'Only a local test'}}:team&&!ask?{name:'Agent',input:{description:'Local fixture',subagent_type:'qa',prompt,run_in_background:false}}:
        {name:'Write',input:{file_path:path.join(cwd,'new-test.txt'),content:'Dummy fixture data'}};
      const part=write?{type:'tool_use',id:'toolu_local_check'+requests,...tool}:{type:'text',text:answer};
      const stop_reason=write?'tool_use':'end_turn';
      if(!body.stream){
        res.writeHead(200,{'Content-Type':'application/json'});
        return res.end(JSON.stringify({...message,content:[part],stop_reason}));
      }
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      const send=(type,extra)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...extra})+'\n\n');
      send('message_start',{message});
      send('content_block_start',{index:0,content_block:write?{...part,input:{}}:{type:'text',text:''}});
      send('content_block_delta',{index:0,delta:write?{type:'input_json_delta',partial_json:JSON.stringify(part.input)}:{type:'text_delta',text:answer}});
      send('content_block_stop',{index:0});
      send('message_delta',{delta:{stop_reason,stop_sequence:null},usage:{output_tokens:7}});
      send('message_stop',{});res.end();
    });
  });
  try{
    server.listen(0,loop);await once(server,'listening');
    const url='http://'+loop+':'+server.address().port;
    const launch=await activity.prepareClaude({cwd,nativeTeam:team,paneId,projectId});
    assert.equal(launch.shellPath.toLowerCase(),exe.toLowerCase());
    const env={SystemRoot:system,WINDIR:system,COMSPEC:path.join(system,'System32','cmd.exe'),PATH:search,
      HOME:home,USERPROFILE:home,TEMP:home,TMP:home,APPDATA:home,LOCALAPPDATA:home,CLAUDE_CONFIG_DIR:config,
      ANTHROPIC_BASE_URL:url,ANTHROPIC_API_KEY:key,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
      DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',CLAUDE_CODE_SKIP_PROMPT_HISTORY:'1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY:'1',
      CLAUDE_CODE_GIT_BASH_PATH:path.join(git,'bash.exe'),NO_PROXY:loop,HTTPS_PROXY:url,HTTP_PROXY:url,ALL_PROXY:url};
    const args=[...launch.shellArgs,'--setting-sources','user','--strict-mcp-config','--no-session-persistence',
      '--tools',team?'Agent,TaskCreate,TaskUpdate,Write':'Write',
      ...(team?['--agents',JSON.stringify({qa:{description:'Local reply only',prompt:'Return a short reply.',tools:['TaskCreate','TaskUpdate','Write']}})]:[]),
      '--output-format','json','-p',prompt];
    const child=spawn(exe,args,{cwd,env,shell:false,windowsHide:true,timeout:35000,stdio:['ignore','pipe','pipe']});
    let out='';
    child.stdout.on('data',s=>out+=s);
    child.stderr.resume();
    const [exit]=await once(child,'close');
    const rows=activity.list().filter(e=>e.paneId===paneId);
    assert.equal(exit,0);
    assert.equal(unexpected,0);
    assert(JSON.parse(out).result===answer);
    const running=rows.find(e=>e.state==='running');
    assert(running?.turnId&&running.sessionId);
    assert(rows.every(e=>e.projectId===projectId&&e.source==='Claude Code'&&
      Number.isFinite(Date.parse(e.at))&&e.sessionId===running.sessionId&&e.turnId));
    const turn=rows.filter(e=>e.turnId===running.turnId);
    assert(turn.some(e=>e.state==='ended'));
    for(const secret of [prompt,answer,key,'Dummy fixture data','new-test.txt',home])
      assert(!JSON.stringify(rows).includes(secret));
    if(team){
      assert(requests>=5);
      const started=rows.find(e=>e.native?.kind==='memberStart');
      const stopped=rows.find(e=>e.native?.kind==='memberStop');
      assert(started?.native.agentId&&started.native.agentType==='qa');
      assert.equal(stopped?.native.agentId,started.native.agentId);
      const groups=require('../../ide/extension/workNative').group(rows,projectId);
      assert.equal(groups.length,1);
      const member=groups[0].members.get('id:'+started.native.agentId);
      const task=rows.find(e=>e.native?.kind==='taskCreated');
      const question=rows.find(e=>e.native?.kind==='permission');
      assert(task?.native.taskId&&member.tasks.has(task.native.taskId));
      assert.equal(task.native.agentId,started.native.agentId);
      assert.equal(question?.native.agentId,started.native.agentId);
      assert.equal(question.native.tool,'Write');
      assert.equal(member.latest.native.kind,'memberStop');
      assert(!member.attention);
      const reports=activity.taskOwners(projectId).filter(r=>r.paneId===paneId);
      const owners=require('../../ide/extension/workAssignments').owners(groups[0],reports,rows);
      assert.equal(owners.length,1);
      assert.equal(owners[0].taskId,task.native.taskId);
      assert.equal(owners[0].member,member);
      await assert.rejects(fs.stat(path.join(cwd,'new-test.txt')),{code:'ENOENT'});
      console.log('PASS native member start, task creation, confirmed owner, restricted permission and stop share one member');
      return {member:started.native.agentId,task:task.native.taskId};
    }else{
      assert.equal(requests,2);
      assert.deepEqual(turn.map(e=>e.state),['ended','waiting','running']);
      const request=turn[1];
      assert.equal(request.native.kind,'permission');
      assert.equal(request.native.tool,'Write');
      assert(request.native.fields.includes('file_path')&&request.native.fields.includes('content'));
      assert(!require('../../ide/extension/workNative').current(rows,request));
      await assert.rejects(fs.stat(path.join(cwd,'new-test.txt')),{code:'ENOENT'});
      console.log('PASS native prompt, permission and turn end share a session and turn. No file written or decision returned.');
    }
  }finally{
    activity.closePane(paneId);server.closeAllConnections();server.close();
    assert.equal(path.dirname(home),os.tmpdir());
    assert.match(path.basename(home),/^ucli-hooks-[a-zA-Z0-9]+$/);
    await fs.rm(home,{recursive:true,force:true,maxRetries:3});
  }
}
module.exports={test};
if(require.main===module)test(false).then(()=>test(true)).catch(e=>{console.error(e.code||e.name,'Local native check failed',String(e.stack).split('\n').find(s=>s.includes('check_claude.js'))?.match(/:\d+:\d+/)?.[0]);process.exitCode=1;});
