# Native protocol profiles: 2026-10-22

This review adds exact installed Windows amd64 identities to the native execution
admission table. It does not change the download catalog, account authorization,
permission mapping, model selection, or terminal-outcome rules. An admitted file
still needs fresh account, capability and effective-configuration checks.

| Runtime | Version | SHA-256 |
| --- | --- | --- |
| Codex | 0.163.0 | `2692c8c7bb2cf8b0aefe638741fc90236f4b824c59578ce84994f9de58200993` |
| Claude Code | 2.1.304 | `019e5174d5d954585edb1a946fe280e44a973050b4897034adf0e16306f85fdd` |

Previously admitted Codex 0.162.1 and Claude 2.1.299 identities remain available.
The Claude downloadable catalog remains 2.1.299. A newly installed file does not
inherit another build's review. Discovery evidence does not replace an execution
pin; explicit connection relinking remains a separate application operation.

## Codex evidence and bounded change

The installed 0.163.0 executable generated 452 experimental JSON schema files
without a user turn, using an isolated empty native home. The prior 0.162.1
schema had 447. Structural comparison excluded descriptions and schema titles.
Account, capacity, model-list, effective-config, thread-start and turn-response
shapes used by this adapter are unchanged. `TurnStartParams` only adds optional
`retain` to nested `TurnToolOutput`; UCLI's text input does not use that variant.
The reviewed [0.163.0 protocol schema](https://github.com/openai/codex/tree/rust-v0.163.0/codex-rs/app-server-protocol/schema/json/v2)
is the compatibility reference, rather than a claim that all new features work.

The [feature definitions](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/features/src/lib.rs)
add `async_compaction`, disabled by default. UCLI explicitly disables it and
requires literal false in effective configuration for the new profile, preventing
an inherited setting from starting background model compaction. The old profile
receives no unknown feature flag. The reviewed provider implementation is byte
identical across the two tags: SHA-256
`93ce6cd0a65477dff89545b8b48853455da0654c4bcc5a1092596d88d9dfe25c`.
The pinned ChatGPT backend and API-key refusal are unchanged.

The new `thread/readState/changed` notification concerns durable read receipts.
Its [publisher](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/app-server/src/request_processors/thread_read_state.rs)
returns before publication when `config.ephemeral` is true; UCLI requests an
ephemeral thread and never calls read-state update. No new execution-message
exception was added. Source SHA-256:
`21084850835d150596ef4652c267161d75bc2ed1d825714f19393a9d060f7a2e`.

## Claude evidence and bounded change

The official [2.1.304 manifest](https://downloads.claude.ai/claude-code-releases/2.1.304/manifest.json)
was verified with Anthropic's [documented signing key](https://code.claude.com/docs/en/setup),
fingerprint `31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE`, in an isolated keyring.
Its Windows x64 identity matches the installed 293,227,168-byte binary; Windows
Authenticode was valid. No native binary was downloaded.

Hidden isolated `--safe-mode --help` checks on both versions confirm the managed
flags remain present. Installed program inspection found the same initialization
identity/model/permission envelope and the reviewed `system/ui_invalidate`
schema. Execution now validates that known render-cache notification with the
same bounded, session-bound helper used by metadata discovery. It grants no tool
authority, emits no private payload and cannot establish completion. Inspection
reports the version matched by the exact file profile, including older files.
No proprietary implementation is copied into this repository.

## Verification limits

Focused offline package tests and vet cover retained/current profile matching,
wrong hash/version/platform refusal, current-only configuration enforcement and
owned child fixtures with valid, mismatched, malformed and EOF-only Claude UI
metadata. These are synthetic protocol checks, not successful model requests.
Current-device native inference and packaged release verification are separate
release checks. Non-Windows execution has not been admitted by this update.

## Terminal item summary correction

The first final-device Codex request at source `9b0a26a` emitted the requested
marker but remained unknown: the reducer incorrectly required a nonempty
terminal item list to repeat every observed live item. That failed receipt and
its unknown fence remain retained; the source review below does not reclassify
the attempt or establish a successful live request.

Both exact reviewed protocol tags define optional `Turn.itemsView`, defaulting
to `full`, with literal values `full`, `summary` and `notLoaded`. The terminal
emitters in [0.162.1](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/app-server/src/bespoke_event_handling.rs#L1323)
and [0.163.0](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/app-server/src/bespoke_event_handling.rs#L1326)
construct exactly one `last_agent_message` with view `summary`, or an empty list
with view `notLoaded`. They do not repeat streamed user, reasoning or tool items,
and do not include every earlier assistant message. The
[0.162.1](https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/app-server/src/thread_state.rs#L199)
and [0.163.0](https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/app-server/src/thread_state.rs#L202)
trackers select the latest completed assistant item with nonblank text and phase
`final_answer` or absent/null phase. Later blank, commentary or partial-answer
messages do not replace it. The schema's phase literals are `commentary`,
`partial_answer` and `final_answer`; absent/null retains legacy compatibility.

The narrow acceptance contract is native-only and view-aware: a summary must be
exactly that latest eligible completed agent item, with matching ID, text and
phase. Each observed message and auxiliary lifecycle must already be settled;
thread/turn identity, status, no-error and nonempty-output requirements still
apply. Summary metadata cannot authorize tools, change the model, create output
or settle a missing terminal notification. Unknown/malformed views, mismatched
summary contents and unsettled live items remain refused. Explicit `notLoaded`
requires an empty list. Full and legacy omitted-view handling retain their
existing completion guards; arbitrary subset acceptance is not the contract.

Review evidence is retained privately under
`.build/current-device-admission-audit/terminal-item-review/source-receipt-v2.json`.
The exact 0.163.0 emitter source SHA-256 is
`7ac4d1bf125375c27018d7b0f5741d0bda1673bee147e5b196f61fe01e8280de`;
the 0.162.1 emitter SHA-256 is
`f1efb61fb5227a2eb643033f1a95970d256f79d1973df9fc65880bcbba6d2754`.
This is a source-supported correction with separate fixture and release checks,
not proof of another native call.


## 2026-11-15 exact-device review

This review adds only the following Windows x64 identities; prior reviewed
profiles and the separate acquisition catalog remain unchanged:

| Runtime | Version | Executable SHA-256 |
| --- | --- | --- |
| Codex | 0.167.2 | `6f65c42e3769209976cce097a400720b5d877e1d24ec8bb6272bf0f02d5e0fd7` |
| Claude Code | 2.1.323 | `5064e6e0572dca86257363ca04d48653eef20ef27f1bd04b504ed7199ed3fd13` |

Installed Codex generated its schemas using an empty operational home. The
structural comparison with 0.163.0 leaves `model/list`, `config/read`, thread-start
parameters, token-usage notifications and warning notifications unchanged. New
optional initialization capabilities, account variants, image/audio fields and
error enums do not widen UCLI's admitted authentication, input or event paths.
The [0.167.2 terminal emitter](https://github.com/openai/codex/blob/rust-v0.167.2/codex-rs/app-server/src/bespoke_event_handling.rs#L1402)
and [final-message tracker](https://github.com/openai/codex/blob/rust-v0.167.2/codex-rs/app-server/src/thread_state.rs#L240)
retain the singleton-summary contract described above. Unknown critical events
still refuse completion; this review introduces no stream-parser exceptions.

The [tagged feature declarations](https://github.com/openai/codex/blob/rust-v0.167.2/codex-rs/features/src/lib.rs)
add startup plugin prefetch and optional shared MCP/runtime-agent behavior, and
change tool-catalog defaults. This exact profile disables plugin prefetch, shared
MCP connections and tool-list updates, early app-resource discovery, runtime-agent
registration, agent-message wakeup, inherited subagent environments, incremental
tool catalogs, deferred tool world state and inherited prediction tools. Effective
configuration must confirm literal `false` for every override before a user turn.
Async compaction remains disabled on both 0.163.0 and 0.167.2; 0.162.1 receives no
unknown feature switch. Endpoint, native-account identity, executable hash,
permissions and two-process configuration preflight remain independently checked.

Claude's official [2.1.323 release manifest](https://downloads.claude.ai/claude-code-releases/2.1.323/manifest.json)
matches the installed 367,634,080-byte file. Its detached signature verifies with
the previously documented Anthropic signing fingerprint
`31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE`. Isolated native help and bounded installed
program inspection retain safe-mode, explicit setting sources, strict empty MCP,
tool controls, session identity, model and permission confirmation, and SDK
initialization/catalog fields. The public
[CLI reference](https://code.claude.com/docs/en/cli-reference) documents auth-status
exit codes and configuration-directory metadata; the
[SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript) describes
initialization and supported-model metadata. No proprietary source is copied
into this repository. Older Claude 2.1.299 and 2.1.304 bindings remain valid.

A changed native executable does not silently replace an existing connection's
execution pin. Only an explicit reuse/relink action can adopt a reviewed build
after fresh same-account inspection. Ordinary cached listing and status refresh
cannot establish that authorization. Unsupported versions now explain that the
warning is UCLI adapter compatibility, not sign-out; signing in again cannot
supply missing protocol support. Diagnostic display accepts only a bounded numeric
version and platform, never a path, hash, account identity or native payload.

Private evidence is retained under `.build/selection-login-20261115/`: exact
native inventory, schema hashes and structural comparison, tagged source hashes,
manifest verification, red/green regression receipts and separate zero-user-turn
inspection receipts. The first GPG tooling attempts retained their path/socket
errors; the isolated fingerprint and detached-signature checks subsequently
succeeded. Offline fixtures, metadata inspection, and any later packaged user
turn are separate evidence scopes. No newer version or additional platform
inherits admission from this review.
