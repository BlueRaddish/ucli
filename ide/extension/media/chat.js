'use strict';
const vscode=acquireVsCodeApi();
const app=document.getElementById('app');
const inspector=document.body.dataset.view==='inspector';
let state,rendered='',taskKey='',saving=false;
function el(tag,className,text){const n=document.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;}
function action(label,type,className='quiet'){const b=el('button',className,label);b.type='button';b.addEventListener('click',()=>vscode.postMessage({type}));return b;}
function prose(text){
  const container=el('div','prose');
  const chunks=(text||'').split(/```([^\n]*)\n([\s\S]*?)```/g);
  for(let i=0;i<chunks.length;i++){
    if(i%3===1){const block=el('div','codeblock'),head=el('div','codehead',chunks[i]||'Code');block.append(head,el('pre','',chunks[++i]));container.append(block);}
    else if(chunks[i])container.append(el('div','paragraph',chunks[i]));
  }
  return container;
}
function send(){if(!state||saving)return;const input=document.getElementById('prompt').value;if(input.trim()){saving=true;document.getElementById('send').disabled=true;vscode.postMessage({type:'send',input});}}
function buildChat(){
  const header=el('header');const title=el('div','heading');title.append(el('span','wordmark','UCLI'),el('span','workspace',''));
  const tools=el('nav');tools.setAttribute('aria-label','Conversation actions');tools.append(action('New chat','new'),action('Agent work','inspect'),action('Checklist','roadmap'));
  header.append(title,tools);
  const thread=el('section','thread');thread.id='thread';thread.setAttribute('aria-label','Conversation');
  const footer=el('footer');const notice=el('div','notice');notice.id='notice';notice.setAttribute('role','status');
  const composer=el('div','composer');const textarea=el('textarea');textarea.id='prompt';textarea.rows=4;textarea.placeholder='Ask about your project, plan a change, or review agent work…';textarea.setAttribute('aria-label','Message UCLI');
  textarea.addEventListener('input',()=>{vscode.setState({draft:textarea.value});vscode.postMessage({type:'draft',text:textarea.value});});
  textarea.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send();}});
  const choices=el('div','choices');choices.append(el('span','model-status','No model connected'));
  const buttons=el('div','send-tools'),sendButton=el('button','primary','Save prompt');sendButton.id='send';sendButton.addEventListener('click',send);
  buttons.append(action('Add selection','context'),sendButton);
  const bar=el('div','composer-bar');bar.append(choices,buttons);composer.append(textarea,bar);
  const bottom=el('div','bottomline');const status=el('span');status.id='status';status.setAttribute('aria-live','polite');
  bottom.append(status,el('span','','Shift+Enter for a new line'),action('Workspace','workspace'),action('Agent terminal','agent'),action('Source changes','changes'));
  const context=el('div','context-note','Drafts and prompts stay in this workspace. Model connections will be added separately.');
  footer.append(notice,composer,bottom,context);app.append(header,thread,footer);
}
function render(next){
  state=next;document.querySelector('.workspace').textContent=next.workspace;
  saving=false;document.getElementById('send').disabled=false;
  const prompt=document.getElementById('prompt'),newKey=next.conversation?.id||'new';
  if(document.activeElement!==prompt||taskKey!==newKey||(!next.draft&&prompt.value)){prompt.value=next.draft;}
  taskKey=newKey;
  document.getElementById('status').textContent=next.status;
  document.getElementById('notice').textContent=next.notice||'';
  const signature=JSON.stringify(next.messages);if(signature===rendered)return;rendered=signature;
  const thread=document.getElementById('thread'),atBottom=thread.scrollTop+thread.clientHeight>=thread.scrollHeight-90,previous=thread.scrollTop;
  thread.replaceChildren();
  if(!next.messages.length){
    const empty=el('div','empty');empty.append(el('div','eyebrow','YOUR PROJECT, IN CONTEXT'),el('h1','','What are we building?'),el('p','','Keep code beside a conversation. Prepare a prompt, add a source selection, or open a native agent terminal.'));
    const hints=el('div','hints');for(const text of ['Explain the selected code','Plan a focused change','Review an agent result']){const b=el('button','suggestion',text);b.addEventListener('click',()=>{prompt.value=text;prompt.focus();vscode.postMessage({type:'draft',text});});hints.append(b);}empty.append(hints);thread.append(empty);
  }
  for(const message of next.messages){
    const user=el('article','message user'),meta=el('div','reply-meta');meta.append(el('span','role','You'),el('span','state','Saved prompt'));
    user.append(meta,prose(message.text));thread.append(user);
  }
  thread.scrollTop=atBottom?thread.scrollHeight:previous;
}
function renderInspector(data){
  app.replaceChildren();const body=el('section','inspect');body.append(el('div','eyebrow','PROJECT WORKSPACE'),el('h1','','Agent work'),el('p','',data.workspace));
  const tools=el('div','hints');tools.append(action('Open agent terminal','agent','primary'),action('Source changes','changes'),action('Open output or log','artifact'));body.append(tools);
  body.append(el('h2','','Terminals'));
  if(!data.agents.length)body.append(el('p','','No terminals are open in this workspace yet. Open a native agent to work directly, and inspect its files and changes here.'));
  for(const agent of data.agents){
    const block=el('article','attempt');block.append(el('h2','',agent.name),el('div','state',agent.status),el('p','',`Opened ${new Date(agent.openedAt).toLocaleString()}`));
    const show=el('button','',agent.status==='Terminal closed'?'Terminal closed':'Show terminal');show.disabled=agent.status==='Terminal closed';show.addEventListener('click',()=>vscode.postMessage({type:'showAgent',id:agent.id}));block.append(show);body.append(block);
  }
  body.append(el('p','','Terminal state records whether the terminal is open. Task progress and success remain with the native agent until a structured integration is added.'));
  app.append(body);
}
if(!inspector)buildChat();
window.addEventListener('message',event=>{if(event.data.type==='state'&&!inspector)render(event.data.state);else if(event.data.type==='inspect'&&inspector)renderInspector(event.data);});
vscode.postMessage({type:'ready'});
