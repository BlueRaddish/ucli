# UCLI IDE model routes

These development routes operate independently of the older Go CLI. Synthetic tests cover protocol behavior. No live account or inference result has been verified.

## Choose a connection

Open Agent and use **Choose model**. Select a provider, choose a model, and review the effective route next to the draft. **Save prompt** stays local. A request leaves the editor only after its own confirmation. Changing a setting never submits an existing draft. The provider can consume subscription limits or apply overages according to the selected account.

Above the prompt, **Provider**, **Account**, **Model**, **Effort** and **Permissions** show the project settings. Click a value to change it. The full model picker still hosts presets, budgets and connection setup. The controls lock during requests. A one-time override applies only to the reviewed request.

**Account** can switch between saved Codex profiles while keeping the current model and effort. Review the destination profile and approve a fresh check. A missing model, unsupported effort, changed identity, changed executable or reported limit leaves the current selection intact. Claude Code cannot confirm a catalog in advance, so use the full picker to review its connection. Ollama has no account and the direct API holds one key per project in the current window.

| Route | What to select | What UCLI checks |
| --- | --- | --- |
| Codex | A trusted native binary, signed-in ChatGPT profile, reported model ID and effort | Native profile fingerprint, reported model catalog, usage when available, working folder and read-only policy |
| Claude Code | A trusted native binary, signed-in Claude subscription profile, exact model ID and requested effort | Native login type, plan, configuration directory and reported model during the run. Model access and effort support are unverified before dispatch. |
| Ollama | Installed local weights | Local-only status, digest and completion support |
| Anthropic API | A separate API key and model from the API catalog | Key fingerprint, model ID and response identity. API charges apply. |

For native routes, select the executable itself (on Windows, `codex.exe` or `claude.exe`). Use the default profile folder or select an existing, separately signed-in `CODEX_HOME` or `CLAUDE_CONFIG_DIR`. Do not select a wrapper, a repository file or an untrusted binary. Create a new preset per project for each account you want to return to. To switch accounts, choose a different profile or apply its saved preset. **Check account and usage** rechecks the active profile. Sourcing an account from a profile is explicit. No fallback changes accounts or providers.

Confirming a connection runs the selected application and may contact its provider. UCLI verifies the executable digest again before launch. Re-select it after upgrading. Labels, profile paths, fingerprints, model choices and attempt text are retained locally. Native credentials remain with the client. Account fingerprints are derived from reported login details and plan, including workspace name or organization where available. They are change detectors, not cryptographic proof of account identity. The clients can also maintain independent logs or sessions. Use a dedicated profile without unrelated integrations. A trusted native program and its managed configuration retain normal host privileges.

**Change effort** keeps the selected native model and account. **Change model** retains a compatible effort. When an effort is unavailable, select a replacement or cancel to keep the previous pin. Both controls check that the selected account and client version still match. Use a new connection to accept a different account or version.

### Check capabilities and recover a connection

Open **Model connections → Provider capabilities**. The opening screen reads existing observations only. The first screen separates application discovery, version, account status and the last check. Select a provider for a detailed capability report. A filename match cannot establish a working application or a signed-in account. Even a successful catalog check cannot guarantee a future response.

**Refresh catalog only** checks available models without repinning the project or sending a prompt. Review the local endpoint or confirm the selected Codex or direct API connection. Under Ollama, select a row and choose **Check local model** to confirm the exact weights, text support, effort choices and reported context. If a local check fails, earlier results are labelled with their original time. A new account check discards the previous account's results. Claude Code model names remain manual.

| Provider | Integrated requests | Catalog and recovery |
| --- | --- | --- |
| Codex | Read-only subscription text and checked thread resume | Inspect returned model IDs and effort choices. Reconnect after a binary change. |
| Claude Code | Restricted subscription text | The app version can be known even if login failed. Verify subscription login separately. Enter the exact model ID. |
| Ollama | Local text only | Refresh installed models. Select a tag to check text support, effort and context. |
| Anthropic API | Paid text only | Enter a key for this window and approve a separate catalog check. |
| Antigravity | Independent terminal only | Check launcher filenames. Use the native client for account, model, usage, steering and cancellation. |
| Meta Muse Code | Unverified | Filename discovery only. No approved connection, model execution or session controls. |

**Browse cached catalog** shows entries returned in this project and window. Choose a row for its last reported details. The view makes no network request. A missing effort list for a local tag means the model still needs inspection. Use the model picker to verify and pin a route. Cached catalog rows expire on window close or when replaced by a new check. Persisted pins are labelled separately from current observations.

