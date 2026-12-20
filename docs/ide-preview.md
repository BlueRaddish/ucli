# UCLI 0.20.0 development preview

This build puts work from phases 2–10 in the editor. Windows editor checks use disposable projects. Live account, voice hardware and physical device acceptance remain open. The [roadmap](ide-roadmap.md) keeps those boxes open.

To try the new model controls, open **Model connections → Provider capabilities** and choose **Refresh catalog only** for an eligible connection. The selection and draft stay in place. For an interrupted Codex stream, use **Attempts → Check Codex outcome** to inspect the last recorded turn without sending anything again.

## Open the preview

From a checkout with the portable Windows editor already prepared, run `python tools/ide.py preview --roadmap`. This builds the extension and opens an extension-development window with separate user data and extensions. Its saved prompts and settings start separately from the installed profile. Use `python tools/ide.py launch` to return to the installed version.

| Windows keys | Action |
| --- | --- |
| Ctrl+Alt+Shift+U | Workspace, including the attention summary |
| Ctrl+Alt+Shift+T | All tools, grouped by purpose |
| Ctrl+Alt+Shift+V | Voice |
| Ctrl+Alt+Shift+F | Search saved local prompts |
| Ctrl+Alt+Shift+I | Jump to the next visible unread item |

## Find the owner of a task

Choose **Claude Code with team activity** when opening a native agent terminal. Open **Native Team Activity** to compare reported tasks, the last observed owner change and pending requests. **Previous request** lets you inspect the tool and field names after a member stops. The original terminal remains the place to review and decide.

## Check a result

While an answer streams, expand **Activity** to inspect its progress. You can scroll back, continue drafting and copy a code block or the visible answer. A stopped reply stays marked as uncertain if cancellation was never confirmed.

On a saved briefing, choose **Offline digest** to read short excerpts grouped by source. Choose **Rank by topic** to find relevant entries using the local BM25 model. Select a citation to highlight the original saved line. Review the digest before appending it to your Agent draft. A full briefing and its digest share one delivery receipt.

## Review settings and replies

Use the five controls beside your draft to choose a provider, account, model, effort and project permissions. During a supported Codex turn, **Attempts** offers reviewed steering and interruption. For quota checks, reservations across windows and fallback review, see [model routes](ide-models.md).

Select a local model in Agent, then open the picker again to save compatible personal defaults or name a project preset. **Adjust once** changes effort and output limit for one local request. Review the effective sources in the final confirmation. A follow-up uses the active project selection.

