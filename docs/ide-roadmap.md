# UCLI — project checklist

Updated December 16, 2026.

**Direction:** UCLI is now the single home for continued development of the IDE, universal agent interface and personal assistant. RaddishHub, ParaDesk, Murmur, cly and msesh remain preserved reference projects. We will bring their useful capabilities into UCLI in stages.

This checklist consolidates your requested functionality. An unchecked item means **not yet delivered as part of the combined UCLI IDE**, even if an earlier project already contains some of it. Technical alternatives and unresolved decisions are listed separately at the end.

**First milestone:** a runnable VSCodium/Code-OSS editor with local chat-style prompt storage, recoverable drafts and native agent-terminal inspection. The owner deferred the old UCLI model layer; connecting models will be a fresh later integration. The editor route passed 23 checks, including a fresh-process restore. Native model inference and the broader assistant features remain unchecked below.

**Second milestone:** CLI, Agent and Web editor panes with a Workspace launcher and a reusable three-pane layout. The Web pane uses the native integrated browser. Verification and its exact scope are recorded in [the IDE checks](ide-verification.md).

**Next selection:** review and trim the [cmux feature candidates](cmux-feature-candidates.md).
These are proposals; implementation waits for your shortlist. The combined project
now uses [GPL-3.0-or-later](../LICENSING.md), retaining prior MIT and third-party notices.

## Start here — the personal IDE

- [x] Choose an established, fully open-source IDE foundation; compare Code-OSS/VSCodium and Eclipse Theia.
- [x] Produce a runnable UCLI development build with its own profile and launch command.
- [x] Open project folders and their real files in the native editor.
- [x] Open, edit and save real code files directly, with normal tabs and syntax highlighting.
- [x] Retain native explorer, search, command palette, terminal and Git/diff surfaces from the established editor.
- [x] Add a full chat-style prompt screen inspired by the ChatGPT and Claude apps; model responses follow separately.
- [x] Let chat and source files sit side by side.
- [x] Keep conversations and native agent terminals easy to find from a workspace sidebar inspired by cmux.
- [x] Preserve saved prompts and unsent drafts across conversation navigation, view closing and editor restart.
- [x] Open a real project CLI in an editor pane, with direct native-agent terminal choices.
- [x] Open a separate Agent interface with saved conversations, source context and drafts.
- [x] Open HTTP(S) websites and local previews in a native Web pane with address/history controls.
- [x] Arrange CLI, Agent and Web side by side; reuse live panes and recreate closed ones.
- [ ] Inspect agent output, current activity, task details and results directly inside the IDE.
- [ ] Open a task's relevant file, diff or artifact from its activity view.
- [ ] Preserve the selected workspace, drafts, open files and useful view state when moving around.

## Models, subscriptions and accounts

- [ ] Provide one interface over the supported AI subscriptions, native agent CLIs and direct API connections.
- [ ] Select provider, account, model, effort and permissions independently, with the effective choices visible.
- [ ] Reuse existing supported sign-ins through explicit connection checks; keep sign-in separate from checking.
- [ ] Support multiple isolated accounts per provider and explicit account switching.
- [ ] Show dynamic model catalogs and explain unavailable or unsupported routes.
- [ ] Show known usage, shared quota pools and reset times; label unavailable or stale information honestly.
- [ ] Add eligible-account cycling and quota-aware waiting/fallback without changing the account of an accepted attempt.
- [ ] Offer automatic model/effort selection informed by task needs, tools, quality preference, usage and resets.
- [ ] Keep manual overrides and explain why a route was selected or refused.
- [ ] Expand verified execution coverage beyond Codex/Claude to the other connected runtimes, including Antigravity and Muse where supported.
- [ ] Retain a native escape route for features a managed adapter cannot expose.

## Agent work and workflows

- [ ] Start and follow owned agent work from the IDE through the existing UCLI execution core.
- [ ] Stream output while keeping the editor, composer and navigation usable.
- [ ] Show meaningful states: preparing, accepted, running, waiting for input, finished, failed and uncertain.
- [ ] Retain searchable task history, attempts, outputs and native session references.
- [ ] Continue native conversation context where a verified adapter supports it; distinguish history display from actual model memory.
- [ ] Steer, interrupt and cancel exact owned work with truthful outcomes.
- [ ] Observe existing external sessions and show their supported actions separately from owned jobs.
- [ ] Navigate to the exact relevant session without accidentally starting a duplicate.
- [ ] Add fluid multi-agent workflows, dependencies, handoffs and task-specific verification.
- [ ] Keep the simple workflow vocabulary: Input → Agent → Tools → Result → Delivery.
- [ ] Reuse named inputs/outputs and configurable connections, with a useful visual workflow view.
- [ ] Expose a common programmatic API for workspaces, connections, sessions, runs, tools, events and attention.

## Assistant and attention — from RaddishHub

