# UCLI Assistant

Open **Assistant** from the UCLI workspace. Use the editor's keyboard picker
to search by project, activity, or item text. The first view groups unread
questions, failed runs, results, reminders and briefings by project. Choose
**Only this project** to narrow the list. Rows for running tasks reflect the
last received event. Open the original terminal to check its current state.
Upcoming actions, schedules and recent ordinary notes appear under their
own project headings. **Return to code** reopens a project file from your
open tabs. With no matching tab, **Open code file** opens workspace search.

**Work map** groups tracked activity by project, along with open terminals,
checklists and schedules. Search by agent or status and select an entry for
its original actions. **Show compact list** keeps those actions and project
names in a shorter view. Earlier unread events stay available for inspection
even after a newer turn starts in the same pane.

## Review a question

Select a question and choose **Review original prompt**. UCLI opens the
originating terminal or shows its saved activity if the terminal has closed.
Check the account, tool, arguments and permissions in the native agent.
Assistant has no approval or automatic reply channel. A private reply note
keeps the original project, pane, session, turn and alert reference. Opening
an expired reference fails. Assistant checks for a newer turn in the same
pane before navigating, including after a project switch. **Review private
reply** in Notes displays the saved text and its source identifiers, even
after expiry. Private reply notes stay out of home previews, local briefings,
linked checklist creation and Agent drafts. They use plain workspace storage.

For Claude Code teams, the actor label distinguishes questions from different
members sharing a pane. Private replies keep the originating member and
permission metadata. Review opens the native request inspector for that
exact observation. Another teammate's question does not redirect a reply.
A later turn, a newer request from the same actor, or a member stopping can
make the earlier request historical. It stays available for inspection.

To prepare a reply from dictation, choose **Agent question** in [Voice](ide-voice.md),
select one current question, then use **Review reply → Save private reply**.
You can save up to 500 characters locally. The question stays unread and the
transcript remains editable in Voice. Repeating the same save for the same
question leaves one copy. To correct it, choose the note and **Edit**.

## Choose delivery channels

Choose **Dismiss alert** to mark one item read. **Snooze** hides an alert
until its chosen time. Under **Quiet hours and notifications**, choose which
event types trigger an editor notification. The default includes due reminders
and local briefings. Quiet hours use local time, can cross midnight and end
with a single summary of items still needing attention. These preferences
apply to Assistant messages. System and native agent settings stay unchanged.

In a trusted local Windows workspace, **Choose Windows desktop types**
offers silent count-only banners. **Choose Windows sound types** enables
a short cue independently. Both are off by default and require confirmation
when adding an event type. Uncheck all entries to disable either channel.
Choose reminders, questions, failures, ended turns, results or briefings.
Enabling a channel leaves existing items silent. The Inbox still retains
unread agent alerts, even if you disable all notifications.

A background Windows helper receives only the count and a sound flag. It
never receives note or prompt text. A temporary tray icon can appear while
Windows handles a banner. Windows settings can hide or retain it. **Windows
delivery status** reports the last local attempt. A successful submission
cannot guarantee banner visibility or audible output. If Voice owns the
microphone or speaker, the cue is skipped without retry.

**Allow through quiet hours** selects which enabled event types may
interrupt silence across editor messages, Windows banners and sounds.
The default is none. UCLI checks the delivery rules again just before
sending. If quiet hours have started, eligible items wait for catch-up
even across an editor restart. Deferred items still due at the end of quiet hours
produce at most one grouped notification per channel. **Choose local log types** separately
enables a count log, including during quiet hours. **View delivery log** lists
up to 100 time, type and count entries in this workspace. Counts reflect
newly eligible items and do not confirm anyone saw a message. **Clear
delivery log** preserves the preferences.

## Keep actions and notes

* In **Reminders**, enter an action and optional local deadline using
  `YYYY-MM-DD HH:mm`. A blank deadline creates an ordinary checklist entry.
  Complete, reopen, snooze or edit the entry from the same list.
