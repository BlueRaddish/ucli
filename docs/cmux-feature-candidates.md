# cmux ideas and sources for UCLI

The [combined roadmap](ide-roadmap.md) ranks these ideas alongside the earlier
UCLI, RaddishHub, ParaDesk, Murmur, cly and msesh requirements. Each entry links
to its proposed build phase by rank. Some ideas have two ranks because reading
state and taking action can ship separately.

Use this page to choose cmux ideas. Check a box to keep it, strike it to drop it
or leave it blank to decide later. You can also reply with IDs such as
`keep C01, C03, C06`. These stable IDs refer to the December 16 shortlist.
Only the roadmap tracks completion. The proposed order does not select anything.

**December 19 update.** The original comparisons below describe the December 16
baseline. The first implementation now covers projects, inbox, local control,
tracked commands and opt-in Claude hook handling. See [phase 1](ide-roadmap.md#1-find-the-agent-that-needs-you)
for the tested scope and open live-agent check. The original selection boxes
remain available for your preferences.

## Workspace and attention

- [ ] **C01 — Project workspaces in a vertical sidebar.** Switch an entire
  project's code, agents and browser panes together. UCLI currently opens native
  folders and panes; a persistent logical project-workspace list would be new.
  Reference: [overview](https://github.com/manaflow-ai/cmux#features).
  Build order [02](ide-roadmap.md#1-find-the-agent-that-needs-you).

- [ ] **C02 — Useful context on each workspace row.** Show folder, Git branch,
  linked PR, local server ports and latest alert so you can identify work at a
  glance. UCLI's current pane rows do not aggregate this context.
  Reference: [overview](https://github.com/manaflow-ai/cmux#features).
  Build order [03](ide-roadmap.md#1-find-the-agent-that-needs-you).

- [ ] **C03 — Agent attention indicators.** Highlight the relevant pane and
  workspace when an agent needs input or has a result. Add unread counts without
  taking keyboard focus. This is a strong match for the RaddishHub assistant role.
  Reference: [notifications](https://cmux.com/docs/notifications).
  Build order [06](ide-roadmap.md#1-find-the-agent-that-needs-you).

- [ ] **C04 — One notification inbox with exact jump-back.** Collect unread
  alerts and jump to the originating agent/pane, including a next-unread shortcut.
  Add UCLI snooze/dismiss rules later if selected; those are our adaptation.
  Reference: [notifications](https://cmux.com/docs/notifications).
  Build order [07](ide-roadmap.md#1-find-the-agent-that-needs-you).

- [ ] **C05 — Native agent hooks and truthful status.** Receive explicit
  running, waiting-for-input and turn-ended events from supported agent CLIs.
  Keep a terminal being open separate from agent progress. This can be developed
  independently of the deferred old model layer, with each CLI integration verified.
  References: [notification events](https://cmux.com/docs/notifications),
  [agent integrations](https://cmux.com/docs/session-restore).
  Build order [04](ide-roadmap.md#1-find-the-agent-that-needs-you).

- [ ] **C06 — A local control API with stable targets.** List/create/select
  workspaces, address an exact pane, read its state and send explicit input by ID.
  This fits your cmux-style API goal. The Windows transport and UCLI protocol would
  be designed separately; copying Unix-socket assumptions is unnecessary.
  Reference: [CLI/socket API](https://cmux.com/docs/api).
  Build order [01](ide-roadmap.md#1-find-the-agent-that-needs-you) and [16](ide-roadmap.md#2-return-to-work).

- [ ] **C07 — Status pills, progress and activity logs.** Let scripts, builds
  and agents publish named state into the sidebar and inspector. Report supplied
  progress with provenance; do not infer success from a process or silence.
  Reference: [sidebar metadata API](https://cmux.com/docs/api#sidebar-metadata-commands).
  Build order [05](ide-roadmap.md#1-find-the-agent-that-needs-you).

## Launching and returning to work

- [ ] **C08 — Saved workspace/layout recipes.** Named setups such as
  "build and preview" or "two agents and a diff," with chosen folders and panes.
  Extend our single three-pane preset; avoid launching duplicate work on reopen.
  Reference: [workspace commands](https://cmux.com/docs/custom-commands).
  Build order [10](ide-roadmap.md#2-return-to-work).

- [ ] **C09 — Recover the full workspace after restart.** Restore project
  groups, pane layout, selected views, directories and browser locations. We
  already preserve local conversation drafts; this extends the saved workspace.
  Layout restoration must not claim to resurrect arbitrary process memory.
  Reference: [session restore](https://cmux.com/docs/session-restore).
  Build order [09](ide-roadmap.md#2-return-to-work).

- [ ] **C10 — Resume the exact native agent conversation.** Save a verified
  native session ID and offer the agent's supported resume operation. Keep account,
  folder and session identity visible. Relaunch and conversation resume are distinct.
  Reference: [agent session resume](https://cmux.com/docs/session-restore).
  Build order [15](ide-roadmap.md#2-return-to-work).

- [ ] **C11 — Project commands and quick launch actions.** Put repeatable
  test/build/dev-server/agent commands in a discoverable palette or toolbar, with
  an explicit target directory. Our native-agent chooser supplies only the basics.
  Reference: [custom commands](https://cmux.com/docs/custom-commands).
  Build order [11](ide-roadmap.md#2-return-to-work).

- [ ] **C12 — Workspace-aware keyboard navigation.** Quick-switch projects,
  cycle agent/browser surfaces and focus attention items. Reuse Code-OSS shortcuts
  where they already work; add bindings for UCLI's new logical destinations.
  Reference: [keyboard shortcuts](https://cmux.com/docs/keyboard-shortcuts).
  Build order [12](ide-roadmap.md#2-return-to-work).

- [ ] **C13 — One task per Git worktree.** Give parallel agent tasks separate
  working trees and branch context, with explicit review/cleanup. This is a UCLI
  adaptation of cmux's configurable worktree/workspace recipes, not a claim that
  pane creation alone provides Git isolation.
  Reference: [worktree recipes](https://cmux.com/docs/custom-commands).
  Build order [43](ide-roadmap.md#6-coordinate-parallel-work).

## Browser and agent tooling

- [ ] **C14 — Agent-controllable browser panes.** Expose targeted navigation,
  page snapshots, screenshots, click/fill and console errors to an authorized agent.
  UCLI currently has a native browsing pane; its internal QA driver is not a public
  agent browser API.
  Reference: [browser automation](https://cmux.com/docs/browser-automation).
  Build order [53](ide-roadmap.md#7-work-with-web-pages-and-desktop-tools) and [54](ide-roadmap.md#7-work-with-web-pages-and-desktop-tools).

- [ ] **C15 — Pick a page element as agent context.** Select a UI element and
  attach useful page/source context to a draft. Adapt cmux's React-grab/browser
  inspection idea to our existing explicit Add selection flow.
  Reference: [browser inspection commands](https://cmux.com/docs/browser-automation).
  Build order [51](ide-roadmap.md#7-work-with-web-pages-and-desktop-tools).

- [ ] **C16 — Agent permission/approval inbox.** Show supported native permission
  requests with the exact tool, agent, account and task. Reply through a verified
  native channel; unsupported agents keep their native prompt. This extends the
  cmux Feed/permission-hook idea rather than overriding native permissions.
  Reference: [Feed bridge integrations](https://cmux.com/docs/session-restore).
  Build order [21](ide-roadmap.md#3-put-the-assistant-on-watch).

- [ ] **C17 — Separate browser profiles for web accounts.** Keep work/personal
  sites or different provider web sessions apart. Browser import/session tools are
  a cmux reference; profile separation is the proposed UCLI adaptation. Profile
  selection and any import would be explicit. Web login is separate from
  API/subscription execution support.
  References: [browser import](https://github.com/manaflow-ai/cmux#features),
  [browser session data](https://cmux.com/docs/browser-automation).
  Build order [52](ide-roadmap.md#7-work-with-web-pages-and-desktop-tools).

## Assistant overhead and remote work

- [ ] **C18 — A task/resource dashboard.** Attribute CPU, memory and active
  processes to the owning project, agent and browser pane, then jump there. This
  fits your helper/overhead goal and helps explain a slow machine.
  Reference: [Task Manager](https://cmux.com/docs/task-manager).
  Build order [23](ide-roadmap.md#3-put-the-assistant-on-watch).

- [ ] **C19 — Notification delivery hooks.** Route selected events into local
  logs, sounds or a later assistant/voice layer. Reuse the RaddishHub attention
  concepts, with quiet-mode rules. This proposal does not resume paused voice services.
  Reference: [notification hooks](https://cmux.com/docs/notifications).
  Build order [20](ide-roadmap.md#3-put-the-assistant-on-watch).

- [ ] **C20 — SSH-backed remote workspaces.** Place a remote project's terminal,
  agent activity and files under the same workspace identity, with visible
  reconnect status. Verify the Windows/OpenSSH route separately.
  Reference: [SSH workspaces](https://cmux.com/docs/ssh).
  Build order [75](ide-roadmap.md#10-keep-working-away-from-the-pc).

- [ ] **C21 — Remote localhost previews.** Open a remote development server in
  the workspace's browser without manually managing a new port-forward for each
  preview. This is separable from adopting a complete cloud platform.
  Reference: [remote browser routing](https://cmux.com/docs/ssh).
  Build order [76](ide-roadmap.md#10-keep-working-away-from-the-pc).

- [ ] **C22 — Durable remote agents while this PC is off.** A remote executor
  owns the actual process; the IDE can reconnect and inspect results later. This
  matches the ParaDesk goal. cmux Cloud is an architecture reference; its separately
  licensed server code is outside the GPL-copy plan and would need separate rights
  or an independent implementation. A running process still cannot survive every
  remote host/daemon failure automatically.
  References: [cloud workspaces](https://cmux.com/docs/cloud/workspaces),
  [upstream license](https://github.com/manaflow-ai/cmux/blob/main/LICENSE).
  Build order [79](ide-roadmap.md#10-keep-working-away-from-the-pc).

- [ ] **C23 — Searchable native agent conversation history.** Find sessions
  across supported providers, filter by agent and return to the correct workspace.
  cmux documents a beta Conversations sidebar. UCLI's saved local prompts are a
  starting point, but importing/indexing native history would be a separate,
  explicit integration and would not prove provider conversation resume.
  Reference: [Conversations sidebar in the changelog](https://cmux.com/docs/changelog).
  Build order [14](ide-roadmap.md#2-return-to-work).

- [ ] **C24 — Team agents as visible panes.** Represent a supported native
  agent team's members as separate panes with status and attention. cmux's Claude
  Code Teams integration is the reference; adapting other orchestrators or building
  our own coordinator would be separate work. Native CLI support must be verified.
  Reference: [Claude Code Teams](https://github.com/manaflow-ai/cmux#features).
  Build order [44](ide-roadmap.md#6-coordinate-parallel-work).

## Scope and reuse

The manual/automatic **model selector**, subscription/account routing, quotas and
ChatGPT/Claude-style prompting remain in the [main project checklist](ide-roadmap.md).
The old UCLI model integration remains deferred. Selecting a pane, hook or browser
feature does not establish model access or revive that layer.

We already have native file editing, search, Git/diffs, CLI/Agent/Web editor
surfaces and basic split controls. Keep those established capabilities rather
than build duplicate editor infrastructure. The macOS Swift/AppKit shell and
Ghostty terminal renderer are not required for our Windows Code-OSS foundation.

This is a behavior shortlist, not a list of files cleared for copying. After you
choose features, inspect the relevant implementation files, licenses and Windows
portability before deciding between compatible code reuse and an independent
implementation. See [UCLI licensing](../LICENSING.md). No cmux code or schema has
been imported for this list.
