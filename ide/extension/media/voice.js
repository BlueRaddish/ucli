'use strict';
const api=acquireVsCodeApi(),q=s=>document.querySelector(s);
const editor=q('#voice .editor textarea'),status=q('[role=status]'),proposal=q('#proposal');
let state={},previous,started,clock,space=false,until=0;
const send=(type,extra={})=>{
  if(!sessionOpen())api.postMessage({type,...extra});
};
const options={review:['Save take','keep'],draft:['Append to Agent','draft'],assistant:['Review command…','assistant'],
  editor:['Review insertion…','editor'],question:['Review reply…','question'],conversation:['Review turn…','conversation']};

// A paid turn is separate from every local gesture and transcript action.
// Wait for the host snapshot before offering another consequential action.
let pendingRt='';
const sessionOpen=()=>!!pendingRt||!!state.realtime&&state.realtime.stage!=='closed';
const canConnect=()=>state.paidAllowed===true&&state.destination==='conversation'&&!state.busy&&!state.hotkeys&&!state.enabling&&state.stage!=='pending';
// Keep unchanged live regions quiet while answer deltas arrive.
function label(node,text){
  if(node.textContent!==text)node.textContent=text;
}
function updateReply(text){
  const answer=q('#rtAnswer');
  q('#rtResponse').hidden=!text;
  if(answer.textContent===text)return;
  const selection=window.getSelection?.();
  const reading=answer===document.activeElement||selection&&!selection.isCollapsed&&answer.contains(selection.anchorNode);
  const follow=!reading&&answer.scrollHeight-answer.clientHeight-answer.scrollTop<3;
  const same=answer.firstChild&&text.startsWith(answer.textContent);
  if(same)answer.firstChild.appendData(text.slice(answer.textContent.length));
  else answer.textContent=text;
  if(same&&follow)answer.scrollTop=answer.scrollHeight;
  else if(!same)answer.scrollTop=0;
}
function renderSession(){
  const rt=state.realtime;
  const active=sessionOpen(),stage=pendingRt==='rtConnect'?'review':rt?.stage;
  const turns=stage==='review'?0:rt?.turns||0,full=turns>=3;
  const microphone=stage==='recording'&&!rt.capped;
  const waiting=rt?.awaitingMic||pendingRt==='rtRecord';
  const section=q('#realtime');
  section.hidden=state.destination!=='conversation'&&!active;
  if(active){
    space=false;until=0;
    section.open=true;
  }
  document.body.dataset.rtActive=active?'yes':'no';
  q('#rtToggle').setAttribute('aria-disabled',String(active));
  q('#rtToggle').tabIndex=active?-1:0;
  q('#voiceMode').textContent=active?'OPENAI · PAID API':'WINDOWS · LOCAL SPEECH';
  q('#rtConnect').hidden=active;
  q('#rtConnect').disabled=active||!canConnect();
  q('#rtRecord').hidden=stage!=='ready'||full;
  q('#rtRecord').disabled=stage!=='ready'||full||!!waiting||!!pendingRt;
  q('#rtFinish').hidden=stage!=='recording';
  q('#rtFinish').disabled=stage!=='recording'||!!pendingRt;
  q('#rtDisconnect').hidden=!active;
  q('#rtDisconnect').disabled=!active||pendingRt==='rtDisconnect';
  q('#rtDevice').textContent='Selected input · '+state.input;
  label(q('#rtTurns'),turns+' / 3 turns');
  const labels={
    review:'Waiting for editor review…',connecting:'Connecting…',
    ready:waiting?'Microphone review and setup…':full?'Turn limit reached':'Ready for a turn',
    recording:rt?.capped?'Audio limit reached':'Streaming live audio',
    waiting:'Waiting for a reply…',replying:'Receiving text…',closed:'Session closed'
  };
  const heading=pendingRt==='rtDisconnect'?'Disconnecting…':pendingRt==='rtFinish'?'Finishing turn…':labels[stage];
  const detail=[];
  if(rt?.detail&&stage!=='review')detail.push(rt.detail);
  if(stage==='recording'&&rt.capped&&!rt.detail)detail.push('Microphone off. Finish this turn or disconnect.');
  if(stage==='ready'&&full)detail.push('Disconnect to return to local Voice.');
  if(!active){
    if(state.paidAllowed!==true)detail.push('Paid sessions unavailable. Review Permissions in Agent.');
    if(state.hotkeys||state.enabling)detail.push('Turn off Ctrl + Win before connecting.');
    else if(state.busy||state.stage==='pending')detail.push('Waiting for local Voice to become idle.');
  }else{
    const statusText=microphone?'Microphone live · Audio goes to OpenAI.':waiting?'Microphone review pending.':'Microphone off.';
    label(status,statusText+' Stop or Escape disconnects.');
  }
  label(q('#rtStage'),heading||'Session off');
  label(q('#rtDetail'),detail.join(' '));
  q('#rtResponseHeading').textContent=stage==='replying'?'Realtime reply · streaming':'Realtime reply';
  updateReply(stage==='review'?'':rt?.answer||'');
}
function paidAction(type){
  const rt=state.realtime;
  if(type==='rtDisconnect'){
    if(!sessionOpen()||pendingRt==='rtDisconnect')return;
  }else{
    if(pendingRt)return;
    if(type==='rtConnect'&&(!canConnect()||sessionOpen()))return;
    if(type==='rtRecord'&&(rt?.stage!=='ready'||rt.awaitingMic||rt.turns>=3))return;
    if(type==='rtFinish'&&rt?.stage!=='recording')return;
  }
  pendingRt=type;
  controls();
  q('#rtStage').focus({preventScroll:true});
  q('#rtStage').scrollIntoView({block:'nearest'});
  api.postMessage({type});
}
for(const id of ['rtConnect','rtRecord','rtFinish','rtDisconnect'])q('#'+id).onclick=()=>paidAction(id);
q('#rtToggle').onclick=event=>{if(sessionOpen())event.preventDefault();};

