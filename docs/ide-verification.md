# IDE verification

## Windows development preview 0.19.0

December 20, 2026. VSCodium passed 227 checks on the final source at `.build/ide/qa-20261220T022717/receipt.json` with the 0.16.0 opt-ins. Node passed 391 tests using `node --test --test-concurrency=1 ide/tests/*.test.js worker/*.test.js`. Source hashes, clipboard and foreground window stayed unchanged during the editor run.

- Actual local child processes competed for one Codex account reservation and exercised recovery after an owner exited. Tests checked stale readings across aliases, failure to save a release, invalid paths and overlapping acquisition. The slot applies only within one editor storage location.
- Simulated transports verified that a blocked request can change the selection after review, without submitting the draft. A follow-up stayed on the original account. No live quota or provider behavior has been verified.
- The first serial run passed 388 of 390. Two older UI tests lacked a representative storage path and fingerprint. The storage check also obscured a warning about repeating an uncertain attempt. Checked that warning first, corrected the synthetic storage and added a test that missing storage still blocks new requests. The 27 remaining ranks are grouped in the 0.17.0 acceptance table.
- Added malformed Claude stream tests for early or late text, repeated results, model changes and unexpected tool calls. Native subscription login was skipped. The installed Claude Code client exercised observation hooks with a local responder.
- Also passed `node ide/tests/check_speech.js --acceptance`, `node ide/tests/check_sftp.js` and the five Python suites listed for 0.17.0. These used generated speech, Chromium, synthetic transfers, a separate local worker process and the signed recorder package. No physical device, independent worker host or paid service was tested.

## Windows development preview 0.18.0

December 20, 2026. Node passed 370 tests with `node --test --test-concurrency=1 ide/tests/*.test.js worker/*.test.js`. Windows VSCodium passed 227 checks at `.build/ide/qa-20261220T021706/receipt.json` using the 0.16.0 opt-in commands. Source hashes, foreground window and clipboard remained unchanged. The local SSH, generated speech and disposable Claude Code responder checks ran again.

- The Windows editor exercised all five prompt controls, reviewed the local-only permission change and selected the model again without losing the unsent draft or compatible effort. All five controls locked during the partial response. The loopback transport recorded three reviewed turns and no replay after restart.
- `python -B ide/tests/check_chat.py` checked the production webview in Chromium including long labels and 320-pixel width. Synthetic tests rejected stale controls, overlapping selections, changed accounts, versions, efforts and blocked quota. No live model requests, account access or physical audio checks ran. Ranks 27 and 36 still need live verification. See the 0.17.0 acceptance table for the 27 remaining ranks.
- The first run stopped at the Realtime review because the new local-only test policy correctly blocked it. The fixture now restores its original policy before testing a different flow. Voice visibly disables paid review while blocked. `python -B ide/tests/check_voice_realtime.py` and `node --test ide/tests/voice-realtime.test.js` passed.
- Codex CLI 0.179.0 generated the local protocol schemas with `codex.exe app-server generate-json-schema --out <proof-directory>` in a disposable home. Its temporary-path alias warning did not prevent schema generation. Matched steer and interrupt fields against those schemas. Simulated stdio tests covered pending events, late and mismatched acknowledgements, failed saves and an interrupted final result. No live steering, remote stop or native account has been verified.

## Windows development preview 0.17.0

December 20, 2026. Node passed 350 serial tests. VSCodium passed 223 checks with unchanged source, foreground desktop and clipboard at `.build/ide/qa-20261220T020118/receipt.json`. Use the 0.16.0 opt-in commands. Also run `node ide/tests/check_speech.js --acceptance`, `node ide/tests/check_sftp.js` and the Python checks in `ide/tests/check_chat.py`, `ide/tests/check_voice_realtime.py`, `companion/check_devices.py`, `companion/check_handoff.py` and `companion/check_recorder.py`.

