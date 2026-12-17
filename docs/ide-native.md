# Native Claude Code activity

Choose **Open Agent Terminal** in a trusted project and choose a launch mode.

- **Claude Code with activity** records prompt submission, requests for attention, selected tool returns, and turn endings or failures. The included permission observer retains a limited tool summary.
- **Claude Code with team activity** also observes supported subagent, teammate and task events. Choose it only if retaining member labels, agent identifiers, team labels and task IDs in this workspace is appropriate.
- **Claude Code** opens the ordinary CLI without UCLI's event hooks.

The tracked modes supply a temporary settings file to one CLI process. They do not change the shared Claude configuration, start a team, submit a prompt or enable provider features. The CLI and its coordinator remain in charge of sign-in, model choice, membership and execution.

## Review a request

Use **Review Native Permissions** from the command palette or **All UCLI Tools → Agents and history**. Select a request by member, session, turn and time. In the native terminal, check the current account, exact arguments, proposed scope and task before deciding. UCLI cannot confirm those details for you.

For supported requests, UCLI shows the tool category, known argument names, the reported permission mode and an existing project-relative file when available. Other task reports from the same agent appear separately. The recorded information excludes raw command text, tool payload values other than the checked file reference, task descriptions, prompt and response text, and transcripts. Unknown fields remain unknown. Permission notifications may contain less detail than the earlier permission request. The [Claude Code hooks reference](https://code.claude.com/docs/en/hooks#permissionrequest-input) documents the request fields and the absence of a tool-use ID. Separate observations can appear for one prompt. Local alert IDs do not authorize a decision.

**Show original terminal** focuses the exact live terminal of the observed launch. It never types an answer, approves a permission, rejects one or starts a replacement process. Cancel leaves the alert unread. A changed project, newer request, replacement terminal, later turn or closed process can make a request historical. Recheck the native prompt after focusing. An acknowledgment records that the terminal was shown, without claiming the request was answered.

## Inspect team activity

Open **Native Team Activity**. The editor pane groups observed events by project, original terminal and native session. Agent IDs distinguish members when present. Otherwise UCLI uses available team and member labels or shows a session-level row. A missing ID prevents reliable cross-event matching. There is no automatic attachment to a separate teammate process.

The pane shows each member's latest observation, recent task identifiers and attention requests. A task creation event identifies the reporter. A completion or idle hook can fire before Claude accepts the transition. Check the coordinator for assignment, outcome and active membership. See Anthropic's [task event reference](https://code.claude.com/docs/en/hooks#taskcreated-input) and [teammate idle reference](https://code.claude.com/docs/en/hooks#teammateidle-input). An empty pane means no supported observations have arrived in this project. It cannot establish whether a team exists.

The workspace retains up to 300 activity entries across all sources. Older observations can expire. The per-launch hook receiver closes when its pane closes. Team observations, permission summaries and task labels are local activity metadata. Avoid sensitive names and keep workspace state private.

### Task ownership

In team mode, **Last owner** shows the most recent successful `TaskUpdate` owner change observed for a task in this window. The result must acknowledge the exact task and the owner field during the active turn. An exact agent ID or teammate name must match a single observed member in that launch and session. Repeated names, generic agent types, missing matches and unrecognized labels cannot establish a unique owner. The pane shows **Unknown** when a confirmed change has no unique match. A later creation or completion report can retire the displayed assignment.

The helper passes a comparison digest for a supported owner label through the launch pipe. The editor keeps at most 300 of these updates in memory. It discards them at shutdown. Existing historical activity still shows its original member and task reports. Consult the coordinator for changes made outside the observed launch.

## Verification

Run `node --test --test-concurrency=1 ide/tests/workNative.test.js ide/tests/activity.test.js`. These tests spawn the actual hook helper over a disposable authenticated local pipe with synthetic event envelopes. They verify zero decision output, redaction, opt-in registration, late events, task grouping, stale requests, replacement terminals, saved history and closure. The test executable standing in for Claude is never launched.

### Installed client with a local responder

On Windows, use a trusted local Claude Code executable with Git for Windows and Node.js. Set `$env:UCLI_CHECK_CLAUDE = (Get-Command claude.exe -CommandType Application | Select-Object -First 1).Source` after checking its location. Run `node ide/tests/check_claude.js $env:UCLI_CHECK_CLAUDE`. Keep the variable for `python tools/ide.py check` to include the native team check. Remove the variable afterward.

The standalone check runs the actual client twice with disposable homes. It uses [Claude Code's environment controls](https://code.claude.com/docs/en/env-vars) to point the Messages API to a short-lived loopback responder with a synthetic key. It limits [CLI tools and settings](https://code.claude.com/docs/en/cli-reference) and excludes configured MCP servers. The responder requests a write under the test directory. The hook observes the permission request without deciding. The test requires the file to remain absent. It checks the native session, turn, timestamp, input request and final event together.

The second run asks the coordinator to start a local subagent. That member creates a task, sets the owner to its own observed identifier, requests a write and stops. The editor check uses these native events to inspect a historical permission after the member stopped. **Previous request** opens the recorded tool and argument names. A separate fixture with a live owned terminal verifies the original terminal action. Neither check establishes a live subscription or authority to approve an action. Always verify the active prompt in the native coordinator.
