# SSH workspaces and portable drafts

Open **All UCLI Tools** with Ctrl+Alt+Shift+T in a trusted local project. Under **Other devices**, use **SSH and Port Forwarding** for a direct connection, or **Import or Export Draft** for offline exchange. Opening either menu starts no connection.

## One host in one project

Choose **Open SSH workspace**. Enter a direct hostname, IPv4 address or `user@host`. **Remember workspace** saves the destination only in this project's editor workspace state. Select the saved row to return to the same host. **Forget workspace** removes its saved entry. Terminals and previews remain available until closed.

The system OpenSSH client connects on port 22. UCLI passes `-F none` to skip SSH configuration files. Profile aliases, jump hosts and custom ports are unsupported. The OpenSSH client handles credentials and known hosts. UCLI supplies no password and forwards no authentication agent. Review the exact destination before each connection.

- **Open interactive SSH** opens a shell. Verify any first-use host fingerprint independently before accepting it. A visible terminal indicates that a shell process opened. Verify the connection inside the terminal.
- **Open agent terminal** groups a separately named terminal with the same local project and host. Start or resume the remote agent yourself. Return to that exact live terminal using **Show terminal**. If a connection drops, opening a fresh shell never resubmits a previous task. Check the original job before deciding whether to resume. **Disconnect** closes the selected local process. Remote work may continue.
- **Read file or agent log** reads one absolute path using the SFTP v3 subsystem. It accepts UTF-8 text up to 128 KiB. The editor opens an unsaved plaintext snapshot that may be retained in local editor backups. Save As writes a separate copy. Open **Remote connections** or the host and select **Local copy** to return to the exact open document, including any local edits. Its row shows the path and read time. Closing it drops the association. Read again to get a fresh copy. UCLI does not write to the server or infer agent state from a log.
- **Forward a port** opens a browser preview for one development server on the host's loopback address. Read the complete mapping before approval.

Snapshots and previews require a previously verified host key and working noninteractive authentication. The menu timestamps reads and failures in this window only. It also records when a terminal closes, including an exit code when available. They establish a past read, never a persistent connection.

## Inspect a worker

Use a separately powered, owner-controlled machine. The checkout contains `worker/README.md` and `worker/cli.js`. Initialize a new job directory there, review the input and limits on that host, then approve that exact job. The local report counts text. The optional model path requires existing cloud-disabled Ollama weights. A scheduled job needs a persistent session with the worker running. The IDE never starts remote work or submits credentials from this view.

Choose **Inspect worker** under the saved SSH host and enter the absolute path to `status.json`. Review the read before connecting. Check the job ID, latest occurrence, limits, missed count and last report. Refresh checks the same job. A stale heartbeat or unavailable host cannot confirm the outcome. **Review receipt** asks to read the exact occurrence receipt and compares it with the job and run in the displayed report.

**Review result** first checks that receipt, then requests separate approval for the output file. A result opens only when its SHA-256 matches the receipt. UCLI labels incomplete results and leaves the worker untouched. A match confirms consistency between two files supplied by the same host. Both are untrusted snapshots. Use the worker's local status command to recheck the stored result.

Windows checks use a local SFTP subsystem over pipes and a separate loopback SSH server with disposable identities. The editor test reads three snapshots from an offline text job. A separately powered host is still required to check PC-off scheduling.

## Preview lifetime

Choose a remote port from 1 to 65535 and a free local port from 1024 to 65535. For example, local port 4901 can reach port 3000 on the remote host. UCLI claims the exact local port on 127.0.0.1 before opening the integrated browser. An occupied port stops the operation. Each accepted loopback connection uses a separate OpenSSH stream to the chosen remote loopback port. The preview starts at HTTP. Use a trusted development server because other local programs can access that listener too.

The host row shows the mapping and stream count. This count does not establish application health. Close the exact preview tab to end the listener and its streams, or select the mapping and **Disconnect**. An explicitly disconnected tab can remain open. Close that tab before reusing the local port. Extension disposal also closes listeners.

## Exchange a draft or patch

1. Use **Export current draft** or **Export project file or patch**. Choose a saved UTF-8 text file inside the project, up to 128 KiB. Git metadata and symbolic links are excluded. Review the text and choose a new local JSON file. Existing files are never overwritten.
2. Keep the plaintext file private. Move it yourself using your chosen channel. UCLI performs no upload. The version 1 handoff contains the text, project name, ID and creation time. File exports also contain a relative path and SHA-256 digest. The whole JSON document must fit within 256 KiB.
3. On a second desktop, use **Import as an addition to this draft** to review and optionally append the incoming text. When ready to respond, select **Return a reply or revision** and choose the original JSON. Replies use the current draft. File revisions use a saved project file. The [offline companion](../companion/README.md) can also produce a linked reply or revision.
4. On the original desktop, choose **Compare incoming version**. Select the returned JSON and, for a linked file revision, explicitly select the original saved file. Inspect the two untitled plaintext copies side by side. The left side is local and the right side incoming. Resolve conflicts manually. Comparison never applies a patch or overwrites the draft.
5. To keep a response with the current conversation, import it separately. Append preserves existing text. Choose the model and review the combined draft before sending anything.

The project retains up to 128 export receipts containing an ID, digest and conversation reference or relative path. When both versions changed from the recorded base, the comparison flags a conflict. Unknown originals and different conversations are identified separately. The imported ID and project name are unverified claims. A digest detects changes and provides no sender authentication. Incoming paths are never automatically opened.

## Verification

Run `node --test --test-concurrency=1 ide/tests/remote*.test.js ide/tests/transfers.test.js` in the checkout. Tests use disposable local files, synthetic editor events, framed SFTP responses and in-memory streams. They exercise stale approvals, conflicts, cancellation, duplicate imports, closed previews, occupied ports and malformed or interrupted file reads. They access no live SSH service, network listener, user profile or credential store.

For a local authenticated pass, stage the optional test-only `ssh2` 1.16.0 package and dependencies under `.build/ssh-qa/node_modules`. Run `node ide/tests/check_ssh.js`. To include the real editor, set `$env:UCLI_CHECK_SSH='1'` before `python tools/ide.py check`. These tests use the Windows OpenSSH client, one loopback server with a temporary port and disposable keys. They exercise real authentication and forwarding. The test service can return a fixed terminal banner and one synthetic file. It cannot execute a command. The normal extension has no dependency on this server.

A separate-host check remains open. With a separately authorized test host, verify its fingerprint, read a known file, open a test server preview, close the browser tab and confirm the port is released. Confirm a reconnect does not launch a replacement job.
