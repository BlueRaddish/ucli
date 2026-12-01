'use strict';
const vscode=acquireVsCodeApi(),app=document.getElementById('app');
function el(tag,text,cls){const n=document.createElement(tag);n.textContent=text||'';if(cls)n.className=cls;return n;}
let view;
function button(label,type,index){
  const b=el('button',label,'quiet');
  b.onclick=()=>vscode.postMessage({type,token:view?.id,index});
  return b;
}
const wrap=el('section','','browser-review'),bar=el('div','','browser-actions'),title=el('strong','Opening profile…');
bar.append(title,button('Refresh','refresh'),button('Navigate…','navigate'),button('Close profile','close'));
const notice=el('p','Loading snapshot…'),body=el('div');
notice.setAttribute('role','status');wrap.append(bar,notice,body);app.append(wrap);
window.addEventListener('message',e=>{
  const m=e.data;
  notice.textContent=m.message;
  if(!Object.hasOwn(m,'view'))return;
  body.replaceChildren();title.textContent=m.name;
  view=m.view;
  if(!view)return;
  body.append(el('strong',view.title),el('p',view.url+' · '+new Date(view.time).toLocaleTimeString()));
  if(view.image){
    const img=el('img');img.alt='Captured page. Choose a control below the screenshot.';
    img.src='data:image/jpeg;base64,'+view.image;body.append(img);
  }else body.append(el('p','Image exceeds the capture limit.'));
  for(const error of view.errors)body.append(el('pre',error));
  for(const [i,item] of view.elements.entries()){
    const row=el('div','','browser-actions');
    row.append(el('span',[item.tag,item.label,item.link].filter(Boolean).join(' · ')),button('Add to draft','attach',i));
    if(item.fill)row.append(button('Fill…','fill',i));
    if(item.click)row.append(button('Click…','click',i));
    body.append(row);
  }
});
vscode.postMessage({type:'ready'});
