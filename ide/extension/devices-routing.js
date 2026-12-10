'use strict';
const {createHash}=require('node:crypto');
const {quietAt}=require('./assistant-store');
const {routes}=require('./devices-profile');

// Read receipts are opt-in and refer to one immutable editor observation.
// This digest stays on the worker's owner side. It isn't a device credential.
const reference=e=>createHash('sha256').update(JSON.stringify([
  e.projectId,e.id,e.paneId,e.sessionId,e.turnId,e.source,e.state,e.at,e.title,e.detail
])).digest('hex');
const descriptions={
  desktop:'Notify this editor unless muted. Paired tabs see a silent copy in their inbox.',
  paired:'First eligible paired tab can claim the alert. Quiet hours delay alerts.',
  automatic:'Prefer a tab seen within 45 seconds, otherwise show one desktop notice. Quiet hours suppress desktop delivery.',
  inbox:'Keep in the shared inbox without a notification.'
};
function createRouting({ui,activity,context,ensure,confirm,call,profile,draft,now=Date.now}){
  const localQuiet=()=>quietAt(context.workspaceState.get('ucli.assistant.v1')?.quiet,now());
  function match(p,key){
    const rows=activity.list().filter(e=>e.projectId===p.id&&reference(e)===key);
    return rows.length===1?rows[0]:undefined;
  }
  async function syncRead(p,info,data){
    if(data.routing!==1)return;
    const updates=[];
    for(const row of data.entries){
      if(row.linkRead!==true||!row.sourceKey)continue;
      const event=match(p,row.sourceKey);
      if(!event)continue;
      if(row.read&&event.unread){
        ensure(p);
        await activity.markRead(event.id);
      }else if(!row.read&&!event.unread)updates.push({id:row.id,sourceKey:row.sourceKey});
    }
    if(updates.length){
      ensure(p);
      await call(p,info,'markLinkedRead',{updates});
      for(const change of updates)data.entries.find(e=>e.id===change.id).read=true;
    }
  }
  async function publish(p,info,data,{headline,body,event,draftTarget}){
    if(data.routing!==1)throw new Error('Restart this device service to use reviewed delivery routes.');
    const sourceKey=event?reference(event):undefined;
    const preferred=profile.current().route;
    const options=Object.entries(routes).map(([id,label])=>({id,label,detail:descriptions[id]}))
      .sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
    const route=await ui.showQuickPick(options,{title:'Choose how to notify',matchOnDetail:true,
      placeHolder:'Every route shares this update with current and future approved tabs.'});
    if(!route)return;
    let linkRead=false;
    if(event){
      const answer=await ui.showQuickPick([
        {label:'Keep read status independent',link:false},
        {label:'Link to this exact activity item',link:true,
          detail:'Reading on any paired tab also clears this editor alert when Devices opens, and vice versa.'}
      ],{title:'Read receipts · '+p.name});
      if(!answer)return;
      linkRead=answer.link;
    }
    if(!await confirm(p,'Share with current and future paired tabs?',[p.path,headline,body,
      route.label+' · '+route.detail,linkRead?'Read state is linked to this activity until this copy expires or is removed.':
        'The original activity stays separate.','Stored locally until removed or replaced by newer updates.'],'Share update'))return;
    ensure(p);
    if(draftTarget!==undefined&&draftTarget!==draft())throw new Error('Draft changed. Review the new text before sharing.');
    const latest=event&&match(p,sourceKey);
    if(event&&!latest)throw new Error('The original activity changed or expired. Select it again.');
    const receipt=await call(p,info,'route',{route:route.id,title:headline,body,sourceKey,linkRead,
      read:linkRead&&!latest.unread,desktopQuiet:localQuiet()});
    ensure(p);
    if(receipt.delivery==='desktop'&&!receipt.duplicate&&!localQuiet()){
      // The worker reserved this one alert in the same durable save as
      // publication. A lost receipt leaves the content in the shared inbox.
      void ui.showInformationMessage('Device update · '+p.name+' · '+headline,'Mark read').then(async action=>{
        if(action!=='Mark read')return;
        ensure(p);
        await call(p,info,'markRead',{id:receipt.id});
        if(linkRead){
          const current=match(p,sourceKey);
          if(current?.unread){ensure(p);await activity.markRead(current.id);}
        }
      }).catch(()=>ui.setStatusBarMessage?.('Read receipt uncertain. Check the original device inbox.',5000));
    }else{
      const message=receipt.duplicate?'Already shared. See Shared inbox.':receipt.delivery==='paired'?
        'Shared. A paired tab can claim this alert.':'Added to Shared inbox without a new alert.';
      ui.setStatusBarMessage?.(message,5000);
    }
    return receipt;
  }
  return {publish,syncRead};
}
module.exports={createRouting,reference};