function controls(){
  const paid=sessionOpen(),has=!!editor.value.trim(),busy=!!state.busy||paid;
  const active=state.destination||'review';
  q('#use').textContent=options[active][0];
  q('#keep').hidden=active==='review';
  q('#live-mode').hidden=paid||active!=='conversation';
  q('#live').disabled=busy;
  q('#caption').hidden=!state.caption;
  q('#caption').textContent=state.caption||'';
  editor.readOnly=!!state.live;
  editor.disabled=q('#proposal textarea').disabled=paid;
  q('#mute').disabled=q('#discard').disabled=paid;
  q('#commands').hidden=active!=='assistant';
  q('#rebind').hidden=active!=='question';
  q('#rebind').disabled=busy||state.stage==='pending';
  q('#target').hidden=!state.targetLabel;
  q('#target').textContent=state.targetLabel||'';
  q('#exchange').hidden=!state.exchange;
  q('#answer').textContent=state.exchange||'';
  q('#context').textContent=state.hasNote?'Note selected…':'Add note…';
  q('#context').setAttribute('aria-pressed',String(!!state.hasNote));
  q('option[value="question"]').hidden=!state.canBindAlert;
  q('#count').textContent=editor.value.length.toLocaleString()+' characters';
  for(const id of ['use','keep','promptify','read'])q('#'+id).disabled=!has||busy;
  q('#read').disabled||=state.muted;
  q('#reply').disabled=busy||state.muted;
  q('#alert').hidden=!state.canReadAlerts;
  q('#alert').disabled=busy||state.muted;
  q('#stop').disabled=!busy&&state.stage!=='pending';
  q('#cancel').disabled=paid||q('#stop').disabled;
  for(const id of ['mic','input','import','destination','clear','vocabulary','accept','next','context'])q('#'+id).disabled=busy;
  q('#destination').disabled||=state.stage==='pending';
  q('#recent').disabled=busy||!state.history;
  q('#retry').disabled=busy||!state.hasAudio;
  q('#keys').disabled=paid||busy&&!state.hotkeys;
  renderSession();
}
function edit(){send('edit',{text:editor.value});controls();}
editor.addEventListener('input',edit);
for(const id of ['live','mic','stop','cancel','read','alert','reply','keep','recent','input','import','retry','vocabulary','keys','mute','clear','promptify','context','next'])
  q('#'+id).onclick=()=>id==='stop'&&sessionOpen()?paidAction('rtDisconnect'):send(id);
q('#use').onclick=()=>send(options[state.destination||'review'][1]);
q('#rebind').onclick=()=>send('destination',{destination:'question'});
q('#destination').onchange=event=>send('destination',{destination:event.target.value});