- The installed Claude Code client used the local responder to create a subagent task, acknowledge an owner change, request a write and stop. The native team pane displayed the owner and the historical tool request. Assignment is a window-local observation. Tests cover ambiguous members, failed updates and late turns. The responder supplied the messages. No provider credentials, inference or native approval were used.
- The Windows speech check compiled the helper and rendered each icon without installing a tray listener. It checked a 240 ms fade, an interrupted transition and a timer rollover. Generated audio and 38 modifier transitions exercised the controller. Physical shortcuts, the tray on the interactive desktop, speakers and microphone remain unverified.
- Two failures during quiet hours were logged and deferred. Ending quiet hours produced a grouped message and consumed the held items. Opening the log checked the count and omitted titles. Windows banners and sound remained disabled.
- Separate checks passed for desktop and mobile layouts, handoffs, pairing, five-minute audio, offline recovery, 128 recorder states, a standalone worker receipt and SFTP handling. The Android packages match the previously tested emulator builds.

### Open acceptance work

The preview has 57 checked ranks. This table groups the remaining 27 by the evidence needed to close them. It includes work that still needs implementation or changes after live testing. A test here can use disposable accounts and generated prompts. Keep identifiers, credentials and prompt bodies out of published results.

| Ranks | Next end-to-end check | Evidence still missing |
| --- | --- | --- |
| 15, 21, 26–32 | Read-only native session | An authorized test profile must return an exact model and account, accept a reviewed turn, stream it and resume the same thread. Check duplicate sends, independent pin changes, stop and restart against the native record. Check one real permission handoff in the original client. |
| 34–37, 39–42 | Additional providers and accounts | Repeat with a second provider and isolated profiles. Check real usage pools and resets, overage policy, reviewed fallbacks and model advice. Antigravity and Meta Muse remain outside integrated execution until each capability passes. Paid API validation needs its own spending authorization. |
| 20, 58, 59, 61 | Physical Windows controls | Check Windows banner and audible cue delivery, the real keyboard chord alongside ordinary shortcuts, indicator timing, device selection, headset removal, microphone recovery and competing capture. |
| 65, 66 | Live speech and phone audio | Check an expressly approved Realtime connection, billing and disconnect. Test actual phone and Bluetooth audio, locked-screen interruption, repeated gestures and long transfers. |
| 77, 84 | Identity and Android | Verify an authorized GitHub identity and a supported settings sync store. Prove update, mute, revocation, notifications and recovery on a physical device. Background delivery and production signing are open. |
| 79, 80 | Independent worker | Use a separately powered machine with its own authorized job and limits. With the desktop offline, verify a scheduled claim, a missed occurrence, a result and a loss of contact. Reconnect and compare exact receipts without restarting work. |

## Windows development preview 0.16.0

December 20, 2026. Node passed 348 serial tests. VSCodium passed 218 checks with unchanged source, foreground desktop and clipboard at `.build/ide/qa-20261220T015013/receipt.json`.