* Submitting the reminder title saves an unfinished change locally. If you
  close the date prompt, use **Resume unfinished reminder** or **Discard
  unfinished reminder** under Reminders. The existing deadline and old text
  stay in effect until you finish. Up to 12 unfinished changes can be kept.
  If the original note or alert disappears, **Recover without missing
  source** lets you keep the action without linking to a different item.
  Keystrokes before pressing Enter and unfinished dates are not saved.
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

Choose **Schedules** for an unsaved preview or a daily or weekday briefing.
Select the sections to include from unread activity, due reminders, upcoming
actions and recent notes. A short review instruction is included verbatim
for you or a later Agent draft. Local generation just assembles selected
sections. It does not execute the instructions or start a model. Existing
schedules retain their original source selections.

Each section numbers up to eight entries. **Inspect schedule** shows the
current inputs, instructions, editor host, schedule time zone and saved run
history. Each saved run records the selections used at generation time.
Select a result to read the saved briefing, inspect its delivery status
or open the current version of a source. Missing links are marked **Source
unavailable** and open the saved briefing. **Run now** adds an extra briefing
without changing the next occurrence or hiding unread scheduled results.

**Inspect generation and delivery** identifies the original inputs, section
counts, incomplete or empty sections, model review and draft handoff. Job
history keeps up to eight results and 24 run receipts. If manual results
would displace unread scheduled work, open earlier results first.

### Offline digest

From **Schedules**, choose a schedule and a saved run, then **Offline digest**
and **Open offline digest**. This reads the saved text locally. The existing
**Request model summary** action remains a separate, optional choice when a
project model is available.

The digest quotes the first two entries in each selected section, up to
140 characters per excerpt. It preserves the saved order and makes no
inference about priority. Section counts distinguish entries omitted from
the digest, entries missing from the original eight-item snapshot and
shortened text. Unselected sections and sections with no matches are
identified separately. Instructions stay in the full briefing.

Choose **Rank by topic** for the local BM25 relevance model. Enter a few words to select up to two matching items from each saved section. The model uses word frequency, rarity and entry length, breaking ties in saved order. It quotes the matching saved lines in full, keeps their original numbers and reports sections without a match. A topic is local to this view and appears in a reviewed handoff. **Use saved order** restores the original digest.

Only the saved rows are searchable. This option cannot recover older entries missing from a snapshot. It produces a selection of original text without contacting an AI provider. If no items match, choose another topic or return to the full briefing. Draft delivery checks the topic and recomputes the exact preview before appending.

To check a quote, select its numbered reference, such as **[Recent notes 1]**,
in the **Offline digest** picker. The editor highlights the original line in
the saved briefing, even if you edited or deleted the note later. A missing
live source is flagged in the picker. Older snapshots and ambiguous line
breaks can prevent reliable matching. **Offline digest unavailable** opens
the full saved text in that case.

Choose **Preview digest in Agent draft** to review the exact excerpts,
coverage and destination before appending. This option needs at least one
excerpt. A digest and its full briefing share one draft handoff per saved
run. The original briefing remains available. Changing the target during
review leaves the draft alone and allows **Retry digest handoff**. Check
**Inspect generation and delivery** after an interruption.

### Optional model summary

An occurrence only assembles local text. In your active project, open a saved
briefing and select **Choose project model** to change the route. **Request
model summary** shows the exact prompt, including the saved snapshot and
its instructions, before model review. It can use account credits. A model
receives text only for that single reviewed request. Its response stays in
Model Attempts and can be reopened from the briefing while retained.
Review citations against the numbered source sections.

A definite cancellation before dispatch or a confirmed unsent attempt offers
**Retry model summary** with the same snapshot. A pending or uncertain outcome
requires checking Model Attempts. A model failure leaves the original local
briefing, earlier results and next scheduled time intact.

### Read a saved briefing aloud

In a trusted Windows workspace, switch to the briefing's project. Open its
schedule and choose a saved run, then **Read briefing aloud once…**. Review
the text, including the project path, before choosing **Read once**. Voice
uses the saved local text without contacting a model or changing a draft.
Cancel before confirmation to keep the option available.

