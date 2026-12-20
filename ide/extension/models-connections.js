'use strict';

// Private picker views only. The control API must not expose names, effort
// lists, weights, profiles or unfiltered errors from these reports.
const {effortName}=require('./models-defaults');
const ollama=require('./models-ollama');

function catalog(key,report,route,usable){
  if(key==='ollama')return report?.check==='passed'?report:report?.previous;
  // A catalogue reported for another profile must not appear under this pin.
  if(!usable||!route||route.provider!==key||report?.check!=='passed'||
      report.identity!==route.digest||report.version!==route.version)return;
  return report;
}

function stateOf(p,route,report){
  if(!p.capabilities.text)return 'No integrated catalog';
  if(!p.allowed)return 'Disabled by project model permissions';
  if(p.catalog==='manual')return 'Manual model ID · access and effort unverified';
  if(p.check==='disabled')return 'Disabled · Ollama must confirm cloud access is off';
  if(p.check==='failed')return 'Unavailable · last connection check failed';
  if(p.check==='checking')return 'Checking · availability unverified';
  if(p.check==='cancelled')return 'Check cancelled · availability unverified';
  if(p.check==='mismatch'){
    if(p.selected&&route&&report?.identity===route.digest&&report.version===route.version)
      return 'Unavailable · selected model or effort was not confirmed';
    return 'Unverified · account or application changed';
  }
  if(p.account==='key required')return 'Unverified · re-enter the API key for this window';
  if(p.binding==='different connection')return 'Unverified · last check used another account or version';
  if(p.check!=='passed'||p.cachedCount==null)return 'Unverified · check the selected connection';
  if(!p.cachedCount)return 'Unavailable · no eligible models reported';
  if(!p.selected||!route)return 'Cached · no model selected from this provider';
  const item=report?.items?.find(m=>m.name===route.name);
  if(!item)return 'Unavailable · selected model absent from the last catalog';
  if(p.id==='ollama'&&item.digest!==route.digest)return 'Unavailable · same name, different weights';
  if(!Array.isArray(item.efforts))return 'Cached · inspect local text support and effort';
  if(route.effort!=null&&!item.efforts.includes(route.effort))return 'Unavailable · selected effort was not reported';
  if(item.context&&route.limit>item.context)return 'Unavailable · output limit exceeds reported context';
  return 'Cached · model and requested effort matched at last check';
}

const efforts=m=>!Array.isArray(m.efforts)?'Text support and effort unverified':
  m.efforts.length?'Effort · '+m.efforts.map(effortName).join(', '):'Default effort only';

async function browse({ui,ensure,id,route,cached,refreshCatalog},p,entry){
  const report=cached(p.id);
  const data=catalog(p.id,report,route,p.account!=='key required');
  const status=stateOf(p,route,report);
  if(!data?.items?.length)return ui.showInformationMessage(p.label+' · catalog',{modal:true,
    detail:status+'\n\n'+entry.recovery});
  const historical=report!==data;
  const when=(historical?'Earlier cache':'Cached')+' · '+new Date(data.checkedAt).toLocaleString();
  const rows=data.items.map(model=>({
    label:model.name,model,description:efforts(model),
    detail:(p.selected&&route?.name===model.name?'Selected name · ':'')+
      (historical?'Earlier cache · ':'')+entry.tools+' · '+(p.allowed?'Recheck before use':'Disabled by project policy')
  }));
  const row=await ui.showQuickPick(rows,{title:'Cached catalog · '+p.label,
    placeHolder:status+' · '+when,matchOnDescription:true});
  if(!row)return;
  ensure(id);
  if(cached(p.id)!==report||!rows.includes(row))throw Error('The catalog changed. Review it again.');
  const check='Check local model';
  const inspect=p.id==='ollama'&&p.allowed&&refreshCatalog;
  const answer=await ui.showInformationMessage(p.label+' · '+row.label,{modal:true,detail:[
    when,status,row.description,
    row.model.digest?'Weights · '+row.model.digest:'',
    row.model.context?'Last reported context · '+row.model.context+' tokens':'',
    'Tools · '+entry.tools,
    inspect?'Check local model contacts '+ollama.endpoint+' for this exact model and digest. No prompt, installation or selection change.':'',
    entry.recovery
  ].filter(Boolean).join('\n\n')},...(inspect?[check]:[]));
  if(!inspect||answer!==check)return;
  ensure(id);
  if(cached(p.id)!==report)throw Error('The catalog changed. Review it again.');
  const next=await refreshCatalog(p.id,row.model);
  ensure(id);
  const checked=cached(p.id);
  const model=checked?.items?.find(m=>m.name===row.label&&m.digest===row.model.digest);
  if(checked?.check!=='passed'||!Array.isArray(model?.efforts))
    throw Error('Local text support was not confirmed. Refresh the catalog.');
  return ui.showInformationMessage('Local model checked · '+model.name,{modal:true,detail:[
    'Text completion · cloud disabled · no tools',efforts(model),
    model.context?'Reported context · '+model.context+' tokens':'Context size unknown',
    'Weights · '+model.digest,
    next.selected&&route?.name===model.name?stateOf(next,route,checked):'Project selection unchanged'
  ].join('\n\n')});
}

module.exports={catalog,stateOf,browse};
