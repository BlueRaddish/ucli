# UCLI IDE

The desktop foundation for the combined UCLI project. Uses the MIT-licensed
Code-OSS editor through official VSCodium, with a small first-party extension.
Older projects and the existing Go CLI remain intact as references.

The combined UCLI project and its extension are GPL-3.0-or-later; the editor keeps
its own upstream terms. See [the licensing page](../LICENSING.md). The VSIX retains
the GPL text, prior MIT notice and third-party notices. The
[ranked roadmap](../docs/ide-roadmap.md) includes all 24 [cmux candidates](../docs/cmux-feature-candidates.md). The proposed order leaves the selection open.

The owner explicitly deferred the old UCLI model integration. This build offers
real file editing, CLI/Agent/Web editor panes, a chat-style prompt/draft workspace,
native agent terminals and an inspector linking to terminals, Git changes and output/log files. Saved
prompts are local user content; there are no simulated assistant responses.
Native agents use their own CLIs directly and receive no prompt automatically.

## Prepare and open on Windows

From the UCLI checkout, with Python and Node.js on PATH:

```console
python tools/ide.py setup
python tools/ide.py launch --roadmap
```

Setup downloads the pinned official editor archive, checks its SHA-256, retains
upstream licenses/notices and installs the extension into the isolated UCLI profile.
The archive is discarded after verification/extraction. Rebuild the extension
after source changes with `python tools/ide.py build`, verify with
`python tools/ide.py check`, then run `python tools/ide.py install` and open a new
window or reload the existing one. Build stages `.build/ide/extension-build` and
a versioned VSIX; it does not overwrite an extension used by an existing window.
Existing VS Code settings, extensions and profiles are preserved.

Open **UCLI: Open Workspace** with **Ctrl+Alt+Shift+U**. The launcher and Panes
sidebar offer CLI, Agent, Web and **Open three-pane layout**. This layout puts a
real shell on the left, the agent view in the middle and a native browser on the
right. Repeating it reuses the live CLI and browser, including page input. Closed
surfaces can be recreated. Native editor tabs support splits, resizing, dragging
and moving a pane into another editor window.

Open Agent with **Ctrl+Alt+U** or **UCLI: Open Agent Pane** in the command palette.
The UCLI activity bar also contains saved conversations and agent terminals.
**Save prompt** retains a prompt locally; **Add selection** inserts explicitly
selected visible source. **Agent work** opens the inspector. **Agent terminal**
offers Codex, Claude Code, Antigravity or a shell through the native terminal.
Model responses/account/routing integration are a later milestone.

Web supports HTTP(S), localhost and a blank new tab through the editor's native
integrated browser, with its own address bar and navigation. UCLI rejects
unsupported URL schemes. Authentication and website compatibility depend on that
browser; no existing browser profile or credentials are imported.

Conversations and unsent drafts use the editor's workspace state in the isolated
UCLI IDE profile. No credential import, model request, old UCLI database access
or cloud service is part of opening the IDE. Agent terminal creation requires
normal editor workspace trust. Terminal-open/closed state is not task success.

## Verify

```console
python tools/ide.py check
```

Requires Python websocket-client for the direct CDP driver. It uses the real editor and
extension-host API on a private Windows desktop, with an isolated profile and
synthetic project. It checks source editing/saving, rendered Markdown, prompt
and draft persistence, source attachment, literal untrusted text, terminal
inspection, real CLI execution, three-pane reuse/recovery, native browser link/Back
navigation, narrow layout, dark/light and a fresh-process restore. It does not
invoke an AI provider. Receipts, original failures and screenshots remain in
`.build/ide/qa-*`. macOS/Linux native execution remains unverified.

Product decisions: [foundation](../docs/ide-foundation.md).
Pane behavior: [CLI, Agent and Web](../docs/ide-panes.md).
Feature checklist: [roadmap](../docs/ide-roadmap.md).
