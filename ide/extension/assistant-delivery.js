'use strict';
const {randomUUID}=require('node:crypto');
const {offlineDigest}=require('./assistant-digest');

const labels={
  pending:'Draft outcome unconfirmed',uncertain:'Draft outcome unconfirmed',
  failed:'Draft was not appended',delivered:'Added to Agent draft'
};
function deliveryLabel(run){
  return run.delivery ? labels[run.delivery.status]||'Unknown delivery' : 'Saved locally';
}
function canDeliver(run){return !run.delivery||run.delivery.status==='failed';}
function storedRun(state,projectId,jobId,run){
  const job=state.jobs.find(j=>j.projectId===projectId&&j.id===jobId);
  const saved=job?.history.find(r=>r.id===run.id&&r.text===run.text);
  if(!saved)throw new Error('This briefing changed or expired. Open the saved result again.');
  return saved;
}
const matches=(a,b)=>a&&b&&a.id===b.id&&a.draft===b.draft;

// Persist intent before the first possible edit. An interrupted pending
// attempt is never automatically resent, even if appending threw an error.
async function deliver({store,projectId,jobId,run,reviewed,target,appendDraft,digestText,topic}){
  if(!reviewed||!run.id||!run.text?.trim())throw new Error('Review a saved briefing first.');
  const digest=digestText!==undefined,text=digest?digestText:run.text;
  const attempt=randomUUID();
  await store.update(state=>{
    const saved=storedRun(state,projectId,jobId,run);
    if(!canDeliver(saved))throw new Error('Check the previous draft delivery before taking further action.');
    if(digest){
      const preview=offlineDigest(saved,topic);
      if(!preview?.entries.length||preview.text!==text)
        throw new Error('Reopen the saved briefing and review its offline digest again.');
    }
    saved.delivery={attempt,status:'pending',at:Date.now(),conversation:reviewed.id,
      attempts:(saved.delivery?.attempts||0)+1};
  });
  let status='failed',detail='';
  try{
    const current=target();
    if(!matches(reviewed,current))detail='The project, conversation or draft changed. Review it again.';
    else if(current.draft.includes(text)){
      status='delivered';detail='This text was already present in the selected draft.';
    }else if(Buffer.byteLength(current.draft+'\n\n'+text)>128*1024){
      detail='The combined draft exceeds 128 KiB. Shorten the draft before retrying.';
    }else{
      status='uncertain';
      await appendDraft(text,projectId,'briefing/'+run.id);
      status='delivered';detail='Added to the reviewed local draft. No prompt sent.';
    }
  }catch{
    detail=status==='uncertain'?'Check the original draft. The append may have succeeded.':
      'The destination could not be verified. Review it again.';
  }
  if(digest)detail='Offline digest · '+detail;
  await store.update(state=>{
    const saved=storedRun(state,projectId,jobId,run);
    if(saved.delivery?.attempt!==attempt)throw new Error('The draft receipt changed. Inspect the original conversation.');
    Object.assign(saved.delivery,{status,detail,at:Date.now()});
  });
  return {status,detail};
}
module.exports={canDeliver,deliveryLabel,deliver};
