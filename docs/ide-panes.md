# CLI, agent and web panes

The second IDE milestone adds three first-class editor surfaces: **CLI**, **Agent**
and **Web**, with a discoverable UCLI Workspace launcher. The agent view retains
local conversations/drafts; the old model layer remains deferred.

The primary loop is: open Workspace → choose a surface or open the three-pane
layout → work and switch tabs → return without losing draft/input/session state.
Native Code-OSS editor tabs provide resizing, dragging, splits and separate
editor windows. A three-pane layout uses a shell on the left, agent/chat in the
middle and the browser on the right. Repeating that action reuses its live shell
and browser instead of starting new work. Native terminal controls govern shell
closure; closing Agent or Web does not stop a shell. A later layout recreates an
ended shell. The pinned editor can retain an API handle after its shell exits;
UCLI discards that handle only after confirming its owned process is absent.
Unknown/permission errors preserve the existing process rather than replace it.

Compared a permanently fixed three-column screen, a custom embedded terminal/web
canvas and native editor surfaces with a launcher. Selected native surfaces:
full editing/terminal/browser behavior stays with the established editor, while
users choose their own allocation and can return to code or a single full pane.
Use the existing native theme tokens and responsive, keyboard-operable controls.

The CLI uses `window.createTerminal` with an editor location and the selected
workspace cwd. It honors workspace trust. Opening a plain CLI never launches an
AI agent. The separately labelled native-agent action keeps the existing Codex,
Claude and Antigravity choices. Agent opens the existing UCLI conversation view
without submitting input or claiming a model connection.

Web uses the pinned Code-OSS `workbench.action.browser.open` implementation,
whose local source accepts `{url, openToSide, reuseUrlFilter}`. Use actual native
browser pages, address/history controls and browser session handling. UCLI URL
entry accepts HTTP(S), localhost and a blank new tab; it refuses executable and
unsupported URL schemes. No credential/profile import is performed. If an editor
build lacks the integrated browser, report that capability as unavailable.

First proof targets: actual shell command in an editor tab; distinct agent view
with preserved draft; a locally served browser page and navigation; malformed URL
refusal; three native groups with their intended surface; repeated layout with
the same live terminal/browser; source/draft continuity; light/dark/narrow and
keyboard controls. Extend `python tools/ide.py check`, using the existing private
desktop and synthetic project. Opening public sites or native agent shells does
not establish authenticated inference or universal website compatibility.

Source references: [terminal API](https://code.visualstudio.com/api/references/vscode-api#TerminalOptions),
[integrated browser](https://code.visualstudio.com/docs/debugtest/integrated-browser),
[cmux workspace/control reference](https://cmux.com/docs/api).
cmux's main app is currently macOS-only and its Browser Windows channel is
unavailable. No cmux implementation is copied for these native editor surfaces;
the pane milestone was delivered under the then-current MIT license. The later
[licensing change](../LICENSING.md) sets GPL-3.0-or-later for the combined UCLI
project while preserving prior MIT notices. Any later copy must identify the
specific upstream file/license, retain notices and satisfy its distribution terms;
cmux's server subtrees are separately BUSL-licensed.

## Project and attention loop

The first ranked slice uses local workspace folders as projects. Add a folder,
switch from Projects and choose CLI, Agent or Web. The selected project owns
the draft, remembered pane, working directory and preview. The native editor
keeps other tabs open for comparison. On return, prefer the last live tab.
A missing tab must never activate a replacement by position.

Use a compact native tree for switching and an inbox for interruptions. A full
dashboard would compete with code for width, while notifications alone lose
the trail after a restart. Keep unread state in the sidebar and put timestamped
details, evidence and terminal actions together in Agent work. A new event must
leave the active editor and its selection alone. Next unread goes to the
original terminal or the recorded activity if it has closed. Retain the reader's
place when opening an artifact or receiving another event. The same controls
must remain usable from the keyboard, in narrow splits and in both themes.

## Return to work

The Workspace launcher should answer two questions first. Which project is
active, and what can I reopen here? Put the previous session and named layouts
near the project switcher. Keep infrequent management actions in the native
picker. Use the same keyboard-accessible commands from the palette and sidebar.
An automatic relaunch risks repeating work. A static history list leaves all
reconstruction to the user. Choose a saved, reviewable layout with separate
handling for missing terminals.

Preserve file locations, the selected view and project ownership while switching.
A shell record carries only a directory and an opaque pane reference. Reconnect
only when the exact live object is known. Explicitly offer a fresh shell otherwise.
A saved layout never executes a command. Project launchers separately preview
the command, source and working directory before execution. Keep missing paths
and unavailable targets recoverable without dropping the rest of a layout.

## 0.6 workspace and browser plan

Keep the selected checkout and pending attention visible above the primary
CLI, Agent and Web choices. Put management links below those choices. Keep
keyboard order consistent with reading order. Give each pane a single clear
launch button and let narrow windows scroll vertically without clipping actions.
In Agent, separate draft saving from a reviewed model request and preserve
reading position and expanded prompts during updates.

For isolated browsing, show the profile, current page, capture time and an
explicit refresh. Render the page as an inert image with an accessible element
list. Require fresh confirmation for each local program request. Reject stale
page or project selections. Closing the pane ends control of that profile.
Verify narrow and wide views, keyboard access, failure messages, stale action
rejection and profile isolation using disposable pages.
