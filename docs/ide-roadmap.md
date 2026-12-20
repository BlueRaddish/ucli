# UCLI — what to build next

December 20, 2026 · Proposed build order · Windows first

**Project and attention milestone** — Leave two projects open. While you edit one, an agent in the other asks a question. See which agent needs you, jump to its exact terminal, inspect the change, then return to your draft. No new model connection is required.

This is the combined backlog for UCLI, RaddishHub, ParaDesk, Murmur, cly and msesh. **Read top to bottom for priority.** Ranks are recommendations. Check a box only after the behavior works in UCLI. To trim the plan, strike out a row or mark it “later.” The stable C-numbers link the original [cmux choices and sources](cmux-feature-candidates.md) to this list. The first two builds cover project activity and returning to work. Unchecked items remain open.

| Build order | What you get | Why here |
| --- | --- | --- |
| [01–08](#1-find-the-agent-that-needs-you) | Project switcher, live agent activity and inbox | Make the existing panes useful together. |
| [09–16](#2-return-to-work) | Saved layouts, restart recovery and history | Keep the right project and session across interruptions. |
| [17–24](#3-put-the-assistant-on-watch) | Reminders, quiet mode, approvals and a work overview | Reuse the same events for the personal assistant. |
| [25–35](#4-send-a-real-prompt) | Manual model selector, connected chat and run controls | Prove one complete route before adding automatic decisions. |
| [36–42](#5-choose-models-and-accounts-automatically) | Usage, account switching and automatic routing | Base choices on verified accounts and real usage. |
| [43–50](#6-coordinate-parallel-work) | Worktrees, agent teams and reusable workflows | Build on safe control of one task. |
| [51–56](#7-work-with-web-pages-and-desktop-tools) | Browser context, web actions and scoped tools | Limit actions to a chosen target and permission. |
| [57–66](#8-dictate-and-talk-to-the-assistant) | Local dictation, triple tap, Promptify and spoken replies | Give voice the same drafts and exact alert targets as the IDE. |
| [67–74](#9-manage-memory-and-recurring-work) | Notes, checklists, schedules and digests | Reuse task history, model selection and delivery. |
| [75–84](#10-keep-working-away-from-the-pc) | SSH, remote execution, phone controls and Android | Keep work running independently of the desktop. |

**Shortcuts through the plan.** Local dictation can start as soon as drafts have a stable destination. Notes and checklists can start once project switching works. Neither needs automatic routing. The old UCLI model integration stays deferred. Ranks 25–42 describe a fresh integration.

## Already available

- [x] Launch a dedicated VSCodium/Code-OSS build with an isolated profile and a repeatable Windows setup.
- [x] Open real folders and files, edit and save code, and use native tabs, syntax highlighting, search, Explorer, Git diffs and the command palette.
- [x] Open a ChatGPT/Claude-style Agent pane beside code. Attach selected source, save local prompts and recover unsent drafts after a restart.
- [x] Find saved conversations and agent terminals in the sidebar. Open a shell or explicitly launch a native agent, inspect the terminal and open Git changes or output files.
- [x] Browse HTTP(S) sites and localhost with native navigation. Open CLI, Agent and Web together, reuse live panes and recreate closed panes.

**0.4.0 limits.** Save prompt stores text locally. That version does not send a draft to a model. Tracked shell commands report exit codes. A native turn ending leaves the outcome for review. See [verification](ide-verification.md) and [licensing](../LICENSING.md).

## Development preview · 0.20.0

See the [preview guide](ide-preview.md). The table separates local implementations from remaining work. An unchecked rank may include working parts that still need an end-to-end check.

| Phase | Available for the combined pass | Still open |
| --- | --- | --- |
| 2 | Selected cly and native exports, transcript search, live terminal lookup, reviewed draft and output, event watch | Live validation of exact Codex resume, broader native adapters |
| 3 | Assistant, per-event Windows cues, bound reply notes, reminders, resource sample and optional 24-hour watch | Native reply delivery, Windows banner and speaker acceptance, account verification, child process attribution |
| 4 | Five prompt controls, Codex, Claude Code, Ollama and paid Anthropic API selectors, reviewed sends, waiting indicator, history, Codex resume, steering, interrupt requests and read-only outcome checks | Actual account and provider verification, live sends and provider action availability |
| 5 | Capability reports and reviewed catalog refresh, project presets, personal Ollama defaults and one-prompt overrides, quota-aware planning, local reservations across windows, reset waits and reviewed Codex or Ollama fallback | Live quota and fallback validation, additional providers |
| 6 | Git worktrees, named inputs and outputs, visual connections, parallel review terminals, evidence gates, retry and native task owner updates | Cross-launch native reconciliation and unattended execution |
| 7 | Isolated Work and Personal profiles, page and console capture, element picker, one-use web actions and reviewed desktop tools | Wider tool support and review with signed-in test sites |
| 8 | Windows dictation, optional global Ctrl+Win gestures, device choice, WAV import, live phrase captions, guided offline Promptify, reviewed briefing speech and separate paid Realtime controls | Hardware verification, live Realtime service, continuous duplex and phone microphone behavior |
| 9 | Local schedules, time zones and missed runs, selected sources, saved briefings, cited offline digests in saved order or ranked by topic, delivery checks, Markdown excerpts and PARA publication | Remote scheduling, cross-host claims and external delivery recovery |
| 10 | SSH terminals, port forwarding, file transfers, identity labels, paired schedule requests, local and standalone workers, offline, paired and recorder development APKs, paired upgrade and silent count alerts | Live worker on a second host, push notifications, release signing and physical device checks |

**Local acceptance scope.** Rank 04 covers native Claude Code hooks with a disposable profile and a local Messages responder. The client reported the start, permission request and end of the same turn. Rank 44 covers a native subagent, its task, acknowledged owner update and permission observation. Ownership applies only to the last update observed in this window. Rank 75 covers file copies and agent terminals under one host, including authenticated shell reconnection without task replay. Rank 83 covers the reviewed desktop, paired, silent and Voice routes while devices are connected. The paired app can show a silent Android count during sync. Background push remains open.

Rank 64 covers Windows alert and reply synthesis, quiet mode, interruptions and replay prevention. The test redirected output to memory and verified speech by dictation. Speaker hardware remains unverified. Rank 73 covers selected sources, a local BM25 relevance model, exact citations, coverage and reviewed draft delivery. Generative summaries still need provider verification. Rank 76 includes a reviewed browser preview through authenticated Windows OpenSSH. A loopback server and temporary identities verified file reads, forwarding and tab cleanup. Separate-host operation remains open. Rank 38 covers project presets with fixed tool permissions and compatible personal defaults and overrides for local Ollama. A preset cannot override project permissions. Rank 60 covers a captured editor selection, an Agent draft, a local take, reviewed assistant actions and a private reply to one question. The editor does not type into other apps. Rank 33 covers the versioned local control operations and approved review screens. Model sends and native approval decisions require local interaction. History uses selected exports. Private reply notes retain an exact source and turn. Confirm and send in the original terminal. Connection checks cover application discovery and empty test profiles. Account entitlement and real inference remain unverified. Resource sampling covers direct processes. The watch stays on the local PC and records due reminders for up to 24 hours. Workflow execution uses reviewed terminal steps and explicit handoffs. File transfers use versioned text and patch files, with manual conflict resolution. Offline dictation uses the Windows recognizer. Guided Promptify asks about goals, constraints and assumptions locally. A project worklog was written once using the canonical PARA helper and verified from a second process. The publishing module ran with a separate verification profile and simulated editor prompts. Recovery from missing coverage was tested locally. The separate Android recorder exports local WAV files. In Devices you can invite one paired tab to transfer a reviewed export to Voice. Desktop tools are read-only and bound to one open file. A portable request needs manual transfer and fresh review. Standalone worker tests use independent local processes and a local SFTP subsystem. Schedule claims cover one local workspace. Phone controls were exercised at mobile widths over loopback with the Android emulator and Chromium. Physical audio, live account operations, remote deployment and phone hardware require separate verification.

## 1. Find the agent that needs you

**0.3.0 scope.** Open Projects and Inbox in the UCLI sidebar. Project identity follows the local folder. Native editor tabs stay open across switches. The CLI targets existing workspace roots and creates CLI, Agent and Web panes. Tracked commands supply live output and exit codes. Agent work links reported edits to their files and Git diffs. Claude Code [team and permission observations](ide-native.md) are available by explicit launch, with synthetic event delivery tested. Rank 04 remains open for a live native turn.

- [x] **01 · Give each workspace and pane a stable ID** (C06). Let the IDE and a local CLI list, create, inspect and focus a specific target. Reject stale IDs even if another pane now occupies the same spot.
- [x] **02 · Switch whole projects from a vertical sidebar** (C01). Group files, shells, chats and previews under a named project. Switching back restores the selected pane and draft.
- [x] **03 · Identify similar checkouts** (C02). Show folder, branch, linked PR, local ports and latest alert when known. Two branches of the same repo must be easy to distinguish.
- [x] **04 · Follow native agent events** (C05). Start with one supported CLI. Capture session, turn, time and source for running, input needed and turn ended. Show unknown when evidence is missing.
- [x] **05 · Inspect live work** (C07). Open a task to see its goal, current step, streamed output, timestamped logs and progress supplied by the tool. Keep the composer responsive during long output.
- [x] **06 · Flag the right pane** (C03). Mark waiting agents, failures and ready results on both pane and project. Count unread events once and leave keyboard focus where it is.
- [x] **07 · Jump from one durable inbox** (C04). Keep blockers, questions and results across restart. Next unread opens the exact source. A closed target offers history or recovery without launching a duplicate.
- [x] **08 · Review the result in context.** From the run, open the relevant file and line, diff, test output or artifact. Return to the same run and scroll position. Label missing evidence explicitly.

**Try it** — Run two agents with similar names in different checkouts. Trigger one question twice. Expect one alert, the correct destination, the relevant diff and an intact draft in the other project.

## 2. Return to work

**0.4.0 scope.** Use Ctrl+Alt+Shift+U to save or review a layout. Reopen the same editor workspace to recover up to nine flat groups. Live panes can be reused where they are. Disconnected terminals require an explicit choice to start empty shells. Commands require separate review. Web stores the original loopback path or public origin. Ctrl+Alt+Shift+F searches saved UCLI prompts only. Rank 14 stays open for native history and filtering.

- [x] **09 · Recover a workspace after restart** (C09). Restore open files, selected views, splits, folders, drafts and safe browser locations. Mark disconnected terminals and offer reconnect or relaunch separately.
- [x] **10 · Save a pane preset or a whole layout** (C08). Save “build and preview” or “two reviewers and a diff.” Keep each pane's directory and options attached to it when reordered. Reopening a layout must avoid duplicate jobs.
- [x] **11 · Launch project commands** (C11). Offer named test, build, dev server and agent actions. Show the working directory and command before trusting project-supplied actions.
- [x] **12 · Navigate without a mouse** (C12). Switch projects, cycle agents and browser tabs, jump to unread work and go back. Keep native shortcuts, terminal text selection and visible focus.
- [x] **13 · Observe external sessions safely.** Discover opted-in cly or native sessions with their owner, folder and last activity. Offer only verified actions and mark read-only sessions clearly.
- [x] **14 · Search across conversation history** (C23). Preview what will be indexed. Filter local prompts and supported native histories by project, agent, date or text. Open the matching transcript with its origin.
- [ ] **15 · Resume an exact native conversation** (C10). Verify provider, account, folder and native session ID. Show what context carries over. If resume is unsupported, offer a reviewed handoff or a fresh session.
- [x] **16 · Control the selected pane from scripts** (C06). Add a permission-checked input action, output snapshots and an event subscription to the local API. Require a specific live target and prevent replayed writes.

**Try it** — Restart with two projects and a half-written prompt. Recover the layout, find an old answer, then resume only the chosen native session. Count new processes and submissions to catch duplicates.

**0.20.0 local control.** Rank 16 covers reviewed Agent draft input, tracked terminal output and polling subscriptions to pane events. Use **capabilities** and **overview** for supported actions and scoped status. **review** requests an editor screen and requires local confirmation. Direct shell injection and model submission remain unavailable.

## 3. Put the assistant on watch

- [x] **17 · Ask “what needs me?”** Give a short local summary of waiting questions, blockers and finished work. Include the project, reason and next action. Status checks and monitoring cost no model calls.
- [x] **18 · Manage reminders alongside agents.** Create, edit and complete ordinary reminders. Snooze, dismiss or jump to an alert. Preserve deadlines and snoozes across restart.
- [x] **19 · Bind replies to the selected alert.** Freeze the originating session and turn when the user starts answering. If a newer alert arrives or the old request expires, never redirect that answer.
- [ ] **20 · Set quiet hours and delivery rules** (C19). Choose inbox, desktop notification, sound or log per event. Suppress repeats, allow interruption and show one catch-up summary when you return.
- [ ] **21 · Review native permission requests** (C16). Show the agent, account, task, requested tool, arguments and scope. Approve or deny once through a verified native channel. Fall back to the original prompt where needed.
- [x] **22 · See active work on a map.** Group projects, agents, blocked steps and results. Let the assistant guide you to an item with “take me there.” Provide the same actions in a compact list.
- [x] **23 · Find what is slowing the PC** (C18). Attribute CPU, memory and processes to projects, agents and browser panes where possible. Show unattributed usage separately and jump to the owner.
- [x] **24 · Keep watch when the editor closes.** Offer an optional local background service with visible ownership, start, stop and reconnect controls. Explain exactly which sessions and reminders will continue.

**Try it** — Snooze one alert, answer a second while a third arrives, then reopen during quiet hours. Verify each action reached only its original target and routine monitoring used zero inference calls.

## 4. Send a real prompt

- [x] **25 · Check a connection without signing in.** Show app availability, supported version, account verification and last check separately. Offer explicit sign-in, reconnect and diagnostics. Leave credentials with the provider.
- [ ] **26 · Show a live model catalog.** Discover exact model IDs, effort levels, supported tools and permissions. Distinguish cached, unavailable, disabled and unverified entries with a concrete recovery action.
- [ ] **27 · Add the manual model selector.** Pick provider, account, model, effort and permissions independently beside the prompt. Show effective choices before sending. Changing one field preserves compatible pins and explains conflicts.
- [ ] **28 · Send one real request from Agent.** Begin with one verified, read-only native route. Preview attached context, keep Save draft separate from Send and prevent duplicate submission. Record which account accepted the request.
- [ ] **29 · Stream a conversation.** Render replies, code, tool activity and errors as they arrive. Allow copying, scrolling back and drafting the next message without jumping to the bottom.
- [ ] **30 · Track each attempt durably.** Show preparing, accepted, running, waiting, finished, failed or uncertain. Keep searchable attempts, effective settings, partial output and native session references across restarts.
- [ ] **31 · Follow up, steer or start fresh.** Label the action according to the task state. Show when steering takes effect and what history a follow-up will use. Preserve drafts when switching tasks.
- [ ] **32 · Interrupt and recover safely.** Cancel only the chosen owned attempt. Distinguish requested stop, confirmed stop and unknown outcome. Reconcile before retrying and retain prior results.
- [x] **33 · Use the same actions in IDE, CLI and API.** Expose versioned connections, workspaces, sessions, attempts, tools, events and attention. Add discoverable commands, completion and help. Show why a control is unavailable.
- [ ] **34 · Repeat the full loop with a second provider.** Target Codex and Claude Code first, subject to current verification. Keep a direct native launch for provider-only features and identify which controls UCLI loses.
- [ ] **35 · Support direct APIs alongside subscriptions.** Identify credential type, tool owner and billing path before sending. Require explicit opt-in to paid API use, including any fallback from a subscription.

**Try it** — Select a model, attach a code selection, send once, read a streamed reply and follow up. Interrupt another run, restart and verify the original attempt remains visible without paying for a second submission.

## 5. Choose models and accounts automatically

- [ ] **36 · Isolate accounts per provider.** Give each connection a recognizable label. Switch explicitly, verify the effective account and prevent one account's sessions or settings from leaking into another.
- [ ] **37 · Show remaining capacity.** Display known usage, shared quota pools, reset times, source and freshness. Treat missing or stale data as unknown. Reserve capacity for accepted concurrent work.
- [x] **38 · Save defaults and overrides.** Reuse named presets for provider, effort, permissions, tools and budget. Show whether the current value came from the prompt, preset, trusted project or personal settings.
- [ ] **39 · Preview an automatic model and effort choice.** Weigh task needs, tools, quality, cost, available usage and upcoming resets. Explain the choice and rejected alternatives before sending. Keep manual overrides.
- [ ] **40 · Handle limits without losing work.** Offer wait until reset, eligible account cycling or an approved fallback before acceptance. Keep accepted attempts bound to their original route and never widen permissions.
- [ ] **41 · Offer optional AI help for complex routing.** Limit the planner's cost and tools, validate its suggestion against local policy and show the resulting plan. Keep simple choices deterministic.
- [ ] **42 · Add providers one capability at a time.** Test Antigravity, Meta Muse Code and other requested runtimes separately for connections, execution, usage, resume and cancellation. Expose only the capabilities each passes.

**Try it** — Exhaust one shared pool, pin a different model and compare manual versus automatic choices. The explanation must account for the pin, reset time and cost without silently moving accepted work.

## 6. Coordinate parallel work

- [x] **43 · Give parallel edits separate Git worktrees** (C13). Name the branch and base for each task. Review changes before merging and protect dirty worktrees during cleanup.
- [x] **44 · Show native agent teams as panes** (C24). Start with a supported team integration. Identify each member, assigned task, current state and requests for attention. Keep the native coordinator in control.
- [x] **45 · Define a reusable workflow.** Use Input → Agent → Tools → Result → Delivery. Name reusable inputs, expected outputs, permitted tools, account constraints and destinations.
- [x] **46 · Edit the workflow visually.** Connect named outputs to downstream inputs, inspect the same plan as a list and catch missing inputs, incompatible tools or cycles before execution.
- [x] **47 · Run dependent tasks.** Launch independent steps in parallel up to a chosen limit. Keep blocked steps waiting for their prerequisites and persist progress if the editor closes.
- [x] **48 · Hand work to a different agent.** Pass selected files, patches, decisions and remaining questions to a reviewer or implementer. Preview exactly what crosses provider or account boundaries.
- [x] **49 · Verify results per task.** Attach a test, artifact check or review requirement. Show evidence, failures and skipped checks. A finished agent turn alone cannot satisfy the requirement.
- [x] **50 · Recover a partially completed workflow.** Pause, edit future steps and retry the failed branch within its budget. Reuse valid outputs and avoid repeating a completed delivery.

**Try it** — Run two edits in parallel, feed both diffs to a reviewer and force one check to fail. Fix that branch and resume without repeating the good edit or sending the result twice.

## 7. Work with web pages and desktop tools

**0.20.0 local scope.** Use Open Isolated Browser in a trusted project. Work and Personal are separate local profiles. One approval covers a single snapshot or action on a chosen page. The Windows checks use synthetic local pages. Ordinary Web tabs, existing browser profiles and external accounts are outside the control bridge.

- [x] **51 · Pick a page element for a prompt** (C15). Attach the selected element, page location and available source context to an editable draft. Let the user remove private details before sending.
- [x] **52 · Separate browser accounts** (C17). Choose a visible work or personal profile per pane. Make any import explicit and keep site cookies separate from native agent authorization.
- [x] **53 · Let an agent inspect a chosen browser pane** (C14). Grant scoped read access to a page snapshot, screenshot and console errors. Show the captured target and exclude unrelated tabs.
- [x] **54 · Allow scoped browser actions** (C14). Support navigation, click and fill on the authorized page. Recheck the target after navigation and stop on an expired grant or unexpected destination.
- [x] **55 · Connect desktop tools.** Register supported app APIs, CLI commands and native integrations with explicit scopes. Prefer background execution that preserves foreground typing, focus and clipboard.
- [x] **56 · Review and stop tool use.** Show the requested action, target, permission decision and observed result. Revoke a grant, interrupt further actions and surface uncertain side effects before retrying.

**Try it** — Pick a broken button on a local preview, attach it to a draft, then grant inspection of that pane only. A second signed-in profile must stay inaccessible and typing in the editor must continue uninterrupted.

## 8. Dictate and talk to the assistant

- [x] **57 · Dictate locally.** Transcribe to an editable draft or plain text with no unsolicited rewrite. Keep audio local by default and provide a whole-recording fallback for interrupted streaming.
- [ ] **58 · Restore Murmur's gestures.** Hold to record, double-tap for continuous recording and triple-tap to open the voice window. When assistant input is explicitly enabled, triple-tap toggles assistant capture instead.
- [ ] **59 · Protect ordinary shortcuts.** Keep the 300 ms capture delay, cancel when the chord becomes another shortcut and blend indicator colors over 240 ms. Show when the microphone is actually listening.
- [x] **60 · Choose the destination before capture.** Distinguish transcript, paste, Agent draft and assistant command. Bind spoken replies to the original alert and keep assistant commands out of the foreground app.
- [ ] **61 · Share the microphone safely.** Select the input device, allow one active recorder and preserve the current take across reconnect. Cancel or retry without a late connection restarting capture.
- [x] **62 · Recover and improve transcripts.** Search recent takes, edit technical terms and use selected project vocabulary. Review which notes or vault context will be included for the next action.
- [x] **63 · Bring back Promptify.** Improve only a chosen transcript with a selected engine. Let the user request clarifying questions, inspect assumptions and compare or revert the rewrite before inserting it.
- [x] **64 · Speak alerts and replies on request.** Start, interrupt, stop or mute speech. Honor quiet mode and avoid talking over recording or replaying old alerts.
- [ ] **65 · Offer optional realtime conversation.** Keep credentials, cost indicators, microphone state and start/stop controls separate from offline dictation. Disconnect cleanly back to local input.
- [ ] **66 · Use a phone as an optional microphone.** Pair explicitly, show Bluetooth readiness and handle locked-screen capture and disconnects. Test actual phone audio, earbuds, long speech and repeated hotkeys.

**Try it** — Dictate a function name, trigger a normal shortcut, then triple-tap to answer an alert while another arrives. Check the transcription, the original recipient and the untouched foreground document with real hardware.

## 9. Manage memory and recurring work

- [x] **67 · Give everyday work a home.** Show AI tasks, personal checklists, upcoming schedules and recent notes together, filterable by project. Keep the code editor one action away.
- [x] **68 · Browse the second brain.** Search project notes, session memories, digests and linked PARA material. Open the original source and preview selected excerpts before attaching them to a prompt.
- [x] **69 · Turn decisions into checklist items.** Capture an action from a note or run, retain its source and due date, and support completion, undo and recovery of an interrupted edit.
- [x] **70 · Publish memory once.** Preview proposed updates, deduplicate by source and use the canonical write path. Read back the result, flag missing coverage and recover partial failures without duplicate entries.
- [x] **71 · Inspect a scheduled job.** Show its full prompt, inputs, model, execution host, time zone, next occurrence, last result and run logs. Explain missing connections and offer targeted repair.
- [x] **72 · Edit and run schedules.** Change timing, prompt or provider. Pause, resume or run now, and verify the saved configuration. Prevent two schedulers from claiming the same occurrence.
- [x] **73 · Generate a digest or briefing.** Select sources, model and delivery destination. Preview the result, trace claims back to inputs and show missing sources or incomplete sections.
- [x] **74 · Recover recurring work.** Distinguish a failed generation from a failed delivery. Retry only the missing step, recover missed occurrences explicitly and keep the previous good result accessible.

**Try it** — Turn a note into a task and run a morning digest. Interrupt delivery after generation, then retry. Expect one publication, one task and a visible source trail.

## 10. Keep working away from the PC

- [x] **75 · Open an SSH workspace** (C20). Keep remote files, terminal and agent activity under one identity. Show the host and connection state. Reconnect without starting a replacement job.
- [x] **76 · Preview a remote development server** (C21). Map a selected remote port to a workspace browser pane. Display where traffic goes and remove the private tunnel when it is no longer needed.
- [ ] **77 · Link and revoke devices.** Offer optional GitHub identity for device management and settings sync. Keep provider sign-in, subscription eligibility and cloud execution consent separate.
- [x] **78 · Move selected work across devices.** Transfer versioned context, patches and artifacts with a preview. Detect conflicting edits and preserve both versions until resolved.
- [ ] **79 · Run an agent while the PC is off** (C22). Give a remote worker its own authorized workspace, execution credentials, logs and durable results. Reconnect to that run and report worker loss honestly.
- [ ] **80 · Run schedules independently of the desktop.** Let an eligible remote worker claim a scheduled occurrence while personal devices are offline. Show cost limits, missed runs and delivery receipts.
- [x] **81 · Bridge desktop-only tools.** Offer an optional local connector with a visible “waiting for device” state. Recheck permissions on reconnect and expire stale requests.
- [x] **82 · Manage work from a phone.** Read summaries, inspect results, reply to the correct alert and manage schedules in a narrow screen. Show last sync and prevent duplicate actions after reconnect.
- [x] **83 · Deliver to the available device.** Route selected results to the desktop, phone, inbox or opted-in voice endpoint. Respect quiet hours and share read state to prevent duplicate interruptions.
- [ ] **84 · Package the Android app.** Provide a signed APK, visible pairing, update and revocation flows. Test installation, offline recovery, notifications and sync on a physical device.

**Try it** — Switch off the PC during a remote job and leave a desktop-only action queued. Check the result from the phone, then reconnect the PC. Expect one remote result and no replay of expired actions.

## Requirements for every phase

- **Protect existing work.** Preserve earlier repositories, installations, data and live sessions. Preview imports, allow a backup and rollback, and keep credentials out of migrations. Use local storage by default.
- **Measure responsiveness.** Compare startup, typing, scrolling, time to first output and execution overhead with the native route. Bound background CPU, memory, storage, network and model usage. Check quality after optimization.
- **Test the actual path.** Exercise keyboard navigation, narrow views, dark and light themes, interrupted work, restart and recovery with real editor builds. Record unsupported paths and skipped checks. Keep Windows, macOS and Linux support claims tied to native tests.
- **Ship repeatably.** Keep the isolated build, launcher, trusted extension sources, licenses and notices reproducible. Review upstream files before reuse. The cmux server licensing exceptions still apply to remote work.

## Decisions to make when we reach them

- **Before 01 and 16** — Choose the Windows transport and owner of the shared API. Decide which operations need a separate service before 24.
- **Before 25** — Choose the first fresh provider route by checking current account, capability and recovery support. Existing CLI contracts are useful references. Reusing its old model implementation is optional.
- **Before 79** — Compare a persistent remote worker with scheduled serverless jobs for execution time, cost, secrets and recovery. A hosted dashboard alone cannot keep agents running.
- **Before wider distribution** — Decide how much UCLI branding to add to the current upstream editor and which platforms are ready to support.

The [cmux source notes](cmux-feature-candidates.md) retain the original candidate IDs. The repository also contains the earlier UCLI design references in `docs/assessment.md`, `docs/experience.md`, `docs/owned-execution.md`, `docs/conversation-ui.md`, `docs/native-signin.md`, `docs/routing.md`, `docs/workflows.md` and `docs/verification.md`.
