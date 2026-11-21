# UCLI IDE

The desktop foundation for the combined UCLI project. Uses the MIT-licensed
Code-OSS editor through official VSCodium, with a small first-party extension.
Older projects and the existing Go CLI remain intact as references.

The owner explicitly deferred the old UCLI model integration. This build offers
real file editing, a chat-style prompt/draft workspace, native agent terminals
and an inspector linking to terminals, Git changes and output/log files. Saved
prompts are local user content; there are no simulated assistant responses.
Native agents use their own CLIs directly and receive no prompt automatically.

## Prepare and open on Windows

From the UCLI checkout, with Python and Node.js on PATH:

```console
python tools/ide.py setup
python tools/ide.py launch --roadmap
```

Setup downloads the pinned official editor archive, checks its SHA-256, retains
upstream licenses/notices and assembles the extension under `.build/ide`.
The archive is discarded after verification/extraction. Rebuild the extension
after source changes with `python tools/ide.py build`, then reopen the IDE.
Existing VS Code settings, extensions and profiles are preserved.

Open Chat with **Ctrl+Alt+U** or **UCLI: Open Chat** in the command palette.
The UCLI activity bar contains saved conversations and agent terminals.
**Save prompt** retains a prompt locally; **Add selection** inserts explicitly
selected visible source. **Agent work** opens the inspector. **Agent terminal**
offers Codex, Claude Code, Antigravity or a shell through the native terminal.
Model responses/account/routing integration are a later milestone.

Conversations and unsent drafts use the editor's workspace state in the isolated
UCLI IDE profile. No credential import, model request, old UCLI database access
or cloud service is part of opening the IDE. Agent terminal creation requires
normal editor workspace trust. Terminal-open/closed state is not task success.

## Verify

```console
python tools/ide.py check
```

Requires Python Playwright and websocket-client for the CDP driver. It uses the real editor and
extension-host API on a private Windows desktop, with an isolated profile and
synthetic project. It checks source editing/saving, rendered Markdown, prompt
and draft persistence, source attachment, literal untrusted text, terminal
inspection, narrow layout, dark/light and a fresh-process restore. It does not
invoke an AI provider. Receipts, original failures and screenshots remain in
`.build/ide/qa-*`. macOS/Linux native execution remains unverified.

Product decisions: [foundation](../docs/ide-foundation.md).
Feature checklist: [roadmap](../docs/ide-roadmap.md).
