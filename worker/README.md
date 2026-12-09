# UCLI host worker

This optional command runs on a separate, owner-controlled computer. Its schedule can continue while the desktop IDE and personal devices are offline. The worker host must stay powered on with the process running. UCLI installs no service, opens no listener and accepts no incoming jobs. It never invokes a shell, downloads weights, reads desktop credentials or sends a result to another device.

Use Node.js 24 and a private, local folder on a single host. Run the worker as a dedicated, nonadministrator OS user. This account's filesystem permissions authorize the workspace. Restrict the parent directory to that user, including its Windows ACL. Do not use a shared drive, synchronized folder, repository, symlink or folder writable by other users. POSIX workspaces are created with mode 0700 and files with 0600. The host and its trusted owner control all local files. An approval hash detects changes but cannot authenticate someone who can edit the workspace.

## Run a local report

On the worker host, open a terminal at the checkout root. Choose one regular UTF-8 file of up to 16 KiB, without links, and an absolute **new** workspace path under an existing private folder. This example uses PowerShell. Substitute your paths.

```powershell
node worker/cli.js init C:\Worker\report --input C:\Worker\brief.txt --mode local
node worker/cli.js review C:\Worker\report
```

Initialization snapshots the selected text once. Later changes to the source file stay outside the job. Review prints the **full private snapshot**, settings, workspace and approval fingerprint. Check them on the host before continuing. Keep the review terminal private.

```powershell
node worker/cli.js run C:\Worker\report --approve APPROVAL_FROM_REVIEW
node worker/cli.js status C:\Worker\report
```

Local mode counts lines, words and UTF-8 bytes and records the input digest. It performs no inference. Read `run-0001/result.txt` and `run-0001/receipt.json` under the new workspace. Invoking the approved job again verifies the existing receipt. A new intentional execution needs its own workspace and approval.

## Schedule on the worker host

Choose a future UTC start. This example schedules three local reports one hour apart. Each has a two-minute start window.

```powershell
node worker/cli.js init C:\Worker\scheduled --input C:\Worker\brief.txt --mode local --start 2027-01-15T09:00:00Z --every 3600 --count 3 --grace 120
node worker/cli.js review C:\Worker\scheduled
node worker/cli.js run C:\Worker\scheduled --approve APPROVAL_FROM_REVIEW --watch
```

- **Without** `--watch`, the process handles due or missed work and exits when the next occurrence is in the future. **With** `--watch`, it waits on this host until the finite schedule ends or a failure needs review. Run it from a persistent host session. An ordinary SSH shell can close on disconnect. No background persistence or auto-start is configured.
- Supply only `--start` for one scheduled run. Recurring schedules allow 2–128 occurrences. Intervals are 1–604800 seconds for local reports and 60–604800 seconds for Ollama. Grace is 1–86400 seconds, at most the interval. It defaults to 60 seconds for a single occurrence or the smaller of the interval and one day for repeats.
- The host clock determines deadlines. An expired occurrence gets a missed receipt without any catch-up request. A restart checks elapsed occurrences on the same timeline. No host process means no heartbeat or live notification.
- Stop with Ctrl+C. A stopped wait has no new claim. Start the same approved command again to resume checking future occurrences. A claimed job with an unconfirmed outcome is never replayed.

## Optional local Ollama

Use the existing `ide/extension/models-ollama.js` alongside this directory. Supply only previously provisioned local weights and a service with cloud access disabled on `127.0.0.1:11434`. Verify that the service and its logs are appropriate for the text. Confirm the exact local model ID and full 64-character digest yourself before configuring it.

```powershell
node worker/cli.js init C:\Worker\answer --input C:\Worker\prompt.txt --mode ollama --model LOCAL_MODEL_ID --digest FULL_LOCAL_DIGEST --max-tokens 256 --max-total-tokens 256
node worker/cli.js review C:\Worker\answer
node worker/cli.js run C:\Worker\answer --approve APPROVAL_FROM_REVIEW
```

The entire snapshot is a single text prompt for each approved occurrence. The worker checks local-only status, installed digest and text completion support before dispatch. Each turn has a two-minute deadline, a 64 KiB retained output ceiling and an explicit requested output limit from 1 to 2048 tokens. Reserve the full per-turn allowance for every scheduled occurrence. The total may not exceed 32768 output tokens. This bounds requested generation. Input tokens, throughput and energy use depend on the host and service. A loopback endpoint cannot prove service identity or remote cancellation. No tools, attachment discovery, paid fallback or provider login are available.

## Inspect a run or reconnect

Use the worker's local `status` command or the IDE's **SSH and Port Forwarding → Read file or agent log**. Read the absolute path to `status.json` over your existing verified SFTP connection. Re-read for a fresh snapshot. The file uses `schema: "ucli-worker/v1"` and contains the job ID, mode, state, occurrence, total, missed count, next UTC time, output limits, heartbeat and workspace-relative receipt and result names. It contains no prompt or reply text. Read result files separately only where their contents may be retained.

The foreground process refreshes the heartbeat every five seconds while running or waiting. A heartbeat age of 30 seconds or more, a future clock reading, or a failed connection leaves current activity unconfirmed. A disconnected desktop cannot prove worker loss. The local CLI additionally checks the worker lease and reports `health` and `outcomeUnconfirmed`. Terminal snapshots do not require a live heartbeat.

Each numbered occurrence directory is an exclusive claim. Writes use a same-directory temporary file, flush and rename, with directory sync where supported. The latest 512 lifecycle events are in `events.json`. Receipts identify the scheduled occurrence, outcome, timestamps and available output digest. A receipt confirms local storage only. Interrupted results may contain just the last checkpoint. Treat all output as untrusted text.

The local status command verifies the latest referenced receipt and output digest. A missing or changed result reports **receipt mismatch** with an unknown outcome. A static SFTP snapshot cannot detect changes to files made after publication.

On restart, a confirmed dead owner on the same host permits lease recovery. A live or unverifiable owner blocks takeover. An interrupted claim without a receipt becomes **unknown** and stops the schedule. Missing claims, changed snapshots and conflicting receipts block replay. Preserve the original workspace and inspect the local service before deciding whether to authorize another job. Never remove lease or claim directories to retry work.

Exit codes are 0 for normal commands, 1 for configuration or workspace errors, 2 for a failed or uncertain run, and 3 for a completed check containing missed occurrences. Inspect the returned state even on exit code 0. A scheduled command can exit before its due time.

## Verification

Run `node --test --test-concurrency=1 worker/*.test.js`. The tests use disposable files, independent processes and a synthetic streaming model. They exercise actual scheduled runs, lease contention, observed heartbeat advancement, forced process loss, restart without replay, missed deadlines, changed inputs, missing claims, token limits and result integrity. Live Ollama, a remote host, SFTP access and operation across a real host outage need separate authorized checks.
