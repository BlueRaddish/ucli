# UCLI 0.5.0 development preview

This build puts work from phases 2–10 in the editor. The Windows integration, provider and device checks are pending. The [roadmap](ide-roadmap.md) keeps those boxes open.

## Open the preview

From a checkout with the portable Windows editor already prepared, run `python tools/ide.py preview --roadmap`. This builds the extension and opens an extension-development window with separate user data and extensions. Its saved prompts and settings start separately from the installed profile. Use `python tools/ide.py launch` to return to the installed version.

| Windows keys | Action |
| --- | --- |
| Ctrl+Alt+Shift+U | Workspace, including the attention summary |
| Ctrl+Alt+Shift+T | All tools, grouped by purpose |
| Ctrl+Alt+Shift+V | Voice |
| Ctrl+Alt+Shift+F | Search saved local prompts |
| Ctrl+Alt+Shift+I | Jump to the next visible unread item |

## Continue work

Choose **External Sessions → Add session files**. Select up to 12 cly snapshots in JSON or native Codex or Claude Code JSONL exports. Review the filenames, size and project before indexing. Only sessions that name the active project folder are listed. The index is held in memory for this window. Use stable exports up to 16 MiB each and 32 MiB total. Unsupported records, tool payloads and unbound snapshots are excluded. User and assistant text may still contain secrets.

**Search Session History** searches saved prompts and selected sources by text, date, folder, agent and session ID. Pick a match to jump into a conversation, read a native transcript, inspect metadata or prepare an editable excerpt. A matching live Claude terminal can be shown when the original session and project IDs match uniquely. Confirm the effective account there. UCLI never restarts an exported process or guesses a native account. Clearing the external index leaves already open documents and reviewed handoffs intact.

## Work with the assistant, models and workflows

- [Assistant](ide-assistant.md) groups reminders, questions, notes, briefings and tracked activity. **Background Reminder Watch** is an optional 24-hour desktop worker. It records deadlines for later review while the computer is awake. It starts only after review. There is no login startup or hosted scheduler.
- [Choose Model and Preset](ide-models.md) uses a trusted local Ollama server that reports cloud access disabled. **Enter** and **Save prompt** save locally. **Review & send** requests confirmation. Agent renders the most recent six matching attempts. Open **Attempts** for follow-up, retained results and unknown outcomes. Native launcher detection cannot verify subscription access. The original Go model implementation stays separate.
- [Workflow Board](ide-workflows.md) supports independent tasks, prerequisites, worktrees, reviewed shell commands, evidence and manual handoffs. Use the original agent terminal for approvals.
- **Publish Note to PARA** uses a local `~/bin/para-write` installation, its validator, Bash and a mounted vault. Choose an ordinary Assistant note and the owning project README. Review the prepared Markdown and unique Inbox destination before publishing. Reopening that note revision checks Drive without resubmission. If the outcome is uncertain, resolve the destination manually. Private reply notes are excluded. Avoid concurrent publication from separate windows.

## Inspect, dictate and transfer

**Pick Element from HTML Snapshot** opens a static representation of a project HTML file up to 1 MiB. Click a node, inspect its structural selector and text, remove anything sensitive, then append it to the draft. Up to 3,500 nodes and 32 levels are rendered. Scripts, network loads and form values are disabled. A snapshot cannot access a signed-in browser, live styles, console or changing state.

**Voice** uses Windows PowerShell and the installed Windows speech recognizer, default input and speaking voice. Click **Start dictation** or hold Space for at least 300 ms with the Voice page background focused. Double-tap Space for continuous capture and triple-tap Space to review saved takes. Escape cancels. A triple tap of Ctrl+Win while Agent has focus requests Voice if the system passes the chord through. The extension installs no global hook. Avoid conflicting desktop hotkeys. Hiding Voice or losing window focus stops recording. A maximum take lasts five minutes. Saved takes last until the tab closes. **Promptify** asks for a reviewed rewrite or clarifying questions from the selected local model. Compare, apply, revert or discard before appending. Model attempts retain any text submitted for rewriting.

**SSH and Port Forwarding** uses the system OpenSSH client with your existing SSH configuration. Review the command line and confirm keys in the terminal. A tunnel binds a local loopback port to remote loopback. Check the terminal before opening the preview. An open process cannot establish that the tunnel is healthy. **Disconnect** disposes only the selected terminal. Remote files, account pairing and remote workers are separate backlog items.

**Import or Export Draft** creates a new plain-text JSON file. Review each transfer. The offline browser and Android companion open one file at a time and export a new reply or revision. Inside the IDE, review the claimed source and target and append to the existing draft. Source identity is unverified. Recent import IDs are retained per project. The files are private and unencrypted. Keep sensitive material out of them.

## Optional local CLI additions

Enable local control in one trusted window first. Keep its session descriptor private. The endpoint is tied to that window. Replace IDs in these examples with values from `list`.

```powershell
node ide/extension/ucli-ide.js events PANE_ID
node ide/extension/ucli-ide.js watch PANE_ID
node ide/extension/ucli-ide.js output PANE_ID
node ide/extension/ucli-ide.js draft AGENT_ID unique_request_001 "Review the latest result"
```

**events** returns retained event IDs, state, time and project/pane IDs. **watch** polls for changes every 1.5 seconds until closure or interruption. **output** requires a separate confirmation of the exact tracked shell output. **draft** accepts up to 2 KiB, requires a one-use request ID of 12–96 letters, digits, underscores or hyphens, and asks for approval in the editor. It appends to the active project's Agent draft without submission. CLI arguments may appear in process listings or shell history. Omit secrets. No shell input or provider send is exposed.

## Combined acceptance pass for later

1. Build, run the Node suites, then run the private Windows editor harness. Repeat switch, restore, stale target and cancelled command cases with the new commands visible in narrow, light and dark layouts.
2. Use synthetic exports, same-name projects and a deliberately mismatched session. Verify drafts and reviewed output cannot cross projects, stale IDs or cancelled approvals. Test reminder snooze, quiet hours, watch expiry, restart and receipt reconciliation with a disposable workspace.
3. With a local test server, check catalog and digest changes, duplicate confirmation, partial replies, disconnect, restart and explicit follow-up. Keep live provider and billing checks separate until authorized.
4. Exercise workflow failure, evidence and retry, dirty worktree protection, inert HTML with embedded scripts, a local SSH test host, microphone gestures, interrupted speech, and offline phone handoff cancellation. Use a test vault for any publication checks.
5. Review the remaining gaps in the roadmap before promoting any item. An archive or successful compile alone does not demonstrate runtime behavior.
