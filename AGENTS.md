# UCLI contributor instructions

Current direction: UCLI owns continued IDE/agent/assistant development from the
earlier related projects. Preserve their existing source and installations.
The first IDE uses VSCodium/Code-OSS plus `ide/extension`; the owner deferred the
old CLI model integration. Do not make the IDE depend on that layer. Read
`ide/README.md` and `docs/ide-foundation.md`; use `python tools/ide.py check`
for IDE changes and retain the Go verification route for Go changes.

UCLI is experimental. Prioritize comfortable discovery, saved work, explicit
permissions and honest capability reporting. Unsupported, unavailable and unknown
are different states. A fixture is not provider admission.

Read the affected module's README, the relevant shared contract and
`CONTRIBUTING.md`. Keep changes narrow and use an isolated branch. Discuss shared
API, state-format, permission and account-binding changes before modifying their
consumers. Reuse the existing standard-library test and verification tools.

Keep commits small and focused on one coherent change. Commit completed,
verified steps as development proceeds; do not collapse a development session
into a single delivery snapshot. Keep private history and evidence out of public
commits, and report any required history sanitization explicitly.

Preserve independent account/model/effort pins, durable command replay and unknown
outcome guards. A child process is not an OS sandbox. A timeout or local process
exit does not prove remote cancellation. Never widen permission or weaken an
admission check to obtain a passing test.

Use synthetic accounts and disposable homes. Do not start real sign-in, inference,
downloads or other external side effects unless the task explicitly authorizes
them. Never copy native credential stores, tokens, account identities, device
codes or private prompts into source, fixtures, receipts or public discussions.

Follow `docs/verification.md`. Report the actual commands, failures and skips,
including unexecuted provider or host paths. Keep raw local proof in ignored
`.build` directories; inspect and redact anything proposed for publication.
