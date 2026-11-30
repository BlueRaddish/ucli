'use strict';
const api=acquireVsCodeApi(),root=document.querySelector('main'),field=document.querySelector('textarea'),button=document.querySelector('button'),status=document.querySelector('[role=status]');
const safe=new Set('main div span header footer p pre code h1 h2 h3 h4 h5 h6 ol ul li blockquote em strong nav article aside section br hr table tbody thead th td tr'.split(' '));
const skip=new Set('script style template iframe object embed svg math noscript textarea select input option video audio'.split(' '));
let count=0,selected;
function copy(node,parent,selector,depth){
  if(depth>32||count++>3500)return;
  if(node.nodeType===Node.TEXT_NODE){parent.append(document.createTextNode(node.nodeValue));return;}
  if(node.nodeType!==Node.ELEMENT_NODE||node.hidden||skip.has(node.localName))return;
  const name=node.localName,el=document.createElement(safe.has(name)?name:'span');
  const next=selector+' > '+name+':nth-child('+(Array.prototype.indexOf.call(node.parentElement.children,node)+1)+')';
  el.dataset.selector=next;
  if(['a','button','img'].includes(name))el.append(document.createTextNode('['+name+'] '+(node.getAttribute('alt')||'')));
  parent.append(el);
  for(const child of node.childNodes){if(count>3500)break;copy(child,el,next,depth+1);}
}
root.addEventListener('click',event=>{
  const target=event.target.closest('[data-selector]');
  if(!target)return;
  selected?.classList.remove('picked');selected=target;target.classList.add('picked');
  field.value=(target.dataset.selector+'\n'+target.innerText.trim()).slice(0,12000);
  button.disabled=false;status.textContent='';
});
field.oninput=()=>{button.disabled=!field.value.trim();};
button.onclick=()=>api.postMessage({type:'attach',text:field.value});
window.addEventListener('message',({data})=>{
  if(data.status){status.textContent=data.status;return;}
  if(typeof data.source!=='string'||count)return;
  document.getElementById('origin').textContent=data.rel;
  const template=document.createElement('template');
  template.innerHTML=data.source;
  // Keep all original nodes in the inert template. Build a separate text-only tree.
  const wrapper=document.createElement('div');
  const inert=template.content.ownerDocument.createElement('div');
  inert.append(template.content);
  for(const child of inert.childNodes)copy(child,wrapper,'body',0);
  root.append(wrapper);
  if(count>3500)status.textContent='First 3,500 nodes only';
});
api.postMessage({type:'ready'});