**Connect or reconnect** reopens provider selection. For native login, choose **Open native launch picker** where available and sign in yourself through the chosen application. Return here to select the matching native executable and profile. UCLI does not automate login or infer account access from the launch. A failed credential check leaves the app version visible if the application reported one first.

**Project model permissions** in the model picker restricts integrated account checks and model requests independently of saved presets. Choose all reviewed routes, subscriptions and local models, or local Ollama only. Selecting either restriction clears the project's in-memory paid API key. An excluded pin remains visible but cannot submit. This restriction grants no tools, changes no native account and does not govern terminals launched independently. Subscription overages may still apply. Every send needs its own confirmation.

### Defaults, project presets and one-prompt changes

Open the model button beside the draft and choose **Review current settings**. It shows where the model, effort and supported output cap came from. For example, changing only the cap keeps the model and effort attributed to the named preset. The review before sending shows the effective settings, current project permissions and fixed tool restrictions. The attempt transcript retains those details even after a project setting changes.

- **Save personal defaults** stores only the selected Ollama effort and output cap in the local editor profile. To reuse them in another project, choose installed weights first, then **Use personal defaults**. You can choose settings manually instead. With a local selection already pinned, choose **Apply personal defaults** to check compatibility and review the change. **Forget personal defaults** removes the shared preference and leaves existing pins and presets intact.
- **Save as project preset** records the selected provider, model, account binding where applicable, effort and budget. **Use** checks the preset before replacing the project selection. If the saved permission setting differs, the picker shows the difference. Current project permissions always govern access. Tools are fixed by the provider integration. A preset cannot enable tools or relax project policy. Older presets remain usable with the current restrictions.
- **Adjust once** in the Ollama send review lets you choose an advertised effort and output limit for this prompt. Models without effort options skip that question. Review the effective values and choose **Send once** to submit. Canceling either picker or the final review leaves the original draft and settings in place. Follow-ups use the project's current pin and need a new confirmation.

Personal preferences never select a provider, account or model. Switching to the paid API from another provider requires a separate output cap choice. For local models, a reported context smaller than a proposed cap blocks that cap. The available space for input still depends on the prompt and server. If the weights or supported effort change, reselect compatible settings before sending.

### Compare saved quotas

Save a preset for each account, then choose **Compare saved quotas** in the model picker. The comparison uses only the current project's saved observations. It never starts a client, contacts a provider or submits a prompt. For a fresh reading, explicitly select the desired preset and approve its connection check, or use **Check account and usage** on the current account.

Codex alternatives appear in order of remaining percentage in their most restrictive reported window. The picker shows when usage was checked and the reported reset time. Presets with the same account fingerprint share one reading across models and profiles. UCLI uses the newest observation and lists at most one eligible preset per account. Percentages do not predict comparable message counts across plans. Activity since a check may have used more quota.

Readings expire after five minutes or when a reported reset passes. A reset requires a new check. Unknown readings, missing reset times, reached limits, Claude Code, local capacity and separately billed API keys stay visible but cannot be recommended. Older presets need a new check to supply structured quota data.

Choose a **Review** row to inspect the account, profile and settings. **Pin account** changes only the project selection. A current pin requires the same provider, model and effort and keeps its token limit. Use the regular model picker to change those settings. Sending still requires separate confirmation and a new account check. Subscription overages can apply.

Windows sharing the same local UCLI storage directory reserve one active turn per Codex account. A second window can still work on a different account. The comparison and planner treat the entire reserved pool as unavailable. Every release invalidates older readings, including aliases in other projects. A dead owner requires a fresh check. A reused or inaccessible process ID conservatively keeps the reservation. Other editor profiles, independent clients and remote machines remain outside this guard. A released reservation does not prove that remote work stopped.

If Codex reports a limit before dispatch, UCLI keeps the draft, marks the attempt **not sent** and updates the saved quota reading. The warning shows the reported usage, including reset times when available. For a new request, choose **Compare saved quotas**, **Wait for reset**, **Verify another account** or **Choose local preset** when available. The account check preserves the model and effort and requires fresh capacity. A local fallback checks the exact installed weights, text support, effort and output limit before changing the project selection. Confirm a new send separately. Follow-ups and native resumes remain bound to their original account. No request is queued or replayed. Once a request leaves, its earlier reading no longer counts as spare capacity. Check usage again before recommending that account.

