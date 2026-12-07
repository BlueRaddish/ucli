'use strict';
const vscode=acquireVsCodeApi();
const app=document.getElementById('app');
const inspector=document.body.dataset.view==='inspector';
let state,rendered='',taskKey='',saving=false,draftRevision=0,pendingDraft;
function storeDraft(text){
  const revision=++draftRevision;
  pendingDraft={revision,key:taskKey};
  document.getElementById('status').textContent='Saving draft…';
  post({type:'draft',text,revision});
}
function draftResult(message){
  if(message.revision!==pendingDraft?.revision||pendingDraft?.key!==taskKey)return;
  pendingDraft=undefined;
  document.getElementById('status').textContent=message.saved?'Saved locally':'Draft not saved';
}
function post(message){vscode.postMessage({...message,projectId:state?.projectId});}
function el(tag,className,text){const n=document.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;}
function action(label,type,className='quiet'){const b=el('button',className,label);b.type='button';b.addEventListener('click',()=>post({type}));return b;}
function prose(text){
  const container=el('div','prose');
  const chunks=(text||'').split(/```([^\n]*)\n([\s\S]*?)```/g);
  for(let i=0;i<chunks.length;i++){
    if(i%3===1){const block=el('div','codeblock'),head=el('div','codehead',chunks[i]||'Code');block.append(head,el('pre','',chunks[++i]));container.append(block);}
    else if(chunks[i])container.append(el('div','paragraph',chunks[i]));
  }
  return container;
}
function send(){if(!state||saving)return;const input=document.getElementById('prompt').value;if(input.trim()){saving=true;document.getElementById('send').disabled=true;post({type:'send',input});}}
function buildChat(){
  const header=el('header');const title=el('div','heading');title.append(el('span','wordmark','UCLI'),el('span','workspace',''));
  const tools=el('nav');tools.setAttribute('aria-label','Conversation actions');tools.append(action('New chat','new'),action('Agent work','inspect'),action('Tools','tools'));
  header.append(title,tools);
  const thread=el('section','thread');thread.id='thread';thread.setAttribute('aria-label','Conversation');
  const footer=el('footer');const notice=el('div','notice');notice.id='notice';notice.setAttribute('role','status');
  const composer=el('div','composer');const textarea=el('textarea');textarea.id='prompt';textarea.rows=4;textarea.placeholder='Ask about your project, plan a change, or review agent work…';textarea.setAttribute('aria-label','Message UCLI');
  textarea.addEventListener('input',()=>storeDraft(textarea.value));
  textarea.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send();}});
  const choices=el('div','choices'),model=action('Choose model…','model','model-choice');
  model.id='model';choices.append(model,action('Plan','planModel'),action('Attempts','attempts'));
  const request=el('button','primary','Review & send…');request.id='request';request.disabled=true;
  request.addEventListener('click',()=>{
    if(!state?.model?.enabled||!textarea.value.trim())return;
    post({type:'modelSend',input:textarea.value,conversationId:state.conversation?.id||''});
  });
  const stop=action('Stop','stopModel','stop');stop.id='stop-model';stop.hidden=true;
  const buttons=el('div','send-tools'),sendButton=el('button','save-prompt','Save prompt');sendButton.id='send';sendButton.addEventListener('click',send);
  buttons.append(action('Add selection','context'),sendButton,request,stop);
  const bar=el('div','composer-bar');bar.append(choices,buttons);composer.append(textarea,bar);
  const bottom=el('div','bottomline');const status=el('span');status.id='status';status.setAttribute('aria-live','polite');
  bottom.append(status,action('Workspace','workspace'),action('Agent terminal','agent'),action('Voice','voice'),action('Checklist','roadmap'));
  textarea.title='Enter saves locally · Shift+Enter inserts a new line';
  const context=el('div','context-note','No model connected · Enter saves locally.');context.id='route-info';
  footer.append(notice,composer,bottom,context);app.append(header,thread,footer);
}
function render(next){
  state=next;document.querySelector('.workspace').textContent=next.workspace;
  saving=false;document.getElementById('send').disabled=false;
  const prompt=document.getElementById('prompt'),newKey=next.projectId+' / '+(next.conversation?.id||'new');
  if(taskKey!==newKey)pendingDraft=undefined;
  if(!pendingDraft&&prompt.value!==next.draft)prompt.value=next.draft;
  taskKey=newKey;
  if(!pendingDraft)document.getElementById('status').textContent=next.status;
  document.getElementById('notice').textContent=next.notice||'';
  const route=next.model||{};
  const model=document.getElementById('model'),request=document.getElementById('request');
  model.textContent=route.label||'Choose model…';model.title=route.detail||'';
  model.disabled=!!route.busy;
  request.hidden=!!route.busy||!route.enabled;request.disabled=!route.enabled;
  document.getElementById('stop-model').hidden=!route.busy;
  document.getElementById('route-info').textContent=(route.enabled||route.busy?route.detail:'No model connected')+' · Enter saves locally · Shift+Enter for a new line';
  const signature=JSON.stringify([newKey,next.messages,next.attempts]);if(signature===rendered)return;rendered=signature;
  const thread=document.getElementById('thread'),atBottom=thread.scrollTop+thread.clientHeight>=thread.scrollHeight-90,previous=thread.scrollTop;
  const expanded=new Set([...thread.querySelectorAll('details[open]')].map(n=>n.dataset.id));
  const focused=document.activeElement?.closest('details')?.dataset.id;
  thread.replaceChildren();
  if(!next.messages.length&&!next.attempts?.length){
    const empty=el('div','empty');empty.append(el('div','eyebrow','UCLI AGENT'),el('h1','','What are we building?'),el('p','','Start a draft or add code from your editor. Choose a model when you’re ready to send.'));
    const hints=el('div','hints');for(const text of ['Explain the selected code','Plan a focused change','Review an agent result']){const b=el('button','suggestion',text);b.addEventListener('click',()=>{prompt.value=text;prompt.focus();storeDraft(text);});hints.append(b);}empty.append(hints);thread.append(empty);
  }
  for(const message of next.messages){
    const user=el('article','message user'),meta=el('div','reply-meta');meta.append(el('span','role','You'),el('span','state','Saved prompt'));
    user.append(meta,prose(message.text));thread.append(user);
  }
  for(const run of next.attempts||[]){
    const block=el('article','message model-reply'),request=el('details','model-request');
    request.dataset.id=run.id;request.open=expanded.has(run.id);
    request.append(el('summary','','Request · '+run.prompt.slice(0,72)),prose(run.prompt));
    const meta=el('div','reply-meta');
    meta.append(el('span','role',run.model),el('span','state',run.state),eventAction('Review','attempt',run.id));
    block.append(request,meta);
    if(run.answer)block.append(prose(run.answer));
    thread.append(block);
    if(focused===run.id)request.querySelector('summary').focus({preventScroll:true});
  }
  thread.scrollTop=atBottom?thread.scrollHeight:previous;
}
function eventAction(label,type,id){
  const b=el('button','quiet',label);
  b.dataset.key=type+'-'+id;
  b.addEventListener('click',()=>post({type,id}));return b;
}
function renderInspector(data){
  const previous=app.querySelector('.inspect');
  const same=state?.projectId===data.projectId;
  const jump=!same||state?.selectedEvent!==data.selectedEvent;
  const scroll=same?previous?.scrollTop||0:0, focus=document.activeElement?.dataset.key;
  const anchor=same&&scroll>0?[...app.querySelectorAll('[data-event]')].find(e=>e.getBoundingClientRect().bottom>0):null;
  const y=anchor?.getBoundingClientRect().top;
  state=data;
  const body=el('section','inspect');
  body.append(el('div','eyebrow','PROJECT WORKSPACE'),el('h1','','Agent work'),el('p','project-path',data.workspace));
  body.querySelector('.project-path').title=data.workspace;
  const tools=el('div','hints');
  tools.append(action('Open agent terminal','agent','primary'),action('Track command','track'),action('Source changes','changes'),action('Open output or log','artifact'));
  for(const b of tools.children)b.dataset.key=b.textContent;
  body.append(tools);
  const notice=el('p','notice',data.notice);notice.setAttribute('role','status');body.append(notice);
  body.append(el('h2','section-title','Activity'));
  if(!data.events.length)body.append(el('p','empty-note','Choose Claude Code with activity when opening a terminal, or track a shell command. Ordinary terminals report only whether they are open.'));
  let selected;
  const streams=new Set();
  for(const event of data.events){
    const row=el('article','timeline '+event.state+(event.unread?' unread':''));
    row.dataset.event=event.id;
    if(data.selectedEvent===event.id){row.classList.add('selected');selected=row;}
    const head=el('div','event-heading');
    const when=el('time','',new Date(event.at).toLocaleString());
    head.append(el('span','event-state',event.unread?'Unread · '+event.state:event.state),when);
    row.append(head,el('h3','',event.title));
    const agent=data.agents.find(a=>a.id===event.paneId);
    const live=agent?.status==='Terminal open';
    const meta=[event.source,agent?.name,live?'':'Terminal closed'].filter(Boolean);
    row.append(el('div','event-meta',meta.join(' · ')));
    if(event.detail&&event.detail!==event.file)row.append(el('p','event-detail',event.detail));
    const stream=data.outputs[event.turnId];
    if(stream&&!streams.has(event.turnId)){
      streams.add(event.turnId);row.append(el('pre','live-output',stream.command+'\n'+stream.output));
    }
    const links=el('div','event-actions');
    if(live)links.append(eventAction('Go to terminal','jump',event.id));
    if(event.file){
      row.append(el('div','event-file',event.file+(event.line?' · line '+event.line:'')));
      links.append(eventAction('Open file','file',event.id),eventAction('View diff','diff',event.id));
    }
    if(event.unread)links.append(eventAction('Mark read','read',event.id));
    row.append(links);
    const details=el('details'),summary=el('summary','','Session details');
    details.dataset.key='details-'+event.id;
    details.open=!!previous?.querySelector('details[data-key="'+CSS.escape(details.dataset.key)+'"][open]');
    summary.dataset.key='summary-'+event.id;
    details.append(summary,el('div','event-meta','Session '+(event.sessionId||'unknown')+' · Turn '+(event.turnId||'unknown')+' · Pane '+event.paneId));
    row.append(details);body.append(row);
  }
  body.append(el('h2','section-title','Terminals'));
  if(!data.agents.length)body.append(el('p','','No terminals are open in this project.'));
  for(const agent of data.agents){
    const block=el('article','attempt');
    block.append(el('h2','',agent.name),el('div','state',agent.status),el('p','','Opened '+new Date(agent.openedAt).toLocaleString()));
    const show=eventAction(agent.status==='Terminal closed'?'Terminal closed':'Show terminal','showAgent',agent.id);
    show.disabled=agent.status==='Terminal closed';block.append(show);body.append(block);
  }
  app.replaceChildren(body);
  body.scrollTop=scroll;
  if(jump&&selected)selected.scrollIntoView({block:'nearest'});
  else if(anchor){
    const restored=[...body.querySelectorAll('[data-event]')].find(e=>e.dataset.event===anchor.dataset.event);
    if(restored)body.scrollTop+=restored.getBoundingClientRect().top-y;
  }
  if(focus)[...body.querySelectorAll('[data-key]')].find(e=>e.dataset.key===focus)?.focus({preventScroll:true});
}
if(!inspector)buildChat();
window.addEventListener('message',event=>{if(event.data.type==='draftResult'&&!inspector)draftResult(event.data);else if(event.data.type==='state'&&!inspector)render(event.data.state);else if(event.data.type==='inspect'&&inspector)renderInspector(event.data);});
post({type:'ready'});

// Observe complete Ctrl+Win taps in Agent only. Never capture a system
// shortcut or start the microphone from another application.
if(!inspector){
  let held=false,taps=0,stamp=0,invalid=false;
  function resetTap(){held=false;taps=0;invalid=false;}
  window.addEventListener('blur',resetTap);
  window.addEventListener('keydown',e=>{
    if(!['Control','Meta'].includes(e.key)){invalid=true;taps=0;return;}
    if(e.ctrlKey&&e.metaKey&&!held&&!invalid){
      if(Date.now()-stamp>360)taps=0;
      held=true;stamp=Date.now();
    }
  });
  window.addEventListener('keyup',e=>{
    if(e.ctrlKey||e.metaKey)return;
    if(held&&!invalid&&Date.now()-stamp<=300){
      held=false;stamp=Date.now();
      if(++taps===3){resetTap();post({type:'voice'});}
    }else resetTap();
  });
}
