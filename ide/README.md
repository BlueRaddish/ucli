# UCLI IDE

**0.14.0 development preview** · Run `python tools/ide.py preview --roadmap` after the portable editor is set up. **Ctrl+Alt+Shift+T** opens All Tools. The preview has an isolated profile. See the [preview guide and acceptance list](../docs/ide-preview.md), [model route](../docs/ide-models.md), [local assistant](../docs/ide-assistant.md), [workflow board](../docs/ide-workflows.md) and [voice](../docs/ide-voice.md), [paired devices](../docs/ide-devices.md) and [offline handoffs](../companion/README.md).

## Stable 0.4.0 baseline

The desktop foundation for the combined UCLI project. Uses the MIT-licensed
Code-OSS editor through official VSCodium, with a small first-party extension.
Older projects and the existing Go CLI remain intact as references.

The combined UCLI project and its extension are GPL-3.0-or-later; the editor keeps
its own upstream terms. See [the licensing page](../LICENSING.md). The VSIX retains
the GPL text, prior MIT notice and third-party notices. The
[ranked roadmap](../docs/ide-roadmap.md) includes all 24 [cmux candidates](../docs/cmux-feature-candidates.md). Version 0.4.0 adds workspace recovery, saved layouts, project commands and local prompt search.

The owner explicitly deferred the old UCLI model integration. The stable build offers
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

## Return to work in 0.4.0

Open **UCLI Workspace** with **Ctrl+Alt+Shift+U**. Use **Save layout…** to name the current view, or **Saved layouts… → Save one pane…** for a reusable pane. The picker also lets you delete a saved layout. Save up to 32 names per project in the current editor workspace.

After restarting, reopen the same folder or saved multi-root workspace. Choose **Review & restore…** to see the last automatic checkpoint. UCLI lists the files, Web addresses, Agent views and shell folders it can reopen. **Restore views** skips disconnected terminals. **Restore with fresh shells** starts empty shells in their saved folders. Live panes are reused when their identity is known. No stored command, native agent or previous job is relaunched.

- Layouts support up to 64 panes across nine flat editor groups. Nested splits flatten. UCLI leaves unrelated tabs open. A single pane opens in the current group. Live shells and Web tabs can stay in their current group if moved since saving.
- Save file edits normally. Layouts keep project-relative file paths and the cursor line for visible editors. Missing files and unsupported tabs may be skipped. Drafts persist separately.
- Web remembers the address originally opened through UCLI. Localhost and loopback paths are retained. Other sites reopen at their origin. Credentials, queries, fragments, page inputs and subsequent navigation are excluded from the saved layout.

### Project commands

Choose **Project commands… → Add personal command…** to save a test, build, development server, agent or other command in this project's local workspace state. Keep secrets out of these plain-text entries. Projects can also provide a `.ucli/commands.json` file.

```json
{"commands":[{"name":"Check project","command":"echo check","kind":"test","cwd":"."}]}
```

Use `test`, `build`, `dev`, `agent` or `other` for the kind. The folder must stay inside this project. Review the source, working folder and shell command before choosing **Run**. Execution requires workspace trust and shell integration. Open **Agent work** for tracked output.

### Keyboard shortcuts on Windows

| Keys | Action |
| --- | --- |
| Ctrl+Alt+Shift+Page Down / Page Up | Next / previous project |
| Ctrl+Alt+Shift+Right / Left | Next / previous UCLI pane outside terminal focus |
| Ctrl+Alt+Shift+P | Pick a live pane in this project |
| Ctrl+Alt+Shift+F | Search saved prompts across open projects |
| Ctrl+Alt+Shift+I | Jump to the next unread event |

Search by text, folder or YYYY-MM-DD. Choose a match to reopen the conversation in its project. The picker shows up to 100 recent matches. It excludes unsent drafts and external agent histories.

## Projects and attention in 0.3.0

1. Open the UCLI sidebar and use **Add Project Folder** in **Projects**. Each local root gets a row. Save a multi-root workspace through File → Save Workspace As to reopen the same group later. Code-OSS may reload when converting a single folder into a workspace.
2. Click a project to switch drafts and return to its live panes. Hover for its full path, local Git branch, locally linked PR and recent preview ports. Ports are hints about URLs opened in Web. No network scan or remote PR lookup runs.
3. Open **Agent terminal** and choose **Claude Code with activity** to opt in for that launch. This uses the native Claude executable, Node and temporary [hook settings](https://code.claude.com/docs/en/hooks) passed through [--settings](https://code.claude.com/docs/en/cli-reference). Use a current Claude Code supporting command hook argument arrays. Normal native launch choices stay independent. Hook availability depends on the client and local policy.
4. For a shell task choose **UCLI: Run and Track Shell Command**. Enter a command in a trusted project. A new shell with editor shell integration streams output to **Agent work**. If integration is unavailable the command stays unsent. The shell keeps its own history. Avoid entering secrets.
5. Use **Ctrl+Alt+Shift+I** for the next unread event, or choose a row in **Inbox**. A closed terminal opens recorded activity. **Agent work** includes timestamps, session details, file links and a working-file diff against Git HEAD. Missing files or unavailable baselines produce a message.

The workspace retains up to 300 activity records, including event labels, times, IDs and eligible project-relative edit paths. The hook helper drops private prompts, replies and tool bodies. Tracked command text and up to 16,000 output characters for each of the last 20 tracked runs stay in extension memory for the current window. Old terminal output and agent process state cannot be reconstructed after restart.

### Optional local control

Run **UCLI: Enable Local CLI Control** in a trusted window. Confirm to see the exact Node invocation in Output → UCLI local control. Keep its per-window session file private. Any program with that file can see project paths and create or focus panes. Control defaults to off. **UCLI: Disable Local CLI Control** stops the endpoint and removes the session file.

From the repository, replace the sample path with the absolute session file shown in Output. The installed CLI path shown there also works from another directory.

```powershell
$env:UCLI_IDE_SESSION = 'C:/path/to/the/session.json'
node ide/extension/ucli-ide.js list
node ide/extension/ucli-ide.js inspect PROJECT_OR_PANE_ID
node ide/extension/ucli-ide.js focus PROJECT_OR_PANE_ID
node ide/extension/ucli-ide.js create agent PROJECT_ID
```

Use `cli`, `agent` or `web` with `create`. Omitting a project ID chooses the current project. Agent opens a local draft and Web starts blank. The 0.4.0 interface has no input injection, arbitrary shell execution or provider-send operation. Check the inventory after an interrupted response before repeating a create action.

## Verify

```console
node --test ide/tests/*.test.js
python tools/ide.py check
```

The Windows integration route needs Git, Node, native Claude Code installed for hook preparation, Windows PowerShell and Python websocket-client for the direct CDP driver. It uses the real editor and
extension-host API on a private Windows desktop, with an isolated profile and
synthetic project. It checks source editing/saving, rendered Markdown, prompt
and draft persistence, source attachment, literal untrusted text, terminal
inspection, real CLI execution, three-pane reuse/recovery, native browser link/Back
navigation, narrow layout, dark/light, project and pane navigation, prompt search,
named layout reuse and fresh-process recovery with and without new shells. It does not
invoke an AI provider. Receipts, original failures and screenshots remain in
`.build/ide/qa-*`. macOS/Linux native execution remains unverified.

Product decisions: [foundation](../docs/ide-foundation.md).
Pane behavior: [CLI, Agent and Web](../docs/ide-panes.md).
Feature checklist: [roadmap](../docs/ide-roadmap.md).