**Wait for reset** appears in the picker and quota comparison after a fresh Codex check reports an exhausted window with a reset time. The pause lasts until the last exhausted window resets. It applies across presets for the same account in this project, survives restart and leaves other accounts available. **End account wait** releases it early. No provider is polled. The reset time is a reminder to check usage again. The editor never queues a send.

### Plan model and effort

1. Save one or more project presets. Choose **Plan model and effort** and select a quick answer, explanation or code review. These tasks prefer low, medium and high effort respectively.
2. Select a local output cap. Lower preset limits stay in effect. You can explicitly allow Codex subscriptions with no enforceable output cap and possible overages. Direct paid APIs, unverified subscription capacity and paused accounts stay excluded. The planner only considers read-only text routes.
3. Keep your current effort or let the planner suggest a compatible value. It uses the last recorded effort options. If the model has a thinking toggle, quick tasks prefer off and other tasks prefer on. Otherwise the saved setting remains available. Incompatible pins appear with a reason. Unknown quality, latency and hardware capacity stay unmeasured.
4. Review the alternatives. Exact effort matches rank first, followed by compatible toggles and saved settings. For a given match, local is preferred, then greater remaining subscription percentage. The current pin and earlier reset break ties. A shared account's remaining percentage is never added across presets. Choose **Verify and pin** to check the selected route again before changing it. A changed digest, expired reading, unavailable model or incompatible effort stops the change. The source of the selection appears beside the draft.

Choose **This task needs tools** to see why integrated text routes cannot run the task. UCLI leaves the current pin alone. Open a native agent terminal for work that requires tools. In the text route review, **Quality preference** lets you favor a model you trust when effort fits equally well. The preference lasts for that plan only. It does not measure quality, bypass project restrictions or override a lower preset cap.

The ordinary ranking is offline. **Ask a local model** appears when there are multiple eligible options and a compatible local model. Choose a pinned Ollama model and type a short task description. Review the exact request before **Ask locally once**. Only that description and anonymous option details go to the local service. The extension adds no draft, account names, preset names or files. The request is limited to 2 KiB, up to six options, 32 requested output tokens and 45 seconds. The local service could retain its own logs.

The adviser can return only one listed letter. Invalid text, tool calls, changed weights and ambiguous cloud status cannot pin a route. A valid choice still requires a separate review, verification and pin action. No answer starts a new prompt. Use **Cancel** in the progress notification to stop listening. The latest adviser receipt stores status, time, local model, output cap and reported usage separately from conversation attempts. An interrupted request stays uncertain, and a future advice request warns about that outcome.

### Codex

