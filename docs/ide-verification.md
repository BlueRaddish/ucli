# First IDE verification

Windows x64 development slice, December 16, 2026.

`python tools/ide.py build` checks JavaScript syntax/manifest data and assembles
the extension. `python tools/ide.py check` drives the real VSCodium editor,
extension API and webview DOM in an isolated project/profile. The final run
passed **23 checks**, with unchanged implementation sources during that run.
Dark, light, narrow and agent-work screenshots were visually inspected.

Local evidence: `.build/ide/qa-20261216T191607/receipt.json`, `host.json`,
`restore.json` and four PNG captures. The receipt records source SHA-256 values;
the official editor archive identity is retained in
`.build/ide/vscodium/ucli-upstream.json`. Subsequent checklist-only edits update
milestone checkboxes and are copied into the delivered build; they do not change
the tested extension behavior.

The route covers native file saving, rendered checklist preview, exact local
prompt persistence, empty/duplicate activation, literal untrusted text,
multiline composition, navigation/close/restart draft recovery, explicit source
selection, separate new-draft retention, native terminal inspection and stale
terminal action refusal. It includes actual light/dark and narrow rendering,
private-desktop window isolation and unchanged foreground/clipboard sequence.

Retained earlier failures separate product findings from checker problems:
the archive executable is `VSCodium.exe`; preview detection needs the actual
webview type; Electron's isolated webview requires its own CDP target; VS Code
test mode uses in-memory state, so restart proof uses a normal-profile QA driver;
Python's subprocess STARTUPINFO ignores lpDesktop, so the final launcher uses
native CreateProcessW. A real independent-draft loss was fixed and covered.
Earlier receipts remain failed; they are not overwritten by the passing run.

No live provider account, model inference, quota, native-agent task completion,
voice or cloud/multidevice acceptance is claimed. The old Go model layer and
other projects' running services/settings were untouched. Windows is the only
native host verified for this IDE slice.

See [IDE instructions](../ide/README.md) and [the feature checklist](ide-roadmap.md).
