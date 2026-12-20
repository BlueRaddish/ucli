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
  if(message.saved)pendingDraft=undefined;
  document.getElementById('status').textContent=message.saved?'Saved locally':'Draft not saved';
}
function post(message){vscode.postMessage({...message,projectId:state?.projectId});}
function el(tag,className,text){const n=document.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;}
function action(label,type,className='quiet'){const b=el('button',className,label);b.type='button';b.addEventListener('click',()=>post({type}));return b;}
// Fences are the only markup. Scan whole lines so a delimiter in a string
// cannot end a block. Keep line endings and the unfinished streaming tail.
function replyParts(text){
  const parts=[];
  let start=0,at=0,marker='',language='';
  while(at<text.length){
    const end=text.indexOf('\n',at),after=end<0?text.length:end+1;
    const line=text.slice(at,end<0?after:end).replace(/\r$/,'');
    const match=/^ {0,3}(`{3,}|~{3,})/.exec(line);
    if(match){
      const fence=match[1],info=line.slice(match[0].length).trim();
      if(marker){
        if(!info&&fence[0]===marker[0]&&fence.length>=marker.length){
          parts.push({text:text.slice(start,at),language,closed:true});
          start=after;marker='';
        }
      }else if(fence[0]!=='`'||!info.includes('`')){
        // Bound DOM work for answers containing thousands of tiny fences.
        if(parts.length>=128)break;
        if(at>start)parts.push({text:text.slice(start,at)});
        const name=info.split(/\s/,1)[0];
        language=/^[a-z0-9+#._-]{1,32}$/i.test(name)?name:'Code';
        marker=fence;start=after;
      }
    }
    at=after;
  }
  if(marker)parts.push({text:text.slice(start),language,closed:false});
  else if(start<text.length)parts.push({text:text.slice(start)});
  return parts;
}

// Keep existing text nodes and selection boundaries while appending deltas.
// A closing fence may have arrived one character at a time.
function updateText(node,value){
  const current=node.firstChild;
  if(!current){if(value)node.textContent=value;return;}
  const before=current.data;
  if(before===value)return;
  if(value.startsWith(before))current.appendData(value.slice(before.length));
  else{
    let common=0;
    while(common<before.length&&before[common]===value[common])common++;
    current.replaceData(common,before.length-common,value.slice(common));
  }
}
function copyControl(label,read,description=label){
  const group=el('span','copy-control'),button=el('button','quiet',label),result=el('span','copy-result');
  button.type='button';button.setAttribute('aria-label',description);
  result.setAttribute('role','status');
  let copying=false,timer;
  button.addEventListener('click',async event=>{
    if(!event.isTrusted||!group.isConnected||copying)return;
    const text=read();
    if(!text)return;
    copying=true;clearTimeout(timer);
    result.textContent='';
    try{
      await navigator.clipboard.writeText(text);
      button.textContent='Copied';
      result.classList.add('spoken');
      result.textContent='Copied to clipboard.';
    }catch{
      button.textContent=label;
      result.classList.remove('spoken');
      result.textContent='Copy unavailable. Select text and use Ctrl+C.';
    }finally{
      copying=false;
      timer=setTimeout(()=>{button.textContent=label;result.textContent='';},4000);
    }
  });
  group.append(button,result);
  return group;
}
function updateProse(container,text,copy=false){
  if(container.source===text)return;
  container.source=text;
  const parts=replyParts(text);
  let codeNumber=0;
  parts.forEach((part,i)=>{
    const code=part.language!==undefined;
    if(code)codeNumber++;
    let block=container.children[i];
    if(!block||code!==block.classList.contains('codeblock')){
      const next=el('div',code?'codeblock':'paragraph');
      if(code){
        const head=el('div','codehead'),pre=el('pre'),body=el('code');
        pre.tabIndex=0;pre.append(body);head.append(el('span','language'));
        if(copy)head.append(copyControl('Copy code',()=>body.textContent,'Copy code block '+codeNumber));
        next.append(head,pre);
      }
      if(block)block.replaceWith(next);else container.append(next);
      block=next;
    }
    if(!code){updateText(block,part.text);return;}
    updateText(block.querySelector('.language'),part.language+(part.closed?'':' · Incomplete block'));
    updateText(block.querySelector('code'),part.text);
    if(copy)block.querySelector('button').disabled=!part.text;
  });
  while(container.children.length>parts.length)container.lastChild.remove();
}
function prose(text){
  const container=el('div','prose');
  updateProse(container,text);
  return container;
}

function replyStatus(run){
  switch(run.state){
    case 'preparing':return 'Preparing request…';
    case 'dispatching':return 'Sending request…';
    case 'accepted':return 'Waiting for a reply…';
    case 'running':return run.answer?'Streaming · Copy captures the text so far.':'Waiting for text…';
    case 'stop requested':return 'Stop requested. Cancellation is unconfirmed.';
    case 'finished':return run.answer||run.note?'':'No text returned.';
    case 'not sent':return 'Request not sent.';
    default:return (run.answer?'Partial reply. ':'')+'Review this attempt before sending again.';
  }
}
function createReply(run){
  const block=el('article','message model-reply'),request=el('details','model-request');
  request.dataset.id=run.id;
  request.append(el('summary','','Request · '+run.prompt.slice(0,72)),prose(run.prompt));
  const meta=el('div','reply-meta'),status=el('div','reply-status');
  const answer=el('div','prose answer'),copy=copyControl('Copy answer',()=>answer.source,'Copy answer from '+run.model);
  status.setAttribute('role','status');
  meta.append(el('span','role',run.model),el('span','state'),eventAction('Review','attempt',run.id),copy);
  const activity=el('details','reply-activity');
  activity.append(el('summary'),el('ol'));
  block.append(request,meta,status,activity,answer);
  return block;
}
function updateReply(block,run){
  const activity=block.querySelector('.reply-activity'),events=run.events||[];
  const status=block.querySelector('.reply-status');
  const issue=['unknown','failed','interrupted','not sent'].includes(run.state);
  status.classList.toggle('issue',issue);
  const waiting=run.state==='running' && run.waiting;
  updateText(block.querySelector('.state'),waiting?'waiting':run.state);
  updateText(status,waiting?'No new text or activity for 10 seconds. Still listening.':
    [replyStatus(run),run.note].filter(Boolean).join(' '));
  activity.hidden=!events.length;
  if(events.length){
    updateText(activity.querySelector('summary'),'Activity ('+events.length+') · '+events.at(-1));
    const list=activity.querySelector('ol');
    events.forEach((text,i)=>{
      if(!list.children[i])list.append(el('li'));
      updateText(list.children[i],text);
    });
    while(list.children.length>events.length)list.lastChild.remove();
  }
  block.querySelector('.reply-meta .copy-control').hidden=!run.answer;
  updateProse(block.querySelector('.answer'),run.answer,true);
}
function send(){if(!state||saving)return;const input=document.getElementById('prompt').value;if(input.trim()){saving=true;document.getElementById('send').disabled=true;post({type:'send',input});}}
const pinFields={provider:'Provider',account:'Account',model:'Model',effort:'Effort',permissions:'Permissions'};
function editablePin(selector,field){
  return selector?.locked===false&&typeof selector.token==='string'&&!!selector.token.trim()&&
    typeof selector[field]==='string'&&!!selector[field].trim();
}
function buildPins(){
  const group=el('div','route-pins');
  group.id='route-pins';group.hidden=true;
  group.setAttribute('role','group');group.setAttribute('aria-label','Model settings');
  for(const [field,label] of Object.entries(pinFields)){
    const button=el('button','pin-field');
    button.id='pin-'+field;button.type='button';button.disabled=true;
    button.append(el('span','pin-label',label),el('bdi','pin-value'));
    // Bind once. A render can change any pin or invalidate the prior token.
    button.addEventListener('click',event=>{
      const selector=state?.model?.selector;
      if(event.detail>1||button.disabled||!editablePin(selector,field))return;
      post({type:'editPin',field,token:selector.token});
    });
    button.addEventListener('keydown',event=>{
      if(event.repeat&&event.key==='Enter')event.preventDefault();
    });
    group.append(button);
  }
  return group;
}
function renderPins(selector){
  document.getElementById('route-pins').hidden=!selector;
  for(const [field,label] of Object.entries(pinFields)){
    const button=document.getElementById('pin-'+field);
    const text=selector?.[field];
    const value=typeof text==='string'&&text.trim()?text:'Unavailable';
    updateText(button.lastElementChild,value);
    button.disabled=!editablePin(selector,field);
    button.title=label+' · '+value;
    button.setAttribute('aria-label',button.title);
  }
}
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
  const bar=el('div','composer-bar');bar.append(choices,buttons);composer.append(textarea,buildPins(),bar);
  const bottom=el('div','bottomline');const status=el('span');status.id='status';status.setAttribute('aria-live','polite');
  bottom.append(status,action('Workspace','workspace'),action('Agent terminal','agent'),action('Voice','voice'),action('Checklist','roadmap'));
  textarea.title='Enter saves locally · Shift+Enter inserts a new line';
  const context=el('div','context-note','No model connected · Enter saves locally.');context.id='route-info';
  footer.append(notice,composer,bottom,context);app.append(header,thread,footer);
}
// Follow the live edge only while the reader is there. Preserve the visible
// paragraph when older attempts roll out or the current status changes height.
function keepReading(thread,changed){
  const selection=window.getSelection(),previous=thread.scrollTop;
  const reading=thread.contains(document.activeElement)||
    (!selection?.isCollapsed&&thread.contains(selection?.anchorNode));
  if(changed||(!reading&&previous+thread.clientHeight>=thread.scrollHeight-2))
    return ()=>{thread.scrollTop=thread.scrollHeight;};
  const top=thread.getBoundingClientRect().top;
  const visible=node=>node.getBoundingClientRect().bottom>top;
  const row=Array.from(thread.children).find(visible);
  const anchor=row&&([...row.querySelectorAll('summary,.reply-meta,.reply-status,li,.paragraph,.codeblock')].find(visible)||row);
  const offset=anchor?.getBoundingClientRect().top;
  return ()=>{
    if(anchor?.isConnected)thread.scrollTop+=anchor.getBoundingClientRect().top-offset;
    else thread.scrollTop=previous;
  };
}
function renderThread(thread,next,prompt,changed){
  if(changed)thread.replaceChildren();
  if(!next.messages.length&&!next.attempts?.length){
    const empty=el('div','empty');empty.append(el('div','eyebrow','UCLI AGENT'),el('h1','','What are we building?'),el('p','','Start a draft or add code from your editor. Choose a model when you’re ready to send.'));
    const hints=el('div','hints');for(const text of ['Explain the selected code','Plan a focused change','Review an agent result']){const b=el('button','suggestion',text);b.addEventListener('click',()=>{prompt.value=text;prompt.focus();storeDraft(text);});hints.append(b);}empty.append(hints);thread.replaceChildren(empty);
    return;
  }
  const current=new Map(Array.from(thread.children,node=>[node.dataset.row,node]));
  const rows=[];
  for(const message of next.messages){
    const key='prompt-'+message.id;
    let user=current.get(key);
    if(!user){
      user=el('article','message user');user.dataset.row=key;
      const meta=el('div','reply-meta');meta.append(el('span','role','You'),el('span','state','Saved prompt'));
      user.append(meta,prose(message.text));
    }
    current.delete(key);rows.push(user);
  }
  for(const run of next.attempts||[]){
    const key='reply-'+run.id;
    const block=current.get(key)||createReply(run);
    block.dataset.row=key;
    updateReply(block,run);
    current.delete(key);rows.push(block);
  }
  for(const stale of current.values())stale.remove();
  rows.forEach((row,index)=>{
    if(thread.children[index]!==row)thread.insertBefore(row,thread.children[index]||null);
  });
}
function render(next){
  const thread=document.getElementById('thread');
  const draftChanged=saving||next.draft!==state?.draft;
  state=next;document.querySelector('.workspace').textContent=next.workspace;
  saving=false;document.getElementById('send').disabled=false;
  const prompt=document.getElementById('prompt'),newKey=next.projectId+' / '+(next.conversation?.id||'new');
  const changed=taskKey!==newKey,restore=keepReading(thread,changed);
  if(changed)pendingDraft=undefined;
  // An older stream snapshot can arrive after a draft acknowledgement.
  if(!pendingDraft&&(changed||draftChanged)&&prompt.value!==next.draft)prompt.value=next.draft;
  taskKey=newKey;
  if(!pendingDraft)document.getElementById('status').textContent=next.status;
  document.getElementById('notice').textContent=next.notice||'';
  const route=next.model||{};
  renderPins(route.selector);
  const model=document.getElementById('model'),request=document.getElementById('request');
  model.textContent=route.label||'Choose model…';model.title=route.detail||'';
  model.disabled=!!route.busy;
  request.hidden=!!route.busy||!route.enabled;request.disabled=!route.enabled;
  document.getElementById('stop-model').hidden=!route.busy;
  const unselected=!route.enabled&&!route.busy&&(!route.selector||route.label==='Choose model…');
  const summary=unselected?'No model connected':route.detail||route.label;
  document.getElementById('route-info').textContent=summary+' · Enter saves locally · Shift+Enter for a new line';
  const signature=JSON.stringify([newKey,next.messages,next.attempts]);
  if(signature!==rendered){
    renderThread(thread,next,prompt,changed);
    rendered=signature;
  }
  restore();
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
