'use strict';

// Only these two scalar preferences cross projects. Never spread a route or
// profile into globalState, or take a provider, endpoint or grant from it.
const key = 'ucli.ide.models.personal.ollama.v1';
const limits = [512,2048,4096,8192];
const effortName = value => value == null ? 'model default' :
  typeof value === 'boolean' ? (value ? 'on' : 'off') : value;
const compatible = (item, effort) => effort == null || item.efforts.includes(effort);
const fits = (item, limit) => limits.includes(limit) && (!item.context || limit <= item.context);
const settings = ({effort,limit}) => 'effort ' + effortName(effort) + ' · ' + limit + ' tokens max';

function extract(value) {
  if (!value || !limits.includes(value.limit)) return;
  const {effort,limit} = value;
  if (effort === null || typeof effort === 'boolean' ||
      typeof effort === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(effort)) return {effort,limit};
}

function origins(route) {
  const source = route.source || 'saved selection';
  return {model:route.origins?.model || source,effort:route.origins?.effort || source,
    limit:route.origins?.limit || source};
}

// The selection's source describes its most recent edit. A later field edit
// must not mislabel the unchanged parts of a preset or prompt.
function edit(route,changes,source) {
  const fields = origins(route);
  if (Object.hasOwn(changes,'name')) fields.model = source;
  if (Object.hasOwn(changes,'effort')) fields.effort = source;
  if (Object.hasOwn(changes,'limit')) fields.limit = source;
  return {...route,...changes,source,origins:fields};
}

function provenance(route) {
  const {model,effort,limit} = origins(route);
  const capped = !route.provider || route.provider === 'anthropic';
  if (model === effort && (!capped || model === limit)) return model;
  return ['model from ' + model,'effort from ' + effort,capped ? 'limit from ' + limit : ''].filter(Boolean).join(' · ');
}

function createDefaults(storage,ui,ensure) {
  const read = () => extract(storage?.get(key));
  function rows(route) {
    const saved = read();
    const options = [];
    if (storage && route && !route.provider) {
      options.push({label:'Save personal defaults…',description:settings(route),action:'saveDefaults',
        detail:'Ollama effort and output limit only · available to other local projects'});
      if (saved) options.push({label:'Apply personal defaults…',description:settings(saved),action:'applyDefaults',
        detail:'Check these settings against the selected weights first'});
    }
    if (saved) options.push({label:'Forget personal defaults…',description:settings(saved),action:'forgetDefaults'});
    return options;
  }
  async function change(id,route,forget) {
    const value = forget ? undefined : extract(route);
    if (!forget && (!value || route.provider)) throw new Error('Choose a local model first.');
    const prior = read();
    const action = forget ? 'Forget defaults' : 'Save defaults';
    const detail = forget ? 'This removes the shared preference. Existing selections and presets stay unchanged.' :
      [prior ? 'Replace ' + settings(prior) + ' with ' + settings(value) : settings(value),
        'Offer these Ollama settings in this editor profile across local projects.',
        'No model, credentials, permissions or tools are shared. Existing selections stay unchanged.'].join('\n\n');
    if (await ui.showWarningMessage(forget ? 'Forget personal defaults?' : 'Save personal defaults?',
      {modal:true,detail},action) !== action) return;
    ensure(id);
    await storage.update(key,value);
  }
  async function apply(id,route,info) {
    const saved = read();
    if (!saved || route.provider || !compatible(info,saved.effort) || !fits(info,saved.limit))
      throw new Error('Personal defaults are incompatible with this model. Adjust effort or limit manually. Your selection is unchanged.');
    const detail = [route.name,'Current · ' + settings(route),'Personal · ' + settings(saved),
      'Only this project selection changes. No request is sent.'].join('\n\n');
    if (await ui.showWarningMessage('Apply personal defaults?',{modal:true,detail},'Apply defaults') !== 'Apply defaults') return;
    ensure(id);
    return edit(route,{...saved,efforts:info.efforts,context:info.context},'personal defaults');
  }
  return {rows,change,apply,read};
}

module.exports = {createDefaults,limits,effortName,settings,compatible,fits,origins,edit,provenance};