function clearProposal(){
  previous=undefined;proposal.hidden=true;q('#accept').textContent='Use rewrite';q('#proposal textarea').value='';
}
q('#discard').onclick=()=>{if(!sessionOpen()){clearProposal();editor.focus();}};
q('#accept').onclick=()=>{
  if(sessionOpen())return;
  if(previous===undefined){
    previous=editor.value;editor.value=q('#proposal textarea').value;
    q('#accept').textContent='Revert to original';
  }else{
    editor.value=previous;previous=undefined;q('#accept').textContent='Use rewrite';
  }
  edit();editor.focus();
};
function gesture(event){send('gesture',{event});}
window.addEventListener('keydown',e=>{
  if(sessionOpen()){
    if((e.code==='Escape'||e.key==='Escape')&&!e.repeat){e.preventDefault();paidAction('rtDisconnect');}
    return;
  }
  if(e.code==='Escape'){space=false;gesture('invalid');send('cancel');return;}
  if(e.code==='Space'&&space&&e.repeat){e.preventDefault();return;}
  if(e.code!=='Space'||e.shiftKey||e.altKey||e.ctrlKey||e.metaKey){
    if(space||Date.now()<until)gesture('invalid');
    space=false;until=0;return;
  }
  if(e.target!==document.body||e.repeat||space)return;
  e.preventDefault();space=true;gesture('down');
});
window.addEventListener('keyup',e=>{
  if(space&&e.code==='Space'){e.preventDefault();space=false;until=Date.now()+300;gesture('up');}
});
window.addEventListener('blur',()=>{space=false;gesture('invalid');});
function tick(){
  const elapsed=Math.floor((Date.now()-started)/1000);
  q('#timer').textContent=Math.floor(elapsed/60)+':'+String(elapsed%60).padStart(2,'0');
}
window.addEventListener('message',({data})=>{
  if(data.type==='voicePolicy'){
    state.paidAllowed=data.paidAllowed===true;
    renderSession();
    return;
  }
  const wasOpen=sessionOpen();
  const rt=data.realtime;
  const reviewing=pendingRt==='rtConnect'&&data.busy&&!rt;
  const disconnecting=pendingRt==='rtDisconnect'&&(rt?rt.stage!=='closed':data.busy);
  const finishing=pendingRt==='rtFinish'&&rt?.stage==='recording';
  if(!reviewing&&!disconnecting&&!finishing)pendingRt='';
  state=data;
  const paid=sessionOpen();
  const capturing=paid&&rt?.stage==='recording'&&!rt.capped;
  const counting=paid?capturing:data.stage==='listening';
  document.body.dataset.stage=paid?(capturing?'streaming':'realtime'):data.stage;
  if(counting&&!clock){started=Date.now();tick();clock=setInterval(tick,500);}
  if(!counting){clearInterval(clock);clock=undefined;}
  if(paid&&!capturing)q('#timer').textContent=rt?.capped?'0:15':'';
  else if(!paid&&(wasOpen||data.stage==='capture'||data.reset))q('#timer').textContent='0:00';
  q('#project').textContent=data.project;
  q('#input').textContent=data.input+'  ▾';
  q('#destination').value=data.destination;
  q('#keys').setAttribute('aria-pressed',String(data.hotkeys));
  q('#keys').textContent=data.enabling?'Enabling…':data.hotkeys?'Ctrl + Win on':'Ctrl + Win off';
  q('#mute').setAttribute('aria-pressed',String(data.muted));
  q('#mute').textContent=data.muted?'Unmute speech':'Mute speech';
  q('#recent').textContent=data.history?'Recent takes ('+data.history+')':'Recent takes';
  q('#vocabulary').textContent=data.wordsEnabled===false?'Vocabulary paused…':data.vocabulary?'Vocabulary ('+data.vocabulary+')…':'Vocabulary…';
  if(!paid)label(status,data.detail);
  if(data.proposal&&!paid){
    clearProposal();proposal.hidden=false;
    q('#proposal textarea').value=data.proposal;
    q('#warning').textContent=editor.value===data.original?
      'Compare with your transcript above before replacing it.':'Your transcript changed after the request. Compare before replacing.';
    proposal.scrollIntoView({block:'nearest'});
  }
  if(!paid&&typeof data.value==='string'&&editor.value!==data.value){
    editor.value=data.value;editor.scrollTop=editor.scrollHeight;
  }
  if(!paid&&data.reset)clearProposal();
  controls();
  if(!paid&&(data.focus||data.reset))editor.focus();
  else if(wasOpen&&!paid)q('#rtToggle').focus({preventScroll:true});
});
send('ready');
