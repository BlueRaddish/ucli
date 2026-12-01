'use strict';
const vscode=acquireVsCodeApi(),app=document.getElementById('app');
function el(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;}
let projectId;const addresses=new Map();
function send(type){vscode.postMessage({type,projectId,url:document.getElementById('web-address').value});}
function button(label,type,className='quiet'){const node=el('button',className,label);node.type='button';node.addEventListener('click',()=>send(type));return node;}
const main=el('section','workspace-home');
const head=el('header','workspace-header'),identity=el('div');identity.append(el('div','eyebrow','UCLI WORKSPACE'),el('h1','','Choose how to work'));
const project=el('span','workspace');project.id='project';head.append(identity,project);main.append(head);
const quick=el('div','hints'),unread=button('Next unread','nextUnread','pane-open');
quick.append(button('Switch project…','switch'),button('Add folder…','addProject'),unread);main.append(quick);
const bar=el('div','workspace-tools'),watch=button('Assistant','assistant','pane-open'),summary=el('span','watch-summary');
bar.append(watch,summary,button('Workflows','workflows'),button('History','history'),button('Voice','voice'),button('All tools…','tools','pane-open'));
main.append(bar);
const resume=el('section','resume-row'),details=el('div','resume-details');
const resumeTitle=el('strong'),resumeText=el('span'),resumeButton=button('Review & restore…','resumeLayout','primary');
resume.id='resume-row';resume.hidden=true;details.append(resumeTitle,resumeText);resume.append(details,resumeButton);main.append(resume);
const routes=el('div','workspace-routes');
const saved=button('Saved layouts…','layouts'),save=button('Save layout…','saveLayout');
routes.append(saved,save,button('Project commands…','projectCommands'),button('Switch pane…','pickPane'),button('Search prompts…','searchPrompts'));
main.append(routes);
const layout=button('Open three-pane layout','layout','primary');layout.id='open-layout';
const layoutRow=el('div','layout-row');layoutRow.append(layout,el('span','','CLI on the left · Agent in the middle · Web on the right'));main.append(layoutRow);
const cards=el('div','pane-cards');
const cli=el('article','pane-card');cli.append(el('span','pane-number','01'),el('h2','','CLI'),el('p','','A real project shell in an editor tab. Run commands and native tools while your files stay open.'),button('Open CLI','cli','pane-open'));
const agent=el('article','pane-card');agent.append(el('span','pane-number','02'),el('h2','','Agent'),el('p','','Keep conversations, source context and unsent drafts together. Choose a local model or open a native agent terminal.'),button('Open agent','agentView','pane-open'),button('Native agent CLI…','nativeAgent'));
const web=el('article','pane-card');web.append(el('span','pane-number','03'),el('h2','','Web'),el('p','','Use a native browser tab for websites, documentation and local app previews.'));
const label=el('label','web-label','Address (optional)'),address=el('input');address.id='web-address';address.type='text';address.placeholder='https://… or localhost:3000';address.setAttribute('aria-label','Web address');address.value=vscode.getState()?.url||'';
address.addEventListener('input',()=>vscode.setState({url:address.value}));address.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();send('web');}});label.append(address);web.append(label,button('Open web','web','pane-open'));cards.append(cli,agent,web);main.append(cards);
const notice=el('div','notice');notice.id='workspace-notice';notice.setAttribute('role','status');main.append(notice);
const bottom=el('div','pane-summary');bottom.id='pane-summary';main.append(bottom,el('p','workspace-help','Use the editor’s tabs and split controls to resize, rearrange or move a pane into its own window. Reopening the three-pane layout reuses its live CLI and web tab.'));
app.append(main);
window.addEventListener('message',event=>{if(event.data.type!=='workspace')return;const state=event.data.state;if(projectId!==state.projectId){
    if(projectId){addresses.set(projectId,address.value);address.value=addresses.get(state.projectId)||'';}
    projectId=state.projectId;
  }
  project.textContent=[state.workspace,state.branch].filter(Boolean).join(' · ');project.title=state.path||'';
  watch.textContent=state.assistant?.label||'Assistant';
  summary.textContent=state.assistant?.detail||'';
  resume.hidden=!state.resume;
  if(state.resume){
    resumeTitle.textContent=(state.resume.previous?'Previous session':'Latest workspace')+' · '+new Date(state.resume.updatedAt).toLocaleString();
    resumeText.textContent=state.resume.summary;
  }
  saved.textContent=state.saved?'Saved layouts ('+state.saved+')…':'Saved layouts…';
  resumeButton.disabled=save.disabled=saved.disabled=!!(state.restoring||state.layoutBusy);
  resumeButton.textContent=state.restoring?'Restoring…':'Review & restore…';
  unread.textContent=state.unread?'Next unread ('+state.unread+')':'Inbox clear';unread.disabled=!state.unread;notice.textContent=state.notice;layout.disabled=state.layoutBusy||state.restoring;layout.textContent=state.layoutBusy?'Opening panes…':'Open three-pane layout';bottom.textContent=`${state.cliOpen?'CLI open':'CLI ready'} · Agent drafts stay saved · ${state.webOpen?'Web open':'Web ready'}`;});
vscode.postMessage({type:'ready'});
