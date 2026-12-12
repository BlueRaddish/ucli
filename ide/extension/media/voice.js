'use strict';
const api=acquireVsCodeApi(),q=s=>document.querySelector(s);
const editor=q('#voice .editor textarea'),status=q('[role=status]'),proposal=q('#proposal');
let state={},previous,started,clock,space=false,until=0;
const send=(type,extra={})=>api.postMessage({type,...extra});
const options={review:['Save take','keep'],draft:['Append to Agent','draft'],assistant:['Review command…','assistant'],
  editor:['Review insertion…','editor'],question:['Review reply…','question'],conversation:['Review turn…','conversation']};

function controls(){
  const has=!!editor.value.trim(),busy=!!state.busy;
  const active=state.destination||'review';
  q('#use').textContent=options[active][0];
  q('#keep').hidden=active==='review';
  q('#live-mode').hidden=active!=='conversation';
  q('#live').disabled=busy;
  q('#caption').hidden=!state.caption;
  q('#caption').textContent=state.caption||'';
  editor.readOnly=!!state.live;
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
  q('#stop').disabled=q('#cancel').disabled=!busy&&state.stage!=='pending';
  for(const id of ['mic','input','import','destination','clear','vocabulary','accept','next','context'])q('#'+id).disabled=busy;
  q('#destination').disabled||=state.stage==='pending';
  q('#recent').disabled=busy||!state.history;
  q('#retry').disabled=busy||!state.hasAudio;
  q('#keys').disabled=busy&&!state.hotkeys;
}
function edit(){send('edit',{text:editor.value});controls();}
editor.addEventListener('input',edit);
for(const id of ['live','mic','stop','cancel','read','alert','reply','keep','recent','input','import','retry','vocabulary','keys','mute','clear','promptify','context','next'])
  q('#'+id).onclick=()=>send(id);
q('#use').onclick=()=>send(options[state.destination||'review'][1]);
q('#rebind').onclick=()=>send('destination',{destination:'question'});
q('#destination').onchange=event=>send('destination',{destination:event.target.value});

function clearProposal(){
  previous=undefined;proposal.hidden=true;q('#accept').textContent='Use rewrite';q('#proposal textarea').value='';
}
q('#discard').onclick=()=>{clearProposal();editor.focus();};
q('#accept').onclick=()=>{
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
  state=data;document.body.dataset.stage=data.stage;
  if(data.stage==='listening'&&!clock){started=Date.now();tick();clock=setInterval(tick,500);}
  if(data.stage!=='listening'){clearInterval(clock);clock=undefined;}
  if(data.stage==='capture'||data.reset)q('#timer').textContent='0:00';
  q('#project').textContent=data.project;
  q('#input').textContent=data.input+'  ▾';
  q('#destination').value=data.destination;
  q('#keys').setAttribute('aria-pressed',String(data.hotkeys));
  q('#keys').textContent=data.enabling?'Enabling…':data.hotkeys?'Ctrl + Win on':'Ctrl + Win off';
  q('#mute').setAttribute('aria-pressed',String(data.muted));
  q('#mute').textContent=data.muted?'Unmute speech':'Mute speech';
  q('#recent').textContent=data.history?'Recent takes ('+data.history+')':'Recent takes';
  q('#vocabulary').textContent=data.wordsEnabled===false?'Vocabulary paused…':data.vocabulary?'Vocabulary ('+data.vocabulary+')…':'Vocabulary…';
  status.textContent=data.detail;
  if(data.proposal){
    clearProposal();proposal.hidden=false;
    q('#proposal textarea').value=data.proposal;
    q('#warning').textContent=editor.value===data.original?
      'Compare with your transcript above before replacing it.':'Your transcript changed after the request. Compare before replacing.';
    proposal.scrollIntoView({block:'nearest'});
  }
  if(typeof data.value==='string'){
    editor.value=data.value;editor.scrollTop=editor.scrollHeight;
  }
  if(data.reset)clearProposal();
  if(data.focus||data.reset)editor.focus();
  controls();
});
send('ready');
