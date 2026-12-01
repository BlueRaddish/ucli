'use strict';
const api=acquireVsCodeApi(),q=s=>document.querySelector(s),text=q('textarea'),status=q('[role=status]');
let busy=false,held=false,holdTimer,tapTimer,taps=0,down=false;
const send=type=>api.postMessage({type,text:text.value});
function reset(){
  clearTimeout(holdTimer);clearTimeout(tapTimer);taps=0;down=held=false;
}
for(const id of ['mic','stop','draft','read','promptify','keep','recent'])q('#'+id).onclick=()=>{reset();send(id);};
let previous;
q('#accept').onclick=()=>{
  if(previous===undefined){
    previous=text.value;text.value=q('#proposal textarea').value;q('#accept').textContent='Revert to original';
  }else{
    text.value=previous;previous=undefined;q('#accept').textContent='Use rewrite';
  }
};
q('#discard').onclick=()=>{q('#proposal').hidden=true;previous=undefined;q('#accept').textContent='Use rewrite';};
q('#clear').onclick=()=>{text.value='';text.focus();};
window.addEventListener('keydown',e=>{
  if(e.code==='Escape'){reset();send('cancel');return;}
  if(e.code!=='Space'||e.shiftKey||e.altKey||e.ctrlKey||e.metaKey){
    if(down||taps){if(held)send('cancel');reset();}
    return;
  }
  if(e.target!==document.body||e.repeat||down)return;
  e.preventDefault();down=true;clearTimeout(tapTimer);
  holdTimer=setTimeout(()=>{
    if(!down||busy)return;
    held=true;taps=0;send('mic');
  },300);
});
window.addEventListener('keyup',e=>{
  if(!down||e.code!=='Space')return;
  e.preventDefault();down=false;clearTimeout(holdTimer);
  if(held){reset();send('stop');return;}
  taps++;
  if(taps===3){reset();if(!busy)send('recent');return;}
  tapTimer=setTimeout(()=>{if(taps===2)send(busy?'stop':'mic');reset();},300);
});
window.addEventListener('blur',()=>{if(held)send('cancel');reset();});
window.addEventListener('message',({data})=>{
  busy=data.busy;
  document.body.classList.toggle('listening',!!data.listening);
  status.textContent=data.detail;
  for(const id of ['mic','read','promptify','keep','recent','clear','draft'])q('#'+id).disabled=busy;
  q('#stop').disabled=!busy;
  if(data.proposal){
    previous=undefined;q('#proposal').hidden=false;
    q('#proposal textarea').value=data.proposal;
    q('#accept').textContent='Use rewrite';q('#proposal').scrollIntoView({block:'nearest'});
  }
  if(data.chunk){
    const next=[text.value.trimEnd(),data.chunk].filter(Boolean).join(' ');
    text.value=next.slice(0,text.maxLength);
    if(next.length>text.maxLength){send('stop');status.textContent='Transcript limit reached. Review the final phrase.';}
    text.scrollTop=text.scrollHeight;
  }
});