- [ ] Keep a durable queue of agents needing attention, blockers, results and reminders.
- [ ] Give brief contextual summaries and support “take me there,” “snooze,” “dismiss” and status commands.
- [ ] Bind replies and actions to the exact alert/session that was selected or heard.
- [ ] Keep local commands, monitoring and ordinary reminders free of routine model calls.
- [ ] Support quiet mode, interruption, snooze persistence and sensible catch-up after being away.
- [ ] Offer a useful overview of active work, including the earlier visual-map/assistant-guide idea.
- [ ] Add scoped computer actions through supported APIs, background browser/CLI routes and verified native integrations.
- [ ] Preserve foreground typing, focus and clipboard during background work.

## Voice and prompt preparation — from Murmur

- [ ] Bring local speech-to-text into UCLI while preserving a transcript-only dictation path with no unsolicited rewriting.
- [ ] Preserve hold-to-record, double-tap persistent recording and a discoverable triple-tap assistant entry.
- [ ] Keep recording, transcription, assistant commands and ordinary typing/pasting as distinct destinations.
- [ ] Preserve the accepted capture delay, shortcut cancellation and smooth indicator colour changes.
- [ ] Support input-device selection, a shared microphone lease and reliable cancel/retry behavior.
- [ ] Add spoken alerts/replies with explicit start/stop, interruption and quiet controls.
- [ ] Keep optional realtime voice and its credentials/settings separate from ordinary local dictation.
- [ ] Bring over Promptify: editable transcripts, explicit prompt improvement, pluggable engines and useful clarification/assumption controls.
- [ ] Support selected vault/project context and vocabulary without rewriting technical language during ordinary dictation.
- [ ] Validate with real speech, real headset use and prolonged shortcut use before claiming the voice loop is ready.

## Memory, regular tasks and schedules — from ParaDesk

- [ ] Give AI work, second-brain material and regular tasks a coherent home inside UCLI.
- [ ] Browse project notes, session memories, digests and linked PARA material.
- [ ] Inspect and manage checklist/action items with useful provenance and recovery.
- [ ] Inspect scheduled jobs, their prompts, chosen models, recent runs and logs.
- [ ] Run now, pause/resume and edit schedules with clear persistence and no duplicate scheduling.
- [ ] Produce and inspect digests, briefings and other recurring outputs through selected providers.
- [ ] Make connection setup and failed/partial operations recoverable rather than dependent on manual repair.
- [ ] Keep one canonical memory publication path with verified writes, deduplication and visible coverage gaps.

## Across devices and while the computer is off

- [ ] Support a desktop IDE plus a phone-friendly management surface; retain the Android/APK goal.
- [ ] Let cloud-capable scheduled work and sessions continue when personal devices are off.
- [ ] Supply actual remote execution/workspaces and durable results, rather than only a remotely hosted dashboard.
- [ ] Use an optional local bridge for desktop-only tools, with a visible wait when that device is offline.
- [ ] Move selected versioned context, patches and artifacts across devices with conflict handling.
- [ ] Deliver relevant results to the available screen, phone, inbox or opted-in voice endpoint.
- [ ] Keep GitHub identity/settings sync separate from provider authorization and subscription entitlement.
- [ ] Preserve Windows, macOS and Linux extensibility and test native behavior on the platforms we claim to support.

## Reliability, efficiency and distribution

- [ ] Preserve accepted-task identity, replay protection, permissions and explicit uncertain outcomes across the new interfaces.
- [ ] Keep old projects, source history, working installations and useful reference material recoverable.
- [ ] Add focused migration/import previews instead of silently moving credentials or adopting live sessions.
- [ ] Measure startup, editor/interaction latency and native-relative execution overhead.
- [ ] Keep memory, CPU, storage, network and model usage bounded; retain quality when optimizing.
- [ ] Verify the real editor, chat and agent journeys, including keyboard use, interrupted work and recovery.
- [ ] Package a repeatable local build/launcher, retain upstream licenses and document the supported extension source.

## Decisions still to make

- VSCodium/Code-OSS is the selected first base; reassess only if later requirements justify a different framework.
- How much of the editor should eventually carry UCLI branding, beyond the first integrated build?
- Which runtime owns the common API, and when should it outlive the IDE process?
- Which extra providers/accounts should follow the initial Codex/Claude coverage?
- Which cloud execution model should replace or reuse ParaDesk's earlier serverless/GitHub Actions approach?
- Which assistant, scheduling, memory and voice capabilities should follow the first complete IDE loop?

## Reference trail

- [Existing UCLI product requirements](assessment.md)
- [Existing execution architecture](owned-execution.md)
- [Existing conversation contract](conversation-ui.md)
- [Existing native connection contract](native-signin.md)
- [Existing verification route](verification.md)

Earlier implementations in RaddishHub, ParaDesk, Murmur, cly and msesh supply code and design references. Their historical success claims do not establish that a capability has been migrated or verified in this IDE.
