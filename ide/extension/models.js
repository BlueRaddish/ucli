'use strict';

const vscode = require('vscode');
const {randomUUID} = require('node:crypto');
const {createCapacity,STALE} = require('./models-capacity');
const {canRead}=require('./models-codex');
const {available,reviewControl} = require('./models-control');
const {createRoutes, describe} = require('./models-routes');
const {provenance} = require('./models-defaults');
const {events,record,recover,metrics,quota,failure,note} = require('./models-events');
const {attempts:attemptSnapshot}=require('./models-diagnostics');
const ollama = require('./models-ollama');
const {pinned,display,accountTag} = require('./models-providers');
const ui = vscode.window;
const maxTurns = 16, maxInput = 96 * 1024, maxAnswer = 192 * 1024;
const iso = () => new Date().toISOString();
const literal = value => value.replace(/[\p{Cc}\p{Cf}]/gu,' ').replaceAll('$(', '\\$(');
const transcript = messages => messages.map(m => (m.role === 'user' ? 'You' : 'Model') +
  ' · ' + Buffer.byteLength(m.content) + ' bytes\n\n' + m.content).join('\n\n──────────────\n\n');

const providerText=messages=>messages.length===1 ? messages[0].content : transcript(messages);

function createModels(context, {project, refresh, refreshStream = refresh}) {
  const key = id => 'ucli.ide.models.attempts.v1.' + id;
  const history = new Map(), documents = new Map();
  const output = ui.createOutputChannel('UCLI · Model output');
  let active, disposed = false, editingHistory = false, choosing = false;

  context.subscriptions.push(output, {
    dispose() { disposed = true; active?.controller.abort(); documents.clear(); }
  }, vscode.workspace.registerTextDocumentContentProvider('ucli-model', {
    provideTextDocumentContent(uri) { return documents.get(uri.toString()) || 'Preview expired. Reopen it from UCLI.'; }
  }), vscode.workspace.onDidCloseTextDocument(doc => {
    if (doc.uri.scheme === 'ucli-model') documents.delete(doc.uri.toString());
  }));

  function ensure(id) {
    if (disposed || !id || project()?.id !== id) throw new Error('Open the intended project and try again.');
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before using local models.');
    if (vscode.env.remoteName) throw new Error('Use a local editor window. Remote model hosts are disabled.');
  }
  const capacity=createCapacity(context.globalStorageUri?.fsPath);
  const routes = createRoutes(context,{project,refresh,ensure,reason:capacity.reason});
  function requireIdle() {
    if (active || editingHistory || choosing) throw new Error('Wait for the current model action to finish.');
  }
  async function editRoute(action) {
    requireIdle();
    const id = project()?.id;
    ensure(id);
    choosing = true;
    try { refresh(); await action(id); }
    finally { choosing = false; if (!disposed) refresh(); }
  }

  function rows(id) {
    if (!history.has(id)) {
      const stored = context.workspaceState.get(key(id), []);
      const items = [];
      if (!Array.isArray(stored)) throw new Error('Local model history is unreadable.');
      for (const raw of stored) {
        const row = structuredClone(raw);
        if (!row || row.projectId !== id || typeof row.id !== 'string' ||
            !Array.isArray(row.messages) || !row.messages.length || !row.route ||
            !row.messages.every(m => ['assistant','user'].includes(m?.role) && typeof m.content === 'string') ||
            typeof row.answer !== 'string') throw new Error('Unexpected local model record. Sending is disabled for this project.');
        items.push(recover(row));
      }
      history.set(id,items);
    }
    return history.get(id);
  }
  async function persist(id,items) {
    await context.workspaceState.update(key(id),structuredClone(items));
    history.set(id,items);
  }
  async function document(text,title) {
    if (documents.size >= 12) throw new Error('Close an existing model preview first.');
    const uri = vscode.Uri.from({scheme:'ucli-model',path:'/' + title + '-' + randomUUID().slice(0,8) + '.txt'});
    documents.set(uri.toString(),text);
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      await ui.showTextDocument(doc,{preview:false,viewColumn:vscode.ViewColumn.Beside});
    } catch (error) {
      documents.delete(uri.toString());
      throw error;
    }
  }

  function conversationMessages(conversationId) {
    const id = project()?.id;
    if (!id || !vscode.workspace.isTrusted || vscode.env.remoteName) return [];
    try {
      return rows(id).filter(run => (run.conversationId || '') === (conversationId || ''))
        .slice(0,6).reverse().map(run => ({
          id:run.id,model:display(run.route) + ' · ' + run.route.name,prompt:run.messages.at(-1).content,
          answer:run.answer,state:run.state,note:note(run),events:events(run),
          ...(active?.run===run && active.waiting && run.state==='running'?{waiting:true}:{})
        }));
    } catch { return []; } // status() exposes invalid storage and disables sending.
  }

  function status() {
    const id = project()?.id;
    const route = routes.current(id), own = id && active?.projectId === id;
    const busy = !!own;
    const enabled = !!route && routes.allowed(id,route.provider) && routes.providers.usable(id,route) && vscode.workspace.isTrusted && !vscode.env.remoteName &&
      !active && !choosing && !editingHistory && !routes.waits.until(id,route);
    const label = route ? display(route) + ' · ' + route.name : 'Choose model…';
    let detail = routes.detail(id,own ? active.route : route);
    if (active) detail = own ? (active.run?.state || 'Reviewing request') + ' · ' + detail :
      'Another project is using the model slot.';
    else if (choosing) detail = 'Finish choosing a model or connection to send.';
    else if (!vscode.workspace.isTrusted || vscode.env.remoteName) detail = 'Use a trusted local folder to enable requests.';
    let latest;
    if (id && vscode.workspace.isTrusted && !vscode.env.remoteName) {
      try {
        const result = rows(id).find(r => r.state === 'finished');
        if (result?.conversationId) latest = {id:result.id,state:result.state,answer:result.answer,
          model:result.route.name,conversationId:result.conversationId};
      } catch (error) { return {label,detail:error.message,busy,enabled:false}; }
    }
    const selector=routes.selector(!disposed && vscode.workspace.isTrusted && !vscode.env.remoteName ? id : undefined,
      active || choosing || editingHistory);
    return {label,detail,busy,enabled,latest,selector};
  }

  function assertCurrent(task) {
    ensure(task.projectId);
    if (task !== active || task.controller.signal.aborted) throw new Error('Request stopped before sending.');
    if (routes.current(task.projectId) !== task.pin) throw new Error('Model selection changed. Review the current settings and send again.');
  }

  async function confirm(task, messages, info, duplicate) {
    const content = transcript(messages);
    const header = [project().path, describe(task.route) + ' · ' + provenance(task.route),task.restrictions,
      task.route !== task.pin ? 'This prompt only. The next request uses ' + describe(task.pin) + '.' : '',
      ...(pinned(task.route) ? routes.providers.review(task.route,capacity.reason(task.route)) : [ollama.endpoint + ' · Ollama ' + info.version + ' · cloud disabled',
      'Digest ' + task.route.digest,
      'Text only. No tools, account, automatic retry or paid fallback.',
      info.context ? 'Serving context ' + info.context + ' tokens. Input may truncate.' : 'Serving context unknown. Input may truncate.']),
      'UCLI retains up to ' + maxTurns + ' attempts per project, including prompts and replies.',
      task.parent ? 'Resume native thread ' + task.parent.sessionId + ' after turn ' + task.parent.turnId +
        '. Codex reuses its prior context.' : messages.length > 1 ? 'Follow-up includes exactly the previous prompt and answer.' : 'New turn. UCLI attaches only this draft.',
      duplicate ? 'This prompt was already submitted. Sending again starts a separate attempt.' : ''
    ].filter(Boolean).join('\n');
    const long = content.length > 1200;
    if (long) {
      await document(header + '\n\n' + content,'Review-request');
      assertCurrent(task);
      // Keep the document scrollable while confirmation is pending.
      const choice = await ui.showInformationMessage('Read the full request in the Review-request tab before continuing.',
        'Continue to confirmation','Cancel');
      if (choice !== 'Continue to confirmation') return false;
    }
    assertCurrent(task);
    const action = task.route.provider === 'anthropic' ? 'Send paid request' : duplicate ? 'Send again' : 'Send once';
    const adjust = 'Adjust once…';
    const canAdjust = !pinned(task.route) && task.route === task.pin;
    const answer = await ui.showWarningMessage('Send to ' + display(task.route) + '?',{
      modal:true,detail:header + '\n\n' + (long ? 'The exact messages are in the Review-request tab.' : content)
    }, action,...(canAdjust ? [adjust] : []));
    return canAdjust && answer === adjust ? 'adjust' : answer === action;
  }

  async function execute(task, messages, info, conversationId, parentId) {
    const {projectId, route, controller} = task;
    const run = task.run = {id:randomUUID(),projectId,route,conversationId,parentId,messages,
      restrictions:task.restrictions,version:info.version,at:iso(),state:'preparing',answer:''};
    const retained = rows(projectId).slice();
    if (retained.length >= maxTurns) {
      const index = retained.findLastIndex(r => r.state !== 'unknown' || r.reviewed);
      if (index < 0) throw new Error('Review an uncertain attempt before starting another.');
      retained.splice(index,1);
    }
    const list = [run,...retained];
    // A trailing checkpoint can already be writing when a turn ends. Queue
    // writes so a stale stream snapshot can never replace the final receipt.
    let checkpointTimer, pending = Promise.resolve(), warned = false;
    const save = () => {
      clearTimeout(checkpointTimer);
      checkpointTimer = undefined;
      const written = pending.then(()=>persist(projectId,list));
      pending = written.catch(()=>{});
      return written;
    };
    task.checkpoint=save;
    await save();
    let dispatched = false, renderTimer, waitingTimer, release;
    try {
      assertCurrent(task);
      // Prepare the view for an explicit Show stream without opening a pane.
      output.clear();
      output.appendLine(project().name + ' · ' + display(route) + ' · ' + describe(route) + ' · ' + run.id);
      refresh();
      const beforeSend = async metadata => {
        assertCurrent(task);
        if (route.provider==='codex') {
          // This observation comes from the current native connection, never the saved preset.
          release=capacity.reserve({...route,checkedAt:task.observation?.checkedAt});
        }
        Object.assign(run,metadata);
        run.state = 'dispatching';
        run.dispatchIntentAt = iso();
        await save();
        assertCurrent(task);
        refresh();
        dispatched = true;
        run.dispatchedAt = iso();
      };
      const started = async metadata => {
        Object.assign(run,metadata);
        run.acceptedAt = iso();
        if (controller.signal.aborted) throw new Error('Stop requested.');
        run.state = 'accepted';
        await save();
        if (!disposed) refresh();
      };
      let lastCheckpoint = Date.now(), lastRender = 0, bytes = 0;
      const render = () => {
        clearTimeout(renderTimer);
        renderTimer = undefined;
        if (disposed || active !== task || project()?.id !== projectId) return;
        lastRender = Date.now();
        refreshStream();
      };
      const changed = async immediate => {
        // Silence is a view hint only. A quiet provider can still be working.
        task.waiting=false;
        clearTimeout(waitingTimer);
        if (run.answer) waitingTimer=setTimeout(()=>{
          if (active!==task || controller.signal.aborted || run.state!=='running') return;
          task.waiting=true;
          render();
        },10000);
        // Deliver a trailing refresh even if this is the last chunk before a
        // long wait. Completed turns and project switches cannot repaint it.
        const wait = 500 - (Date.now() - lastRender);
        if (wait <= 0 || immediate) render();
        else if (!renderTimer) renderTimer = setTimeout(render,wait);
        const untilSave = 1000 - (Date.now() - lastCheckpoint);
        if (immediate || untilSave <= 0) {
          lastCheckpoint = Date.now();
          await save();
        } else if (!checkpointTimer) {
          checkpointTimer = setTimeout(()=>{
            lastCheckpoint = Date.now();
            void save().catch(()=>{
              if (disposed || warned) return;
              warned = true;
              void ui.showWarningMessage('A progress checkpoint failed. Recent activity may be lost on restart.');
            });
          },untilSave);
        }
      };
      const onActivity = async kind => {
        if (controller.signal.aborted) throw new Error('Stop requested.');
        const first = !run.activity?.length;
        if (!record(run,kind)) return;
        run.state = 'running';
        await changed(first);
      };
      const onContent = async content => {
        if (controller.signal.aborted) throw new Error('Stop requested.');
        if (typeof content !== 'string') throw new Error('Unexpected model reply.');
        const firstText = !bytes && content.length > 0;
        if (!run.acceptedAt) run.acceptedAt = iso();
        if (firstText) run.firstTextAt = iso();
        run.state = 'running';
        bytes += Buffer.byteLength(content);
        if (bytes > maxAnswer) throw new Error('The answer exceeded the 192 KiB storage limit.');
        run.answer += content;
        output.append(content);
        await changed(firstText);
      };
      if (pinned(route)) {
        run.metrics = await routes.providers.send(projectId,route,{
          signal:controller.signal,parent:task.parent,messages,
          bindControls:controls=>{ task.controls=controls; },
          text:providerText(messages),
          beforeSend,started,checkActive:()=>assertCurrent(task),onContent,onActivity,
          observe:info=>{ task.observation=info; }
        });
      } else {
        const fresh = await routes.verify(projectId,route,controller.signal);
        if (fresh.version !== info.version || fresh.context !== info.context)
          throw new Error('Ollama changed after confirmation. Check the connection and review again.');
        await beforeSend({});
        assertCurrent(task);
        run.metrics = await ollama.stream(route,messages,controller.signal,onContent);
      }
      run.metrics = metrics(run.metrics);
      run.state = route.provider==='codex' && run.metrics?.outcome ? run.metrics.outcome : 'finished';
    } catch (error) {
      run.state = dispatched ? 'unknown' : 'not sent';
      run.cause = controller.signal.aborted ? 'cancel' : failure(error);
    } finally {
      clearTimeout(waitingTimer);
      clearTimeout(renderTimer);
      clearTimeout(checkpointTimer);
      try { release?.(); }
      catch { if (!disposed) void ui.showWarningMessage('The Codex reservation could not be released. Check account usage before continuing.'); }
    }
    run.note = note(run);
    run.endedAt = iso();
    await save();
    if (!disposed && route.provider === 'codex' && project()?.id === projectId) {
      // A preflight reading stops being a capacity estimate once a turn leaves.
      const observation = dispatched || !task.observation ?
        {checkedAt:Date.now(),usage:'Quota unknown · check account usage again'} : task.observation;
      try {
        await routes.record(projectId,route,observation);
        if (!parentId && !dispatched && observation.blocked) task.limited = routes.current(projectId);
      } catch {
        void ui.showWarningMessage('UCLI could not update the cached usage. Check this account again.');
      }
    }
    if (!disposed) {
      if (dispatched) output.appendLine('\n\n' + run.state + ' · ' + run.note);
      if (run.state !== 'finished' && !task.limited) void ui.showWarningMessage('UCLI model · ' + run.state + '. ' + run.note);
    }
  }

  async function send(request,parent,resumeThread=false) {
    let task,handedOff=false,settled=false;
    const abort=()=>{ if (task && active===task) interrupt(task); };
    const finish=()=>{
      if (settled) return;
      settled=true;
      request.signal?.removeEventListener('abort',abort);
      if (task && active===task) { active=undefined; if (!disposed) refresh(); }
      request.onSettled?.({handedOff,state:task?.run?.state||'not sent'});
    };
    try {
      if (request.signal?.aborted) throw new Error('Request stopped before sending.');
      await begin(request,parent,resumeThread,{
        start(value){ task=value; request.signal?.addEventListener('abort',abort,{once:true}); },
        handOff(){ handedOff=true; },finish
      });
    } finally { if (!handedOff) finish(); }
  }

  async function begin({text,projectId,conversationId,onFinish},parent,resumeThread,lifecycle) {
    ensure(projectId);
    requireIdle();
    if (typeof text !== 'string' || !text.trim()) throw new Error('Enter a prompt to review.');
    const route = routes.current(projectId);
    routes.requireAllowed(projectId,route?.provider);
    if (!route || !routes.providers.usable(projectId,route)) throw new Error('Reconnect or choose a model first.');
    if (routes.waits.until(projectId,route)) throw new Error('This account is paused. End the wait in the model picker to review a send.');
    const messages = [];
    if (parent) {
      if (!rows(projectId).includes(parent) || parent.state !== 'finished' || !parent.answer)
        throw new Error('Reopen the finished attempt first.');
      if (parent.route.provider !== route.provider || parent.route.name !== route.name || parent.route.digest !== route.digest)
        throw new Error('Select the original provider, model and account before following up.');
      if (resumeThread && (route.provider !== 'codex' || !parent.sessionId || !parent.turnId ||
          parent.route.profile.home !== route.profile.home || parent.route.profile.signature !== route.profile.signature))
        throw new Error('Resume requires the original Codex application, profile and confirmed turn.');
      if (!resumeThread) messages.push(parent.messages.at(-1),{role:'assistant',content:parent.answer});
    }
    messages.push({role:'user',content:text});
    if (messages.reduce((n,m) => n + Buffer.byteLength(m.content),0) > maxInput)
      throw new Error('Limit the combined messages to 96 KiB. Start fresh or shorten the draft.');
    const matches = rows(projectId).filter(r => r.messages.at(-1).content === text && r.state !== 'not sent');
    if (matches.some(r => r.state === 'unknown' && !r.reviewed))
      throw new Error('This prompt has an uncertain attempt. Open Model Attempts to review it first.');
    if (route.provider==='codex') {
      const reason=capacity.reason(route);
      if (reason && reason!==STALE) throw new Error(reason);
    }
    if (typeof conversationId !== 'string') conversationId = '';
    const task = active = {projectId,pin:route,route,restrictions:routes.restrictions(projectId,route),
      parent:resumeThread ? parent : undefined,controller:new AbortController()};
    lifecycle.start(task);
    refresh();
    let info = pinned(route) ? {version:route.version} : await routes.verify(projectId,route,task.controller.signal);
    assertCurrent(task);
    let approved = await confirm(task,messages,info,matches.length > 0);
    if (approved === 'adjust') {
      assertCurrent(task);
      const once = await routes.adjustOnce(route,info,()=>assertCurrent(task));
      if (!once) return;
      task.route = once;
      refresh();
      info = await routes.verify(projectId,once,task.controller.signal);
      assertCurrent(task);
      approved = await confirm(task,messages,info,matches.length > 0);
    }
    if (approved !== true) return;
    assertCurrent(task);
    lifecycle.handOff();
    void execute(task,messages,info,conversationId,parent?.id)
      .then(()=>{
        if(!disposed&&task.run?.state==='finished'&&project()?.id===projectId)
          onFinish?.(task.run.answer);
      })
      .catch(() => {
        if (!disposed) void ui.showErrorMessage('Local attempt could not be retained. Check Output before retrying.');
      }).finally(() => {
        lifecycle.finish();
        if (task.limited && !disposed && project()?.id === projectId) void offerAlternatives(task);
      });
  }

  async function offerAlternatives({projectId,limited}) {
    try {
      await routes.limit(projectId,limited,editRoute);
    } catch (error) {
      if (!disposed) void ui.showWarningMessage(error.message);
    }
  }

  function control(task,run,kind) {
    return reviewControl({task,run,kind,ui,check:assertCurrent,refresh});
  }

  async function stop() {
    const target = active;
    if (!target) return void ui.showInformationMessage('No model request is active in this window.');
    if (target.projectId !== project()?.id) throw new Error('Switch back to the originating project to stop this attempt.');
    const canInterrupt=available(target,target.run);
    const confirmed = await ui.showWarningMessage('Stop this model request?',{modal:true,
      detail:[target.route.name,target.run?.id || 'Review in progress','Closing the connection cannot confirm that provider work stopped.',
        canInterrupt?'Review an interrupt to ask Codex to stop and keep listening for the result.':''].filter(Boolean).join('\n')},
      'Stop listening',...(canInterrupt?['Review interrupt…']:[]));
    if (confirmed==='Review interrupt…' && canInterrupt) return control(target,target.run,'interrupt');
    if (confirmed !== 'Stop listening' || target !== active || project()?.id !== target.projectId) return;
    interrupt(target);
  }

  function interrupt(target) {
    if (target.run && ['preparing','dispatching','accepted','running'].includes(target.run.state)) {
      target.run.state = 'stop requested';
      target.run.stopRequestedAt = iso();
    }
    target.controller.abort();
    // A non-modal review notification can remain in the notification center.
    // Invalidate its task before making the slot available to the next prompt.
    if (!target.run) active = undefined;
    refresh();
  }

  async function checkOutcome(id,run) {
    const pin=routes.current(id);
    const path=project().path;
    const check=()=>{
      ensure(id);
      routes.requireAllowed(id,'codex');
      if (project().path!==path || routes.current(id)!==pin || !rows(id).includes(run) || !canRead(run))
        throw Error('Reopen the original project and attempt to check this outcome.');
    };
    const result=await routes.providers.outcome(id,run,pin,providerText(run.messages),check);
    if (!result) return;
    check();
    const detail=[run.sessionId+' · '+run.turnId,
      'The latest native turn matches your original prompt. Stored history cannot confirm server activity or the model used for this turn.',
      result.status==='inProgress'?'Wait and check again before repeating this request.':
        'Your local result stays unknown. Review it separately before repeating this request.'];
    const action='Preview native answer';
    const choice=await ui.showInformationMessage('Codex history reports '+(result.status==='inProgress'?'in progress':result.status),
      {modal:true,detail:detail.join('\n\n')},...(result.answer?[action]:[]));
    if (choice===action && result.answer) {
      check();
      await document(['Codex history · separate from the retained partial reply',run.id,run.turnId,result.answer].join('\n\n'),'Native-answer');
    }
  }

  async function attempts(resumeOnly=false,attemptId) {
    const id = project()?.id;
    ensure(id);
    const canResume = r => r.state === 'finished' && r.answer && r.route.provider === 'codex' && r.sessionId && r.turnId;
    const items = resumeOnly ? rows(id).filter(canResume) : rows(id);
    if (!items.length) return void ui.showInformationMessage(resumeOnly ? 'No completed UCLI Codex turns to resume here.' : 'No model attempts in this project yet.');
    const picked = attemptId ? {run:items.find(r=>r.id===attemptId)} : await ui.showQuickPick(items.map(run => ({
      label:literal(run.messages.at(-1).content.slice(0,100)),run,
      description:run.state + (run.reviewed ? ' · reviewed' : '') + ' · ' + display(run.route) + ' · ' + run.route.name,
      detail:run.at + ' · ' + run.id
    })), {title:'Model attempts · ' + project().name,matchOnDescription:true,matchOnDetail:true,
      placeHolder:'Search by prompt, time, model, status or attempt ID'});
    if (!picked) return;
    const run = picked.run;
    if (!run) throw new Error('That model attempt is no longer available in this project.');
    ensure(id);
    const actions = [{label:'Open transcript',description:quota(run),do:'open'}];
    if (active?.run === run) actions.unshift({label:'Show stream',do:'stream'},{label:'Stop listening…',do:'stop'});
    const controllable=available(active,run);
    if (controllable) actions.unshift(
      {label:'Steer this turn…',description:'Review an instruction for this active Codex turn only',do:'steer'},
      {label:'Request interruption…',description:'Keep listening for the final Codex status',do:'interrupt'});
    if (run.state === 'finished' && run.answer) actions.push({label:'Follow up…',description:'Include this prompt and answer only',do:'follow'});
    if (!active && (run.state!=='unknown'||run.reviewed))
      actions.push({label:'Start fresh from prompt…',description:'Review only the last prompt on your current route',do:'fresh'});
    if (canResume(run)) actions.push({label:'Resume exact Codex thread…',description:run.sessionId,do:'resume'});
    if (!active && canRead(run) && routes.allowed(id,'codex'))
      actions.push({label:'Check Codex outcome…',description:'Read native history without resuming or resending',do:'outcome'});
    if (run.state === 'unknown' && !run.reviewed)
      actions.push({label:'Review uncertain outcome…',description:'No automatic resubmission',do:'review'});
    else if (!active) actions.push({label:'Delete retained attempt…',do:'delete'});
    const choice = resumeOnly ? {do:'resume'} : await ui.showQuickPick(actions,{title:run.state + ' · ' + describe(run.route),
      placeHolder:controllable ? 'Review an action for this Codex turn · '+run.turnId :
        active?.run === run ? 'Live steering unavailable · stop listening or wait to follow up' :
        note(run)});
    if (!choice) return;
    ensure(id);
    if (choice.do === 'open') return document([
      project().path,run.id + ' · ' + run.at,run.state + ' · ' + note(run),
      describe(run.route)+' · '+provenance(run.route),run.restrictions || 'Original project permissions were not recorded.',
      pinned(run.route) ? accountTag(run.route) : run.route.digest,
      display(run.route) + ' · ' + run.version,run.sessionId || '',run.turnId || '',
      events(run).join('\n'),
      transcript(run.messages), 'Model' + (run.state === 'finished' ? '' : ' · partial'),run.answer
    ].join('\n\n'),'Model-attempt');
    if (choice.do==='steer' || choice.do==='interrupt') {
      if (!controllable || active?.run!==run) throw Error('This Codex turn is no longer active.');
      return control(active,run,choice.do);
    }
    if (choice.do === 'stream' || choice.do === 'stop') {
      if (active?.run !== run) throw new Error('That attempt is no longer running.');
      if (choice.do === 'stream') return output.show(true);
      return stop();
    }
    if (choice.do === 'fresh') {
      if (!rows(id).includes(run) || (run.state==='unknown'&&!run.reviewed))
        throw new Error('Review the retained attempt first.');
      return send({text:run.messages.at(-1).content,projectId:id,conversationId:run.conversationId});
    }
    if (choice.do === 'follow' || choice.do === 'resume') {
      const exact = choice.do === 'resume';
      const text = await ui.showInputBox({title:'Follow up with ' + run.route.name,
        prompt:exact ? 'Use full native context · ' + run.sessionId : 'Review the previous prompt, answer and new message together before sending.'});
      if (text) return send({text,projectId:id,conversationId:run.conversationId},run,exact);
      return;
    }
    requireIdle();
    if (!rows(id).includes(run)) throw new Error('Reopen the attempt.');
    editingHistory = true;
    try {
      if (choice.do==='outcome') {
        refresh();
        return await checkOutcome(id,run);
      }
      const review = choice.do === 'review';
      const action = review ? 'Mark reviewed' : 'Delete';
      const yes = await ui.showWarningMessage(review ? 'Acknowledge the unknown outcome?' : 'Delete this local record?', {
        modal:true,detail:run.id + '\n' + (review ? 'Check local activity first. A future send could repeat this request.' :
          'Other follow-ups, open documents and the current Output view may still contain copies.')
      },action);
      if (yes !== action) return;
      ensure(id);
      const current = rows(id);
      const next = review ? current.map(r => r === run ? {...r,reviewed:iso()} : r) : current.filter(r => r !== run);
      await persist(id,next);
      refresh();
    } finally { editingHistory = false; if (!disposed) refresh(); }
  }

  function overview(){
    const id=project()?.id;
    ensure(id);
    const route=routes.current(id);
    return {provider:route?display(route):null,busy:active?.projectId===id,
      canReview:status().enabled,
      attempts:rows(id).map(({id,state,at,route})=>({id,state,at,provider:display(route)}))};
  }
  function connectionStatus(){
    const summary=routes.connectionStatus();
    if (active?.projectId===project()?.id && available(active,active?.run)) {
      const codex=summary.providers.find(p=>p.id==='codex');
      codex.capabilities.steering=true;
    }
    return summary;
  }
  function attemptStatus(){
    const id=project()?.id;
    ensure(id);
    const snapshot=attemptSnapshot(rows(id),active?.run,status().enabled?routes.current(id):null);
    return {...snapshot,busy:!!active,reviewing:active?.projectId===id&&!active.run};
  }
  return {overview,editPin:(field,token)=>editRoute(id=>routes.editPin(id,field,token)),
    pick:()=>editRoute(routes.pick),connections:()=>editRoute(routes.connections),plan:()=>editRoute(routes.planner),
    connectionStatus,attemptStatus,diagnostics:()=>editRoute(routes.diagnostics),
    attempts,attempt:id=>attempts(false,id),resume:()=>attempts(true),send,stop,status,messages:conversationMessages};
}

module.exports = {createModels};