The [Codex app server](https://developers.openai.com/codex/app-server/) runs over private stdio. UCLI requests a separate working directory per project and profile, read-only sandboxing, no shell or web search, and no approvals. It declines server requests for tool access and rejects detected active MCP servers, enabled plugins and endpoint overrides. It sends no automatic repository attachments. Confirm that the profile's own instructions are appropriate for the task. The [protocol definitions](https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol/schema/typescript/v2) determine the supported model, usage, thread and account fields.

For an exact continuation, open a completed Codex attempt and choose **Resume exact Codex thread**. The recorded executable, selected profile, account, model, project-specific working directory, thread ID and most recent completed turn must match. Any mismatch stops before the new prompt is submitted. **Follow up** instead creates a fresh request with a reviewed prompt and answer pair. Imported history does not authorize resumption.

### Claude Code

This route requires [Claude Code](https://code.claude.com/docs/en/cli-reference) 2.1.268 or newer in the 2.x series and an identifiable [subscription profile](https://code.claude.com/docs/en/authentication). It asks for restricted mode, disabled built-in tools, strict MCP settings, no slash commands and one turn. UCLI requests no native session persistence. A fresh follow-up passes the reviewed prior messages as text. Access to an exact model and requested effort depends on the provider. If the CLI reports an unexpected model or tools after submission, the outcome remains uncertain.

### Anthropic API

The separate paid route uses an explicitly entered key held only in memory for this project and window. The catalog request goes to [Anthropic](https://platform.claude.com/docs/en/api/models/list) after approval. Each generation requires **Send paid request**. The extension sends a text-only [streaming message](https://platform.claude.com/docs/en/build-with-claude/streaming) to `api.anthropic.com`. Charges depend on the selected model and actual usage. The token limit bounds requested output, not total cost. Use **Forget API key** to remove access in the current project or close the window. Deleting the key from UCLI does not revoke it at Anthropic.

Cancelling a replacement connection keeps the previous key available. The new key becomes active only after selecting a model and saving that selection. Stopping during the catalog check before a turn prevents the message from being submitted.

## Local Ollama setup

Use your own trusted Ollama installation on the same machine as the extension host. The fixed endpoint is `http://127.0.0.1:11434`. Use a server configured with [cloud features disabled](https://docs.ollama.com/faq) and an installed local text model. If needed, set `OLLAMA_NO_CLOUD=1` on the service and restart it yourself. UCLI does not start Ollama, fetch weights, read credentials or change server settings.

The route requires a trusted, local editor workspace. **Connections → Check Ollama** requests the [server version](https://docs.ollama.com/api-reference/get-version), the server's [cloud status endpoint](https://github.com/ollama/ollama/blob/main/server/routes.go) and [installed tags](https://docs.ollama.com/api/tags). No metadata checks run on startup. A missing or incompatible status response blocks the route. An available tag alone does not prove that a model can answer.

Ollama must explicitly report `cloud.disabled` as true. This check relies on a trusted server at the specified address. A loopback transport cannot certify the server's identity or prevent a separate process from replacing the service. The extension supplies no redirects, authentication, tools, web actions, remote fallback, sign-in or paid API connection.

### Select and send locally

1. Choose a model in Agent. Pick an installed tag to inspect its [completion support](https://docs.ollama.com/api-reference/show-model-details). Names, byte sizes and full model digests come from the local service. The picker excludes cloud markers, remote entries and incomplete metadata.
2. Set effort where Ollama advertises [supported values](https://docs.ollama.com/capabilities/thinking). The model default omits the parameter. Choose a maximum generation budget of 512, 2048, 4096 or 8192 tokens. The default is 2048. Effort and token budget are independent. Changing the model preserves compatible choices.
3. Optionally save up to 16 presets per project. The local recommendation compares at most eight candidates in increasing order of installed size and keeps the requested effort. Review the exclusions and accept a new pin explicitly. Size gives no speed or quality guarantee.
4. Review the draft. **Save prompt** is still local. An ordinary model send includes only the text currently submitted, including any attachments inserted as text. A long request opens a read-only review document before confirmation. Review the full content, destination and settings, then choose **Send once**. The extension rechecks version, local status, tag, digest and capabilities before dispatch. Changing weights requires selecting the model again.
5. Read the reply in Agent or **Output → UCLI · Model output**. The [chat stream](https://docs.ollama.com/api/chat) accepts assistant text only. The extension omits separate thinking fields and never executes tool calls. Reported token counts appear in the retained attempt. The server can truncate input, and a length-limited response may be incomplete.

Only one model action can be in progress per editor window. Finish the picker before sending. The selection stays locked throughout request review and streaming. For a follow-up, open the project's attempts, select a finished answer, and choose **Follow up**. The review includes the selected attempt's final user message, its answer and your new question. The original model and digest must still match. Previous turns beyond that pair are omitted. Native Codex resume is a separate action.

## Retention, interruption and recovery

- Prompt and reply text are saved in local editor workspace state. Limit input to 96 KiB across all messages. The answer limit is 192 KiB. Up to 16 records are retained per project. The oldest eligible record is removed on a new attempt. Unknown outcomes remain protected until reviewed.
- Agent can show the last six matching attempts. A draft gets an identifier at first send and keeps that identifier when saved as a conversation. The attempts picker also searches by prompt prefix, time, model, status or ID. Deleting a record leaves other follow-ups, open documents and editor Output logs intact. Avoid secrets.
- The extension records dispatch intent before the HTTP request and checkpoints partial answers while data arrives. Closing the window may lose recent uncheckpointed chunks. An interrupted attempt after dispatch becomes **unknown**. The extension never resubmits automatically.
- If Codex acknowledged a turn before the stream was lost, select the unknown attempt and choose **Check Codex outcome**. Approve the original client and profile to read its history. The client may contact its provider. UCLI rechecks the account and checks the working folder, thread, latest turn and exact prompt. The lookup sends no prompt or control. A different account, an advanced thread or incomplete history requires a manual check in Codex.
- The native status is a historical report. It cannot establish current server activity or the model used for a particular turn. A single final text reply matching the saved prefix can open in a separate read-only preview. The lookup never replaces your partial answer, marks the attempt reviewed or enables resume. If the client reports work in progress, wait and check again.
- **Stop listening** cancels a pending review or disconnects the selected stream. A disconnected stream gives no proof of server cancellation. The request also has a ten-minute deadline. Inspect the provider and the retained transcript before marking an uncertain result reviewed. A matching new prompt then requires an explicit duplicate confirmation. For routes without active controls, wait for completion to follow up or start a separate reviewed request after the active stream closes.
- For an active UCLI Codex turn, open **Attempts** and select the running request. **Steer this turn** reviews a separate instruction up to 16 KiB. Confirm the account, model, thread and exact instruction. The client can act on it during the current turn and may retain it. The local timeline records only control status, so an ordinary follow-up includes the original prompt and reply only. **Resume exact Codex thread** uses the provider's full session.
- **Request interruption** targets only that active Codex turn. Keep listening for its final status. An acknowledged interrupt can still be followed by a completed answer. If control delivery is uncertain, UCLI disables further controls on that turn and never retries. Check the native client. These actions depend on client support. The adapter has offline protocol tests only. The local control API exposes availability and cannot send steering instructions.

### Attempt actions and status

Open a specific attempt to inspect its route, timestamps and transcript. **Start fresh from prompt** offers the last prompt on the current route without earlier context. The normal preview and duplicate checks apply. **Follow up** uses the previous pair on a matching route. **Resume exact Codex thread** requires the original confirmed thread and native turn.

A saved dispatch intention precedes a request. Native acknowledgement can arrive before any visible text. Such an attempt shows **accepted** until the response starts. After ten seconds without new text or visible activity in a partial reply, Agent shows **waiting**. The listener and stop control stay active. The next chunk or final status clears the indicator. Codex can explicitly confirm a **failed** or **interrupted** turn when the turn ID, thread and account match. Losing a stream, closing the editor or requesting a stop without confirmation leaves the outcome **unknown**. A stop before dispatch is **not sent**.

The version 1 control API exposes read-only **connections** and **attempts** snapshots for the selected trusted project. Connections report the project restriction, preset count, selection source, effort, output limit, provider capabilities and sanitized check metadata. Attempts report opaque IDs, timestamps, states, token counts and applicable review, follow-up, resume and stop controls. These snapshots omit prompts, replies, model names, paths, account labels, fingerprints, raw errors and provider session IDs. Reading a snapshot initiates no provider check.

## Native launcher availability

The separate launcher check requires a trusted local workspace and explicit confirmation. It looks for candidate filenames `codex`, `claude`, `agy` and `muse` in up to 128 absolute PATH directories, including Windows launcher suffixes. Relative entries, direct UNC paths and directories lexically inside open workspaces are skipped. Mounted drives and linked directories can still participate. Results are transient and show the check time, match count, up to eight paths and a count of skipped entries.

A match is a candidate. The check never executes a file, reads a launcher body, resolves a link target, queries a provider or examines credentials. The terminal's aliases, environment, script policy and search order can differ. Version support, sign-in, account and billing status all remain unverified. The optional launch action opens the normal agent picker for another user decision. It never executes a discovered filename. Runtimes without a UCLI launch command need a separate capability review.

## Offline verification

Run `node --test ide/tests/models*.test.js` for synthetic protocol, usage, quota comparison, account switching, identity, exact resume, SSE, startup and cancellation checks. The native binaries, live account bindings, working directories, provider-side permissions, billing, model availability and real response support require separate checks against authorized installations.

The lifecycle tests drive the extension entry point with a disposable HTTP server on an ephemeral loopback port, in-memory editor storage and simulated Codex and Claude child processes. They exercise confirmation, binding checks, streaming, first-text checkpoints, follow-up context, exact Codex resume, stopped streams, lost responses and review before resubmission. Recreating the model service exercises restoration from saved state. These checks never read live provider profiles.

The direct API lifecycle test uses simulated HTTPS responses and synthetic credentials. It checks explicit paid approval, cancellation during a catalog check, key replacement and key loss on restart. No paid request leaves the test process.

## Editor integration

`python tools/ide.py check` runs VSCodium on an isolated desktop with disposable projects. The test driver checks that both the picker and send path use the same loaded local adapter. It redirects that adapter in the test process to a temporary loopback server. The driver uses a separate copy of the adapter with only the port changed. Neither that copy nor the test driver ships in the extension.

The editor selects a synthetic model and effort, saves and reapplies personal settings and a project preset, declines a request, adjusts a single prompt, confirms two turns and stops a third stream. The follow-up must use the original preset limit. The server verifies the exact messages and the client disconnect. A fresh process must retain the partial text as uncertain and issue no further requests. This verifies the editor and transport. Live inference, quota accuracy, adviser quality and provider-side cancellation remain unverified.