- Use the 0.12.0 commands and enable the opt-in [SSH](ide-remote.md#verification) and [native client](ide-native.md#installed-client-with-a-local-responder) checks alongside generated speech. Run `node ide/tests/check_ssh.js`, `node ide/tests/check_playback.js` and `node ide/tests/check_claude.js $env:UCLI_CHECK_CLAUDE` separately. No production dependency is required for the local SSH test server.
- The SSH harness initially hit Windows private key permissions. It now restricts the newly created empty fixture directory to its owner before writing the temporary identity. Windows OpenSSH rejected a wrong server key and unrelated client identity. The editor reopened the same local document without another read, authenticated two separate shells without replay, loaded the forwarded HTTP page and released its listener on tab close. This used a loopback host with a fixed shell banner.
- The installed Claude Code client emitted native running, input-needed and ended events for the same prompt. A local responder requested a synthetic write, which never occurred. An early team fixture assumed a fixed request order. The revised fixture distinguishes the coordinator and child by their explicitly limited tool lists. The team pane links the member to a task report and a past permission request. It cannot confirm current assignment, account identity or authorization.
- The local BM25 model handled an empty result, returned a matching saved note, highlighted its source and handed the reviewed text to a draft once. Two Windows speech synthesis and recognition round trips checked alerts and replies in memory. Quiet hours, replay suppression, stopping, muting and lock contention passed without physical audio.
- Use `python -B companion/build_android.py --paired --debug` and the [Android checks](../companion/README.md#silent-android-alerts). API 35 accepted the same-signer update from development version 1 to 2, retained the UID and passed two cold launches. The emulator recovered its pairing after a broken forward. Notification permission, quiet hours, count-only delivery, repeated sync, mute, revocation and WAV transfer passed. The Windows editor verified paired and desktop routes, silent read receipts and cancellation of a Voice claim.
- Live inference, provider access, physical device behavior, unattended operation on a second host, background push and release signing remain unverified.

## Windows development preview 0.15.0

December 20, 2026. Node passed 340 serial tests and VSCodium passed 193 checks at `.build/ide/qa-20261220T012752/receipt.json`. Run the 0.12.0 build, editor and Node commands plus `python -B ide/tests/check_voice_realtime.py`.

- In the editor, the Realtime panel displayed its separate billing warning and turn limits. Cancelling the native review before key entry restored local Voice with the Agent draft intact. Windows then recognized a generated phrase and a transferred WAV.
- Headless Chromium checked control states, selection retention, low-width layout, Escape, local transcript recovery and literal reply rendering. Synthetic host tests stopped capture on project, policy, focus and visibility changes.
- Seven Windows helper runs exercised local WebSocket behavior, including redirects, broken connections and a full simulated text reply to 100 ms of generated silence. No live TLS handshake, external endpoint, API key, billing, microphone or speakers were tested. Live events can differ from the fixtures. Rank 65 remains open.

## Windows development preview 0.14.0

December 20, 2026. Node passed 306 serial tests and VSCodium passed 190 checks at `.build/ide/qa-20261220T011427/receipt.json`. Use the 0.12.0 commands, plus `python -B companion/check_devices.py`, `python -B companion/build_android.py --paired --debug` and `python -B companion/check_android.py --paired --wav`.

- Rejected a text-only plan when tools were required. The local model picker explained the user's temporary quality preference, effort and lower preset cap. Cancelling left the original settings in place. The service supplied synthetic metadata only.
- Chromium sent a generated five-minute WAV and verified the exact receipt. The Android document picker opened a generated quarter-second file in a disposable API 35 emulator. The initial revocation check tried to click a button after automatic sync had already removed it. The revised check requires the worker grant, shared content and sync action to disappear. The rerun passed upload, pairing, sync, read, revoke and both cold launches.
- The real Windows editor invited a disposable HTTP client. After confirmation the worker transferred the generated WAV through a private pipe and Windows speech appended the recognized text to the transcript. The draft stayed unchanged and the invitation was consumed. These tests used separate audio samples on the emulator and Windows. Physical phone capture, Bluetooth, lock-screen continuation and a long transfer over a phone connection remain unverified.
- The editor receipt includes launch-to-host-ready, webview draft acknowledgement and restart-through-recovery times. These are single observations with the emulator running. Provider latency and comparative benchmarks remain unmeasured.

## Windows development preview 0.13.0

December 20, 2026. Repeat the 0.12.0 Windows and Node commands and run `python -B ide/tests/check_chat.py`. Node passed 288 tests. VSCodium passed 184 checks at `.build/ide/qa-20261220T010250/receipt.json`.

- Asked a separate CLI process to open a model connection review in the selected project. A different project was rejected. The Windows editor required approval, opened the actual picker and returned only a dispatch receipt.
- Stored a local note, generated an offline digest, opened the cited line in the saved briefing and reviewed a draft handoff. A second handoff was unavailable. This tests source-linked excerpts without a model call.
- The Agent pane displayed a partial code block as inert text. A split Unicode reply finished while the next draft and expanded prompt stayed intact. The interrupted request showed the stop request and an uncertain result in its timeline. Search and a cancelled history review sent nothing. The timeline and answer survived restart.
- Offline Chromium checks covered selection, scroll position, draft updates, code copying and permission denial with a replacement clipboard. Native clipboard transfers, live providers and actual provider tool events remain unverified.

## Windows development preview 0.12.0

December 20, 2026. The serial Node suite passed 273 tests. The Windows editor passed 173 checks at `.build/ide/qa-20261220T005355/receipt.json` with generated speech and the local test listener. Reproduce with `node --test --test-concurrency=1 ide/tests/*.test.js worker/*.test.js` and `$env:UCLI_CHECK_SPEECH='1'` followed by `python tools/ide.py check`.

- Exercised personal effort and output defaults, a named local preset, a one-prompt change and follow-up. The temporary server saw the confirmed limits of 2,048, 512 and 512. An interrupted reply persisted without replay. This verifies the actual controls and local attempt state, with synthetic responses. Live accounts, execution and quotas are still open.
- Reviewed a reply bound to one simulated question, saved a private note, confirmed the alert remained unread, edited only the captured text selection, opened reminders and appended a transcript to a draft without sending. No microphone, speaker or global key capture was used.
- Fixed the mounted Windows path lookup after the native final-path operation returned UNKNOWN on an existing hub. Read the actual project hub, prepared the required project worklog through the validator, published it once and verified the original Drive destination from a second process. This used the production publisher and canonical helper with a separate state directory and simulated editor choices. No other personal note was used. The failover cases use disposable fixtures.

## Windows development preview 0.11.0

December 20, 2026. Repeat the 0.10.0 Windows and Node commands, plus `python companion/build_android.py --recorder --debug`, `python -B companion/check_recorder.py` and `python -B companion/check_android.py --recorder`. The serial Node suite passed 259 tests. The Windows editor passed 164 checks at `.build/ide/qa-20261220T004450/receipt.json`, including clipboard and foreground preservation.

- The first test driver could not resolve the loaded adapter by drive-letter casing. It now requires a single case-insensitive match and verifies both consumers before connecting to the temporary loopback server. The editor declined a request, streamed two synthetic replies, interrupted the third and restored its uncertain result without replay. No live provider, personal daemon or account was used.
- Applied and reverted local Promptify edits with outcome, constraints and assumptions. A saved briefing required confirmation before speech. Cancelled without playback. Tests covered one-time reservations for paired results and local briefings. Physical speech output remains unverified.
- The first recorder launch test could not inspect the idle controls. Removed redundant view updates and repeated the test. Verified two Android emulator launches with microphone permission withheld, a separate APK with no Internet access, 128 interruption cases and byte-exact WAV import up to five minutes. No physical recording, Bluetooth, locked-screen capture, file picker or store signing was tested.

## Windows development preview 0.10.0

December 20, 2026. Repeat the 0.9.0 commands below and `python companion/check_devices.py`. The serial Node suite passed 250 tests without skips. The editor passed 151 checks with generated audio and disposable workspaces at `.build/ide/qa-20261220T003519/receipt.json`. The driver checked foreground focus and clipboard preservation.

- Queried connections, attempts, sessions, attention and workflows from a separate CLI. Requests for a different project were rejected. Inspected all six provider capability entries without requesting login or submitting any model turn.
- Reviewed identity and settings without connecting an account. Checked that native sound and desktop delivery controls start off. The sound helper loaded a PCM cue in memory. Banner visibility, actual playback, GitHub identity and a live settings store are unverified.
- Sent generated speech through the single-phrase recognizer. The first standalone test produced a transcript but exited abnormally. Explicitly releasing both speech event subscriptions and the audio source fixed the shutdown. Fixed a Windows path casing mismatch in the disposable audio fixture. The revised test checks interim hypotheses, a final phrase and successful process exit.
- Repeated Chromium pairing, delivery and retry, and the separate worker and read-only SFTP test. The Android dashboard assets did not change during this pass.

The [roadmap](ide-roadmap.md) lists the remaining hardware, identity, provider and hosting checks.

## Windows development preview 0.9.0

December 20, 2026. The editor passed 138 checks in `.build/ide/qa-20261220T002408/receipt.json` on the private test desktop. No QA window took focus and the clipboard sequence was preserved. The combined serial Node suite passed 221 tests without skips. Repeat the checks from a prepared checkout.

```powershell
node --test --test-concurrency=1 ide/tests/*.test.js worker/*.test.js
node ide/tests/check_sftp.js
node ide/tests/check_speech.js --acceptance
$env:UCLI_CHECK_SPEECH='1'
python tools/ide.py build
python tools/ide.py check
```

The editor exercised synthetic team and permission events through the installed hook protocol and the native webview. No Claude turn was submitted. Windows recognition retried the same generated audio with and without a vocabulary correction. The standalone test compiled the shipped Windows gesture filter and exercised timing and audio ownership without installing a global listener or opening an actual microphone.

A separate local worker process wrote a status report, result and receipt. The SFTP test read them through the read-only Git for Windows subsystem and checked the result fingerprint and occurrence. A forced interruption test preserved uncertain work across restart. The desktop file request used separate CLI calls and a real saved-file measurement with simulated editor approvals. Worker commands and their documentation live separately under `worker/` in the checkout. The VSIX includes only the reader.

The second-host, live identity, inference, physical input, device delivery and deployment gaps listed in the [roadmap](ide-roadmap.md) remain open.

## Windows development preview 0.8.0

December 20, 2026. Repeat the 0.7.0 commands below from this checkout. Node passed 194 tests with no skips. With generated WAV input, VSCodium passed 134 checks at `.build/ide/qa-20261220T001438/receipt.json`. The run used a disposable workspace on a separate desktop. Foreground windows and clipboard were preserved.

- Registered a single desktop action, approved its result from local control and denied replay after revocation. Separate tests invoked Node's real parser and interrupted an active check.
- Searched a session note, reviewed one matching line and cancelled without changing the Agent draft. An isolated copy of the PARA validator rejected a blank tag field in the old note template. Removing that field allowed preparation. Live publication from the editor remains unverified.
- Created, ran and inspected a local schedule. The first attempt stalled on a Save dialog for an untitled report. Assistant reports now open read-only. The test checks for a clean document and closes it. Temporary storage tests raced two claims and checked missed-run recovery.
- Exercised named workflow inputs and connections, preflight checks and list/map switching.
- Chromium verified reviewed pause and resume, alert notices and reply retry. Android API 35 passed installation, two launches, pairing, sync, read and revocation on the separate Devices build. Physical devices, background OS delivery and distribution are outstanding.

The [roadmap](ide-roadmap.md) describes the local acceptance scope. The 0.7.0 limitations for real subscriptions, paid traffic, physical audio, remote hosts and independent deployment still apply.

## Windows development preview 0.7.0

December 19–20, 2026. Run from the repository root on a prepared Windows host. The speech option generates a short local WAV using the installed Windows synthesizer. The editor passes it through the offline recognizer without using the microphone or playing audio.

```powershell
node --test --test-concurrency=1 ide/tests/*.test.js
node ide/tests/check_sftp.js
$env:UCLI_CHECK_SPEECH='1'
python tools/ide.py build
python tools/ide.py check
python companion/check_handoff.py
python companion/check_devices.py
python companion/build_android.py --debug
python companion/check_android.py
python companion/build_android.py --paired --debug
python companion/check_android.py --paired
```

The Node suite passed 160 tests with no skips. The Windows editor passed 120 checks with unchanged source at `.build/ide/qa-20261219T235857/receipt.json`. It preserved clipboard and foreground focus. This run covered saved SSH destinations without connecting, selected session history, the work map and compact view, workflow evidence and retry, generated speech and accepting and reverting a local Promptify rewrite. Git for Windows' SFTP server accepted a 128 KiB text file and the reader rejected oversized, binary and missing files over local pipes.

Chromium verified offline file handoffs and a separate live loopback dashboard including reply retry, target identity, scheduling, narrow layouts and revocation. Separate Android API 35 emulator runs verified development signatures at install and two cold launches for each package. The paired build also agreed on the approval characters, synced a result and read state, and cleared the board after revocation. The first paired run stopped at an Android keyboard diagnostic. The test now uses a virtual hardware keyboard with optional diagnostics. Android compilation still warns about deprecated APIs.

Live subscriptions, paid APIs, native interruption and resume, a real SSH host, global capture, physical audio and phones, OS notification delivery, hosting and release distribution remain unverified. Local protocol simulations exercise failure handling only. Inspect the [roadmap](ide-roadmap.md) for outstanding product work.

## Windows development preview 0.6.0

December 19, 2026. Run these separately in the prepared checkout.

```powershell
node --test --test-concurrency=1 ide/tests/*.test.js
python tools/ide.py build
python tools/ide.py check
python companion/check_handoff.py
python companion/build_android.py --debug
```

The Node suite passed 89 tests with no skips. The final Windows editor run
passed 105 checks with unchanged sources at
`.build/ide/qa-20261219T175258/receipt.json`. It used a private desktop and
disposable projects, verified restart recovery, preserved the clipboard and
checked that no QA window took foreground focus. Earlier runs timed out during
startup and shutdown while cross-builds were active. The tests now give the
editor more time to start and exit. An earlier concurrent Node run passed 63 of
64 checks because Edge held a profile lock. Cleanup now waits for process exit.

The Windows run used real local command execution and output, one-time draft
approval and replay rejection, browser screenshots and clicks against a local
page, cancellation and insertion of element context, the model picker, two
review tasks, pause, and idle voice controls. Check the dark, light, narrow,
browser-profile, workflows and voice images alongside the receipt. On hosts
without a supported browser, isolated browser checks are omitted.

The optional offline handoff check requires an existing Python Playwright
installation with Chromium. It reproduced a broken browser download, then
verified both reply and revision files, original IDs, invalid-file recovery
and fit at 360 and 1024 pixels. The Android development package passed v2
and v3 signature verification. Its build emits a deprecated API warning.

**Acceptance still open.** Model protocols and switching use synthetic
responses, including a disposable loopback streaming server. A paid API call,
real native subscription, microphone, headset, global shortcut, SSH server,
hosted worker, physical phone, release signature and device notification were
outside this run. The Go CLI uses separate synthetic verification. A test
count is independent of the ranked checklist.

## Recovery, launchers and keyboard navigation

December 19, 2026. Extension `0.4.0`. Follow [the IDE guide](../ide/README.md)
for the build, Node suite and Windows editor route. The six Node suites passed
33 tests. Two consecutive Windows runs passed 76 checks each at
`.build/ide/qa-20261219T164657/receipt.json` and
`.build/ide/qa-20261219T164744/receipt.json`. Both used the same frozen sources.
QA windows stayed on a private desktop and the clipboard sequence stayed unchanged.

Wait for **Saved locally** before closing Agent. A close while the composer
still displays **Saving draft…** can interrupt the last edit. The test waits
for the latest revision to reach workspace storage, closes the tab, and checks
the full draft including its last newline on reopen.

The editor saved a three-group layout through the native picker, reused the
live browser with its input, and restored the saved files and views in a fresh
process. A disconnected shell stayed closed until fresh shells were requested.
The next restore reused it. The test also checks project and pane cycling,
search across two projects, draft isolation, automatic checkpoints, narrow
controls and both review dialogs. It cancels a project action and explicitly
runs a different action in an isolated PowerShell profile. A tracked exit and
one line in the intended subfolder verify execution across restart.

Earlier runs exposed tab replacement during moves, asynchronous project
switching, delayed Agent focus and Windows path casing assumptions. The checks
verify the exact pane ID in each direction and wait for navigation to finish. Light, dark
and narrow captures are in the private test directory. Tests invoke navigation
commands directly. User keybinding overrides and native agent history remain
outside this route. No live provider turn, sign-in, macOS or Linux run.

## Projects, local control and attention

December 19, 2026. Extension `0.3.0`. Run the three Node suites and the native
editor route in the IDE README. The Node suites passed 14 tests. The full
Windows run passed 60 checks at `.build/ide/qa-20261219T152826/receipt.json`.
The implementation and checker stayed unchanged during that run. The private
desktop kept the QA windows off the foreground desktop and both the foreground
handle and clipboard sequence matched at the end.

The editor route opens two local folders with matching names. It checks
different project and Agent IDs, branch and local PR metadata, preview ports,
draft isolation, the actual named-pipe CLI, a shell proof file in the selected
folder, and real PowerShell command output and exit status. It sends synthetic
Claude hook payloads through the generated helper processes. Two notifications
produce one unread alert. Next unread selects the exact sibling terminal. The
inspector opens the edited file and Git diff and retains the scroll position.
A closed target falls back to activity, a stale CLI request fails and a fresh
process reopens both drafts and read states with control disabled.

Earlier runs exposed an active-terminal timing assumption and a repeated-layout
race that could move the Agent tab over Web. The final route verifies the shell
directory and all three positions after a repeated layout. Earlier receipts
remain separate. Screenshots cover the project rows, inbox and live activity
inspector across light, dark and narrow editor configurations.

The hook path was tested without a live Claude turn or sign-in. Actual provider
behavior, notification policy, native macOS/Linux support and long-running
agent sessions remain unverified. No Go behavior or provider adapter changed.

## GPL licensing and cmux selection preparation

December 16, 2026. Extension `0.2.1` changes licensing metadata and packaging;
it adds a source-backed feature selection document without implementing its
proposals. The real Windows route again passed **40 checks**, with frozen source,
at `.build/ide/qa-20261216T213606/receipt.json`. No editor UI implementation changed.

The GPL text was downloaded verbatim from GNU and the original MIT text retained.
A separate package inspection compared the actual VSIX entries to source:
`LICENSE`, `LICENSING.md`, `THIRD_PARTY_NOTICES.md`, `LICENSES/MIT.txt` and the
candidate checklist. The previous `0.2.0` VSIX fails this new packaging contract,
providing a negative control; the `0.2.1` package passes. The earlier package
remains a valid historical MIT build, not a failed GPL release. Local license
source hashes and package/delivery receipts are retained outside public source.

The source-backed checklist contains 24 unselected candidate IDs. Selecting
features, inspecting their actual upstream file licenses and implementing the
selected subset follow owner review. No cmux code or schema is imported here.

## CLI, Agent and Web panes

Windows x64, December 16, 2026. Extension `0.2.0`, implementation commit
`c957397`, passed **40 checks** through `python tools/ide.py check`. The frozen
receipt is `.build/ide/qa-20261216T200935/receipt.json`; no implementation or
checker source changed during that run. `python tools/ide.py install` then
installed the built VSIX through the editor's own CLI and read back
`blueraddish.ucli-ide@0.2.0`. The VSIX identity is in `.build/ide/installed.json`.

The route retains the first milestone's file/chat/draft/inspection coverage and
adds actual shell command execution from an editor tab, Workspace navigation,
keyboard URL entry, invalid-scheme refusal, a real local HTTP page, native link
and Back navigation, three native editor groups, live shell/browser reuse,
preserved browser input, pane recreation and shell-exit recovery. Recovery
checks actual process liveness and one native terminal tab, rather than treating
cached API handles as running shells. The final run had 18 QA windows on private
desktops; foreground and clipboard were preserved. Dark/light wide Workspace,
three-pane and narrow captures were visually reviewed.

Retained failures include CDP auto-attachment pausing new browser targets,
synthetic DOM clicks failing to focus native browser controls, and stale terminal
API handles after their shell processes exited. The checker now connects directly
and uses real CDP pointer input for native browser controls. UCLI prunes its owned
CLI reference only when the process is confirmed absent; unknown status preserves
the process. A cached dead API handle can remain in the pinned editor's raw
terminal list, while UCLI shows its terminal closed and opens a fresh shell.

The existing user's editor window was preserved during installation; reload it
to activate the new extension. Native provider inference and authenticated public
websites were not exercised. Other host platforms remain unverified. No cmux code
was copied, no project license changed and no branch was pushed or landed.

## Initial editor foundation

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
