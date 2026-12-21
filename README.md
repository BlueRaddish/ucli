# UCLI

<p align="center">
  <img src="assets/logo/ucli-loaf-outlined.png" alt="UCLI Loaf cat logo" width="240" />
</p>

[UCLI](https://github.com/BlueRaddish/ucli) is becoming a personal IDE for code, conversations and agent work. Continued development from the earlier CLI, RaddishHub, ParaDesk, Murmur, cly and msesh projects now belongs here; those projects and working installations remain preserved.

**0.20.0 development preview** · [Open the preview](docs/ide-preview.md) with `python tools/ide.py preview --roadmap` on a prepared Windows checkout. **Ctrl+Alt+Shift+T** opens the tools picker. The preview adds model and account selection, isolated browser profiles, parallel reviews, local dictation and [paired devices](docs/ide-devices.md). Live providers, voice hardware and physical devices still need acceptance checks. The [offline phone companion](companion/README.md) uses file transfers.

[**Real-world testing checklist**](docs/ide-remaining.html) · Open the local HTML file in a browser to see the remaining work, mark setup areas ready or deferred and prepare a handoff. On a trusted Windows checkout, `python tools/ide_setup.py prepare` creates shortcuts for the available preview and supported signed clients under `.build/ide/setup`. The login shortcuts require confirmation and use separate test profiles. Run `python -B tools/check_ide_setup.py` with Playwright Chromium for offline checks.

UCLI IDE 0.4.0 adds workspace recovery, saved layouts, project commands and local prompt search. Press **Ctrl+Alt+Shift+U** to open the workspace or **Ctrl+Alt+Shift+F** to find a saved prompt. The IDE also includes a Projects sidebar, an activity inbox, live shell output and opt-in local pane control. Use **Ctrl+Alt+Shift+I** to jump to the next unread item. The [IDE guide](ide/README.md) explains tracked commands, optional Claude Code hooks and the local CLI.

The IDE uses the open-source Code-OSS editor through VSCodium, with CLI, Agent and Web panes and a reusable three-pane layout. The owner deferred the old CLI model integration: the stable 0.4.0 build saves prompts/drafts locally and opens native agent terminals directly. Model connections, the assistant, voice, memory, scheduling and cloud work follow the [ranked project roadmap](docs/ide-roadmap.md).

## IDE quick start

```sh
python tools/ide.py setup
python tools/ide.py launch --roadmap
```

Python and Node.js are required for setup. The first portable build and consuming verification route are for Windows x64. See [IDE instructions](ide/README.md) and the [foundation decision](docs/ide-foundation.md). The original Go CLI remains available below as reference and existing functionality.

This repository is a clean public source checkout for people deciding whether to try the local interface or contribute to its development. No public binary release is promised, and no private development history or host verification evidence accompanies this checkout.

## Quick Start and Building

UCLI requires Go `1.27.2` and uses the Python `3.13` standard library for build and verification scripts. You can explore the interactive interface immediately in demo mode, which creates isolated local state and simulated agent responses without using any AI quota:

```sh
go run ./cmd/ucli --home .build/demo-home --demo
```

Type a prompt and press `Enter` to receive a simulated local reply. Press `Tab` to discover actions, run `/models` to browse model choices, or run `/sessions` to inspect saved activity. The demo uses no provider quota.

To run the repository checks and package binaries from a single command, invoke the developer runner with your Go executable path:

```sh
python tools/dev.py all --go PATH_TO_GO --jobs 1
```

Packaged outputs are written to `.build/bin/ucli-windows-amd64.exe` (Windows), `.build/bin/ucli-linux-amd64` (Linux), and `.build/bin/ucli-darwin-arm64` (macOS). These cross-builds verify that the source compiles cleanly for each target, but they are not native host proof.

## Terminal Interface

The fixed rich header shows the static cat mascot, version, and task context, while the framed bottom editor places notifications above the input box and the active model and working path below it. `PageUp` and `PageDown` scroll the output body. `Enter` submits a nonempty prompt, `Alt+Enter`, `Shift+Enter`, or `Ctrl+J` adds a newline, and an empty `Enter` never starts work. Restored unfinished text is editable, and paste or voice input inserts reviewable literal text without auto-submitting. `Tab` discovers actions and completes slash commands, and `/send` provides an explicit submit equivalent. Display flags preserve layout and input: `--no-color` and `NO_COLOR` strip color only, `--no-motion` keeps cats static, `--ascii` switches only cats to ASCII, and `--plain` uses the static line interface. Additional interface details are in [internal/cli/README.md](internal/cli/README.md).

Startup and native admission checks still run synchronously. After a prompt is admitted and saved, the rich shell returns to editing and menus while an in-process worker owned by this UCLI invocation runs it. Pressing `Enter` on a task that is already working saves the next prompt without queuing, steering, or sending it. `/sessions` inspects saved activity, and `/stop` requests a stop only for active work on the selected task owned by this process. Pressing `Ctrl+C` twice within the two-second confirmation window exits and requests a stop for this invocation's workers, as does closing UCLI. There is no detached service or promise that work survives terminal or process closure. See the [terminal UI research](docs/terminal-ui-research.md) for design context rather than usability evidence.

## Local Storage, Workflows, and Voice

Local state is persisted in SQLite, covering saved tasks, drafts, and results. Each task tracks its requested model, account, and effort settings independently, supported by replay protection, search and paging, explicit backups, and backed-up schema migrations. Core design boundaries are described in [docs/architecture.md](docs/architecture.md).

You can validate and inspect workflow definitions locally using `workflow check` and `workflow view examples/review.workflow.json`. These commands only validate and display the graph; they never execute a workflow. Optional local voice input starts only on explicit request and inserts reviewable text into the composer rather than sending automatically. Only synthetic voice fixtures are tested today; real microphone hardware, ASR quality, and backend downloads remain unverified.

## Native Sign-In and Execution Boundaries

`/models` is cache-only and lets you inspect blocked entries without changing the current selection. Instead of generic not-ready labels, rows report specific saved states: check connection, app check needed (unknown compatibility), sign in required, reconnect account, refresh model list, disabled in native CLI, fixed effort unsupported, effort not verified, or catalog only/no sending. Available or selected status reflects the saved catalog only, never proving live execution or quota and never guaranteeing an independently pinned account. Claude rows come from discovered native metadata rather than a hardcoded alias list and require a compatible reviewed build. AGY is catalog-only with no verified sign-in or task execution; GitHub reads local `gh` identity with no AI models, hosted UCLI account, or cloud sync. Credentials stay with native clients. See `ucli login codex`, `ucli login claude`, `ucli login github`, and [docs/native-signin.md](docs/native-signin.md).

Prior bounded native checks on Windows x64 completed small read-only requests with Codex `0.163.0` and Claude `2.1.304`. That provides evidence for those reviewed builds and requests, not universal model, account, or OS admission, and not proof for this new worker integration. Native execution remains experimental. The `read-only` default disables native tools, while explicit `--permission sandbox` grants full local computer access through the native client without added OS isolation. Unknown outcomes remain guarded: native reconciliation is unavailable, and UCLI does not blindly retry. Follow-up prompts send only the new input into fresh native sessions without automatic provider conversation memory. `auto` currently selects the default supported model at its lowest supported effort. Account cycling, provider quota reservations, workflow execution, and a background model/effort decision agent remain future work.

## Contributing and License

Contributions are welcome, especially on small issues, offline protocol fixtures, task recovery, cross-platform portability, and terminal usability. See [CONTRIBUTING.md](CONTRIBUTING.md), [docs/verification.md](docs/verification.md), and [docs/next-development.md](docs/next-development.md) before opening a pull request.

Released under **GPL-3.0-or-later** ([LICENSE](LICENSE)), copyright 2026 BlueRaddish.
The [licensing page](LICENSING.md) explains the preserved prior MIT grant,
third-party notices and compatible cmux reuse. Review the
[cmux feature candidates](docs/cmux-feature-candidates.md) before choosing the next implementation slice.
