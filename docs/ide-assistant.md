# UCLI Assistant

Open **Assistant** from the UCLI workspace. Use the editor's keyboard picker
to search by project, activity, or item text. The first view groups unread
questions, failed runs, results, reminders and briefings by project. Choose
**Only this project** to narrow the list. Rows for running tasks reflect the
last received event. Open the original terminal to check its current state.

## Review a question

Select a question and choose **Review original prompt**. UCLI opens the
originating terminal or shows its saved activity if the terminal has closed.
Check the account, tool, arguments and permissions in the native agent.
Assistant has no approval or automatic reply channel. A private reply note
keeps the original project, pane, session, turn and alert reference. Opening
an expired reference fails instead of selecting a newer question. Private
reply notes stay out of local briefings.

Choose **Dismiss alert** to mark one item read. **Snooze** hides an alert
until its chosen time. Under **Quiet hours and notifications**, choose which
event types trigger an editor notification. The default includes due reminders
and local briefings. Quiet hours use local time, can cross midnight and end
with a single summary of items still needing attention. These preferences
apply to Assistant messages. System and native agent settings stay unchanged.

## Keep actions and notes

* In **Reminders**, enter an action and optional local deadline using
  `YYYY-MM-DD HH:mm`. A blank deadline creates an ordinary checklist entry.
  Complete, reopen, snooze or edit the entry from the same list.
* In **Notes**, save a short note or capture up to 500 selected characters
  from a project file. Capture stores the relative file path and starting line.
  Turn a note into a linked action with **Make a linked checklist item**.
* **Browse Markdown folder** opens a local folder picker. Choose a specific
  notes folder. The filename search visits up to 3,000 entries and lists up
  to 600 Markdown files. Hidden directories, symbolic links and node_modules
  are skipped. Only the selected file is opened, up to 512 KiB. Choose an
  excerpt from its first 3,000 nonempty lines, preview it and confirm to
  append the text to the Agent draft. No folder index is saved. No publication
  or provider request occurs.
* Workspace state holds up to 400 reminders and notes plus 12 schedules, with
  a combined 6 MiB limit. Entries and excerpts are local plain text. Keep
  credentials out of notes. Save multi-root workspaces before closing them.

## Schedule a briefing

Choose **Schedules** to preview or save a daily or weekday briefing. The
local generator lists unread activity, due and upcoming reminders, and recent
notes. It includes up to eight entries per section. Inspect a schedule to
check its time, editor host and last result. Select a saved result to open the
text or inspect individual sources. Links open the current source version.
**Run now** adds an extra briefing without changing the next occurrence.

Checks run about every 15 seconds while the workspace is open. After a missed
occurrence the editor prepares one catch-up using the current inputs. The
next scheduled time and most recent eight results per schedule share local
storage. The timer and edits are serialized within one extension host. There
is no cross-device scheduler, external delivery or service after shutdown.
Avoid using simultaneous windows to schedule the same workspace. Pause and
resume to skip missed runs. Recheck times after changing system time zones.

## Optional local Reminder Watch

Open **Assistant → Reminder watch** from a trusted, local workspace. A watch
is off until you choose **Start a 24-hour reminder watch**, select an installed
Node.js executable you trust and confirm the displayed project, executable,
worker script and storage folder. A single workspace follows one project at
a time. This feature never registers for login or startup.

A separate process checks the last synchronized snapshot of that project's
dated reminders every five seconds, including after the IDE closes. The
worker stores IDs, deadlines, its process ID, heartbeat and observation
times under the editor's per-workspace extension storage. It receives no note
or reminder bodies. It keeps up to 400 current receipts, one per reminder
and effective deadline. It only records due items locally. It cannot show
a notification while the editor is closed, contact an agent, run a briefing
or send anything to another device. The computer must be awake and the
user session must remain running. Signing out or restarting can end the
worker early. There is no execution while the PC is off.

Reopen the same saved workspace and review **Due during watch**. The editor
matches receipts to current open reminders and excludes completed or changed
deadlines. A current worker reconnects on trusted workspace activation.
**Reconnect and sync deadlines** refreshes the snapshot without creating a
second process. Edits are synchronized asynchronously. Sync before closing
if a deadline just changed. Assistant's regular local reminders continue
to work even when the worker is unavailable.

Select the status row to inspect ownership, expiry and the last heartbeat.
**Stop watch** requests a cooperative stop using the exact watch ID. If the
heartbeat is unavailable, the worker state is uncertain. No stop action
terminates a PID or an unrelated process. After a stop request and stale
heartbeat, starting a replacement invalidates the old ID and replaces the
previous local receipt files. The watch expires after 24 hours.

## Inspect computer usage

**Computer usage** takes one sample on demand. It shows system CPU and memory.
In trusted Windows projects the picker can also sample up to 64 live UCLI
shell processes by PID using hidden Windows PowerShell with profiles disabled.
Select a row to return to the matching terminal. Shell CPU is normalized to
system capacity. The memory figure is its working set. Browser processes,
child processes and unowned tools remain unattributed. A missing measurement
does not imply an idle process.

## Combined verification pass

Use disposable folders and synthetic activity. Try an overnight quiet period,
snooze and restart, and an expired alert while a second question arrives.
Check project switching with same-name roots, note and source capture, and
review a Markdown excerpt before appending it. Inspect the briefing after a
missed occurrence and confirm a manual run leaves the schedule unchanged.
In an isolated workspace, explicitly start and stop a disposable watch,
change a deadline, close and reopen, verify the matching receipt, and check
that another project cannot claim the result. Check a closed terminal's resource row and an unavailable PowerShell sample.
These scenarios are pending the combined editor test pass.