For [optional paid voice](ide-voice.md#optional-paid-realtime-voice), select **Spoken conversation** in Voice. Review the connection before entering a key. Each live microphone turn needs its own approval. Cancel returns to local input. The live API is unverified.

In Voice, choose **Agent question** before recording. Review the question, actor, session and turn before saving a private reply. The message stays in local Notes and the question stays unread. Return to the original client to send it.

**Publish Note to PARA** offers an Inbox note or a worklog under the selected project. Review the exact path and text. A repeated request for that source revision verifies the original destination.

## Continue work

Use [Claude Code with team activity](ide-native.md) for an opt-in native event view. Open **Native Team Activity** or **Review Native Permissions**. Check the exact request, assignment and account in Claude Code. UCLI cannot approve from an event snapshot.

Choose **External Sessions → Add session files**. Select up to 12 cly snapshots in JSON or native Codex or Claude Code JSONL exports. Review the filenames, size and project before indexing. Only sessions that name the active project folder are listed. The index is held in memory for this window. Use stable exports up to 16 MiB each and 32 MiB total. Unsupported records, tool payloads and unbound snapshots are excluded. User and assistant text may still contain secrets.

**Search Session History** searches saved prompts and selected sources by text, date, folder, agent and session ID. Combine filters such as `agent:Codex project:"Field notes" date:2026-10-03 text:"review the patch"`. Pick a match to jump into a conversation, read a native transcript, inspect metadata or prepare an editable excerpt. A matching live Claude terminal can be shown when the original session and project IDs match uniquely. Confirm the effective account there. UCLI never restarts an exported process or guesses a native account. Clearing the external index leaves already open documents and reviewed handoffs intact.

## Work with the assistant, models and workflows

- [Assistant](ide-assistant.md) groups reminders, questions, notes, briefings and tracked activity. **Background Reminder Watch** is an optional 24-hour desktop worker. It records deadlines for later review while the computer is awake. It starts only after review. There is no login startup or hosted scheduler.
- [Choose Model and Preset](ide-models.md) offers Codex with ChatGPT, Claude Code, local Ollama and a separate paid Anthropic API route. **Enter** and **Save prompt** save locally. Choose **Review & send** to inspect the exact request. Check **Output → UCLI · Model output** for progress. **Provider Capabilities** shows application discovery, account checks, version and restrictions separately. Unsupported providers remain unavailable. **Plan** previews a model and effort. **Attempts** shows retained responses and uncertain outcomes. Use **Review** on a response to work with that exact attempt. Resume checks the exact last recorded Codex turn. A disconnected client may leave work running remotely. The original Go model implementation stays separate.
- [Workflow Board](ide-workflows.md) supports independent tasks, prerequisites, worktrees, reviewed shell commands, evidence and manual handoffs. Use the original agent terminal for approvals.
- **Publish Note to PARA** uses a local `~/bin/para-write` installation, its validator, Bash and a mounted vault. Choose an ordinary Assistant note and the owning project README. Review the prepared Markdown and unique Inbox destination before publishing. Reopening that note revision checks Drive without resubmission. If the outcome is uncertain, resolve the destination manually. Private reply notes are excluded. Avoid concurrent publication from separate windows.

## Review a desktop tool

Choose **Desktop Tools → Register a tool**. Pick an open project file and a read-only action. Diagnostics returns cached counts. Saved file details returns size and modification time. JavaScript syntax checks use the standard local Node.js installation with `--check` on stdin. Files ending in .mjs use ES module syntax. The .js and .cjs checks assume CommonJS. No script runs. A syntax result covers parsing only.

Registration lasts ten minutes at most. Each run requires confirmation. An open local control session can list tool IDs and request a run. It receives only the approved result. Changes during review invalidate the request. **Stop and Revoke Desktop Tools** cancels pending operations and removes all registrations. Desktop Tools keeps the latest 50 review decisions in memory for this window. A result ready for the caller does not prove the program received it. Revoking cannot withdraw an already shared result.

For an offline desktop request, run `node ide/extension/desktopRequest.js request ask.json PROJECT_ID diagnostics src/app.js` from the checkout. Use the target project ID from **list** and a project-relative filename with forward slashes. Supported operations are diagnostics, metadata and syntax. Transfer the request privately. In **Desktop Tools**, register the open file for that operation. Choose **Review a waiting request**, verify the request, inspect the current file version and approve saving a separate response if appropriate. A request expires after 15 minutes. A reserved request will not run again in that workspace. Use `node ide/extension/desktopRequest.js status ask.json` while waiting or add the response filename to inspect the returned copy. Files are unencrypted and do not authenticate the sender. The status is local to the files you supply.

Use [Search memory](ide-memory.md) under Notes for scoped content search and excerpt review. In Schedules, inspect a saved job, its time zone and manual receipts, and review missed occurrences. Model summaries require a separate review. For a reusable multi-step handoff, choose **Delivery plan** on the Workflow Board, supply the required brief, connect named outputs and check the plan.

## Inspect, dictate and transfer

**Pick Element from HTML Snapshot** opens a static representation of a project HTML file up to 1 MiB. Click a node, inspect its structural selector and text, remove anything sensitive, then append it to the draft. Up to 3,500 nodes and 32 levels are rendered. Scripts, network loads and form values are disabled. A snapshot cannot access a signed-in browser, live styles, console or changing state.

**Open Isolated Browser** opens a separate Work or Personal Edge or Chrome profile per project. Use a full HTTP(S) URL. UCLI leaves your regular browser data alone. The browser pane shows an inert image, up to 65 controls and headings, and recent console errors. Select **Add to draft** to preview and append an element. The normal Web tab remains the interactive browser. Use a test site first. Page text, console output, screenshots and URLs may contain secrets.

The browser runs headlessly with a private debugging pipe. UCLI restricts document navigation to the original origin. The site may still make network requests or submit information. Closing the pane stops the owned browser and retains its local profile. Refresh after page changes. Actions consume the capture, expire after two minutes, and require individual confirmation. A dispatched action does not prove that a site accepted a change.

[Voice](ide-voice.md) offers local whole-recording recognition, input selection, WAV import, vocabulary and optional Ctrl+Win gestures. Hold for 300 ms, double-tap for continuous recording or triple-tap to open Voice. In assistant mode a triple tap toggles capture. Global gestures require separate consent. Review the destination and any Promptify request before sending. Spoken conversation also offers **Live phrase** for one locally captioned question on the default Windows input. Approve each model turn separately.

For an offline prompt, select **Promptify → Clarify locally**. Review your answers alongside the original and revert if needed. A saved briefing or an eligible unread paired update can also open a separate one-time speech confirmation. Quiet hours and mute still apply.

The optional [Android recorder](../companion/README.md) is a separate offline development app. Recording starts manually. Review and export a WAV. The recorder has no network permission. Transfer it manually for **Import WAV**, or select **Devices → Receive one WAV** and invite one approved tab for two minutes. Select the export on that tab, approve the upload and return to Devices to review local transcription. The worker keeps one clip in memory until collected, discarded or expired.

[Paired Devices](ide-devices.md) uses a user-started loopback service for sharing selected updates, reviewing replies and scheduling local reminders. The service expires after 24 hours. **Identity and settings** offers optional labels from existing GitHub accounts and local preference file transfer. The tested build lacks a Settings Sync store. Account labels never grant access. Testing on a phone requires a separately secured forward. The [optional Devices APK](../companion/README.md) uses the same private forward. The separate offline APK uses file transfers.

[SSH and Port Forwarding](ide-remote.md) uses the system OpenSSH client with a direct host on port 22 and SSH profiles disabled. Save destinations by project. Review host keys in the interactive shell. Return to the same agent terminal, read a text snapshot over SFTP or open a browser preview. The private listener closes with that preview tab. Terminal presence alone cannot verify connectivity. Choose **Inspect worker** to review an independently provisioned host worker. Real host verification and remote editing remain open.

**Import or Export Draft** creates a new plain-text JSON file. Use **Return a reply or revision** for linked changes. **Compare incoming version** opens both sides before you decide what to keep. Review each transfer. The offline browser and Android companion open one file at a time and export a new reply or revision. Inside the IDE, review the claimed source and target and append to the existing draft. Source identity is unverified. Recent import IDs are retained per project. The files are private and unencrypted. Keep sensitive material out of them.

## Optional local CLI additions

Enable local control in one trusted window first. Keep its session descriptor private. The endpoint is tied to that window. Replace IDs in these examples with values from `list`.

```powershell
node ide/extension/ucli-ide.js complete
node ide/extension/ucli-ide.js capabilities
node ide/extension/ucli-ide.js workspaces
node ide/extension/ucli-ide.js complete review a
node ide/extension/ucli-ide.js review connections PROJECT_ID
node ide/extension/ucli-ide.js tools
node ide/extension/ucli-ide.js tool REGISTRATION_ID
node ide/extension/ucli-ide.js overview PROJECT_ID
node ide/extension/ucli-ide.js connections PROJECT_ID
node ide/extension/ucli-ide.js attempts PROJECT_ID
node ide/extension/ucli-ide.js sessions PROJECT_ID
node ide/extension/ucli-ide.js attention PROJECT_ID
node ide/extension/ucli-ide.js workflows PROJECT_ID
node ide/extension/ucli-ide.js page BROWSER_ID
node ide/extension/ucli-ide.js click BROWSER_ID SNAPSHOT_ID 2
node ide/extension/ucli-ide.js fill BROWSER_ID SNAPSHOT_ID 1 "Search term"
node ide/extension/ucli-ide.js navigate BROWSER_ID SNAPSHOT_ID "http://localhost:3000/next"
node ide/extension/ucli-ide.js events PANE_ID
node ide/extension/ucli-ide.js watch PANE_ID
node ide/extension/ucli-ide.js output PANE_ID
node ide/extension/ucli-ide.js draft AGENT_ID unique_request_001 "Review the latest result"
```

**workspaces** lists open projects and the active project ID. **review** asks to open a named screen for that active project. Select **Open review** in the editor to dispatch it. The receipt confirms dispatch only. Later decisions stay local. A script cannot supply a command, confirm a prompt or retrieve the picker selection.

**capabilities** returns the local API version, operation names and approval requirements. **complete** prints names matching an optional prefix offline. **overview** requires the active project ID and reports counts, provider and attempt states, plus workflow steps and dependencies. It omits account IDs, prompts, answers and notes.

**page** requests a one-time copy of the visible capture. The returned id identifies the snapshot and element indexes start at zero. Refresh and request a new snapshot before each further action. Local control cannot read your ordinary browser tabs.

The status commands require the currently selected project. **connections** and **attempts** return policy, provider and run states. **sessions** lists owned terminal IDs and availability. **attention** and **workflows** return summary metadata and references to review. These commands cannot start a model request.

**events** returns retained event IDs, state, time and project/pane IDs. **watch** polls for changes every 1.5 seconds until closure or interruption. **output** requires a separate confirmation of the exact tracked shell output. **draft** accepts up to 2 KiB, requires a one-use request ID of 12–96 letters, digits, underscores or hyphens, and asks for approval in the editor. It appends to the active project's Agent draft without submission. CLI arguments may appear in process listings or shell history. Omit secrets. No shell input or provider send is exposed.

## Repeatable acceptance checks

1. Build, run the Node suites, then run the private Windows editor harness. Repeat switch, restore, stale target and cancelled command cases with the new commands visible in narrow, light and dark layouts.
2. Use synthetic exports, same-name projects and a deliberately mismatched session. Verify drafts and reviewed output cannot cross projects, stale IDs or cancelled approvals. Test reminder snooze, quiet hours, watch expiry, restart and receipt reconciliation with a disposable workspace.
3. With a local test server, check catalog and digest changes, duplicate confirmation, partial replies, disconnect, restart and explicit follow-up. Keep live provider and billing checks separate until authorized.
4. Exercise workflow failure, evidence and retry, dirty worktree protection, inert HTML with embedded scripts, a local SSH test host, microphone gestures, interrupted speech, and offline phone handoff cancellation. Use a test vault for any publication checks.
5. Review the remaining gaps in the roadmap before promoting any item. An archive or successful compile alone does not demonstrate runtime behavior.