After acquiring the audio lock, Voice reserves the run before sending text
to the speaker. Stopping playback, muting Voice or restarting the editor
leaves the reservation in place. **Inspect generation and delivery** shows
the reservation time. Playback completion is unknown. The saved text remains
available through **Open full briefing**. See [Voice](ide-voice.md).

### Hand off a saved briefing

In the intended project and conversation, select a saved result and choose
**Preview in Agent draft**. Confirm the destination and content. This action
appends once to the editable draft without submitting a model request.
Opening the text and reading the local schedule never send a prompt.

If the destination changed before the append or the combined draft is too
large, fix the destination and use **Retry draft handoff** on the same saved
result. UCLI reuses the saved text without regenerating from newer sources.
If a write was interrupted after the append could have begun, check the
original conversation. Another automatic or manual append of this result is
blocked because its outcome is uncertain.

### Timing and recovery

Checks run about every 15 seconds while the workspace is open. New schedules
keep the system time zone at creation. Use **Time zone** to set UTC or an
IANA zone such as Asia/Kathmandu. Changing zones recalculates the next
occurrence. A missing hour during a clock change is skipped. A repeated
hour runs once, at its first occurrence. Older schedules without a pinned
zone continue to follow the system zone until edited.

New schedules wait for a decision when five minutes or more late. In
**What needs me?** or **Schedules**, choose **Review missed occurrence**.
**Prepare one catch-up** uses current inputs once for the entire gap.
**Skip missed occurrences** keeps earlier results and advances the clock.
Existing schedules keep automatic local catch-up until **Review missed runs
first** is chosen. Pause and resume skips overdue work. **Repair failed
generation** lets you select valid inputs while preserving the previous
good briefing. An unsaved preview never claims a scheduled occurrence.

Where the editor provides local workspace storage, exclusive empty marker
files in `assistant-claims-v1` prevent two hosts sharing that directory
from claiming the same occurrence, draft handoff or model review attempt.
Marker names are hashes of opaque IDs and occurrence or attempt numbers.
They contain no prompt text. Successful claims and interrupted claims remain
on disk for the lifetime of that workspace storage. If a claim survived an
interruption, close other windows and reopen the original workspace. Check
the history and destination first. Use pause and resume to pass an overdue
claim without replaying it. Keep editing in a single window because other
workspace edits are not synchronized. Without local storage the guard covers
one extension host. There is no cross-device or closed-editor scheduler.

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
In trusted Windows projects the picker samples up to 64 UCLI terminals and
includes isolated browsers, with a limit of 96 direct process IDs. It uses
hidden Windows PowerShell with profiles disabled. Select a row to return to
the live terminal or isolated browser. CPU is normalized to system capacity.
Memory is the working set. The estimated unassigned CPU includes native tabs,
child processes and unowned tools. Shared memory prevents an exact RAM split.
A missing measurement does not imply an idle process.

## Combined verification pass

Run `node --test --test-concurrency=1 ide/tests/assistant*.test.js` for synthetic
deadlines, quiet hours, overlapping ticks, failed writes and interrupted
draft handoffs. Temporary-directory tests race two stores, reopen persisted results, and check
clock changes and claim rollback. The picker fixtures use real Assistant and activity modules
with in-memory workspace storage to check recovery, stale targets and filters.
On Windows the notification fixture compiles the shipped helper and loads
its 180 ms PCM cue into a memory stream with the .NET audio player. It
checks exclusive ownership using an isolated test mutex. It never starts
playback or displays a banner. Actual speaker output and Windows desktop
delivery need a separate manual check with permission.

Use disposable folders and synthetic activity for the editor pass.
Try an overnight quiet period,
snooze and restart, and an expired alert while a second question arrives.
Check project switching with same-name roots, note and source capture, and
review a Markdown excerpt before appending it. Inspect the briefing after a
missed occurrence and confirm a manual run leaves the schedule unchanged.
In an isolated workspace, explicitly start and stop a disposable watch,
change a deadline, close and reopen, verify the matching receipt, and check
that another project cannot claim the result. Check a closed
terminal's resource row and an unavailable PowerShell sample.
These scenarios are pending the combined editor test pass.
