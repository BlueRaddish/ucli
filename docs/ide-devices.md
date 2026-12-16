# UCLI Devices

Use Devices to share a short project update, review a reply on the original computer, and keep a local schedule running when the editor closes. The browser shows the project, last sync and unread count before the list. A reply shows its original update even if a newer one arrives. The Requests tab keeps delivery and editor approval separate.

## Optional identity and preferences

Choose **Devices → Identity and settings** even when the worker is off. Offline pairing, revocation and message review work without an account.

**Use an existing GitHub label** asks before requesting account metadata through the editor's [authentication API](https://code.visualstudio.com/api/references/vscode-api#authentication). Choose an existing GitHub account, review the label and confirm. The editor supplies the label and account ID. UCLI retains the label and a project-specific fingerprint locally in workspace state. It requests no access token or authentication session. If no account provider or account is available, keep using local controls.

With a running service and approved tabs, select **Tag paired tabs** to group current grants under that label. Tagged tabs show the label in request review and revocation. A saved label can be unchecked after a restart or account change. Review it again to check for the same account. Changing or removing the label clears local tags. This leaves the browser grants in place. Use **Revoke a device** to terminate access.

The GitHub label never authorizes a browser, grants model or subscription access, selects a cloud service or sends data to GitHub. A label identifies your local grouping. It provides no evidence that a browser user owns that GitHub account.

### Move two preferences

**Delivery preferences** sets the first route offered when sharing an update and chooses newest-first or unread-first order in the desktop shared inbox. The settings apply to this editor profile. Each share still requires preview and confirmation.

**Export preferences** writes a new small local JSON file. Use **Import preferences** on another desktop, review both values and approve before applying. Only the version, preferred route and inbox order are allowed. The bundled VSCodium build has no configured Settings Sync store, so use the file route with that build.

On hosts that advertise a supported sync store, **Share preference snapshot with Settings Sync** registers one allowlisted settings snapshot through the [editor storage API](https://code.visualstudio.com/api/extension-capabilities/common-capabilities#setkeysforsync-example). Check your editor's own sync service and account separately. UCLI does not turn sync on or verify remote delivery. **Review synced snapshot** requires approval before applying the values. Later local edits stay local until explicitly shared again. **Stop sharing preferences** removes future registration. Remote copies can remain. Account labels, fingerprints, grants, pairing codes, messages, schedules and project paths stay outside the snapshot.

## Pair a tab

1. Open **UCLI: Devices** in a trusted local project. Choose a trusted local Node.js executable (20.10 or newer), review the project and storage path, and approve a 24-hour service. It runs independently of the editor until expiry, stop or computer shutdown.
2. Choose **Pair a device**. Open the displayed loopback URL on the same computer. A phone browser needs an independently secured, user-managed forward to the same loopback address and port. Loopback on a phone ordinarily refers to that phone. Never expose this service through a public listener or ordinary network proxy.
3. Name the device, enter the single-use ten-digit code, then select **Review request** in UCLI. Compare the twelve characters displayed on both screens. Approve only a match. Invitations and pending approvals each expire after two minutes. Five wrong codes invalidate the invitation.
4. **Revoke a device** rejects future requests immediately. Existing copies can remain on a disconnected device. The browser clears its displayed data on the next rejected sync. **Stop device service** ends all grants. Reloading the tab loses its in-memory credential. Remove abandoned tabs through the editor to reclaim one of the six slots.

## Receive a recording in Voice

Use an approved tab and a trusted local Windows workspace. Restart a worker
from an older build and pair the tab again before using this feature.

1. Select **Devices → Receive one WAV**. Choose the exact tab by name and
   ID. Review the project path and tab ID, then choose **Allow for 2 minutes**.
   Only that tab can send one file. The time limit covers upload and review.
2. On that tab, find **Send to desktop Voice**. Select **Choose exported WAV**,
   inspect the recording details, then select **Send once**. Use a WAV from
   the offline Recorder or a matching file with a standard 44-byte PCM
   header, 16 kHz mono samples and 16-bit depth. The limit is five minutes.
3. Return to **Devices → Receive one WAV**. Use **Refresh status** if
   necessary. **Discard transfer** ends the invitation and releases the
   worker's audio. When ready, choose **Review in Voice**.
4. Check the project, device, size, duration and effect on the existing
   transcript and **Retry audio**. **Transcribe locally** collects the
   recording once. Cancelling this dialog leaves it pending until expiry.
   A busy Voice tab or another project's open transcript blocks collection.

Voice switches to **Transcript**. Recognition appends to the existing
text. The new take replaces retry audio and clears any rewrite preview,
note selection, spoken conversation and previous output target. It cannot
start a microphone, play sound, issue a command, send a prompt or edit a
file. Use **Retry audio** to retry recognition. **Clear** or closing Voice
releases the recording.

The worker and editor handle the audio in memory over a one-use local
pipe. The exported file on the sending device remains under your control.
If Voice stops or the project or transcript changes during collection, an
already claimed transfer can be lost. Check Devices before sending again.
The transfer never retries automatically.

## Choose where an alert appears

For manual shares, select a route and review the complete text. **Every route stores the same copy in the shared inbox, visible to all current and future approved tabs.** The choice changes which device can interrupt you. A worker started before these options existed needs to be stopped and restarted.

- **Paired tab alerts** lets the first eligible paired tab claim the alert. Device quiet hours postpone the claim.
- **Desktop alert and shared inbox** reserves one editor notification. Paired tabs receive the inbox copy silently. Device mute, device quiet hours or Assistant quiet hours suppress the desktop alert.
- **Recent tab or desktop** prefers paired tabs when one has contacted the worker within 45 seconds. Otherwise it uses the desktop route. Recent contact gives no guarantee that a tab is in the foreground or that notifications are enabled.
- **Shared inbox only** adds the update silently.

The [paired Android app](../companion/README.md#silent-android-alerts) can post one silent system notice with a count while the dashboard syncs. Enable it in the paired tab and approve Android notification access. The notice follows the same quiet hours and shared claims as browser alerts. Delivery can pause if Android suspends the tab.

The worker records its alert decision alongside each shared update. An interrupted desktop acknowledgment can leave a message visible only in the inbox. Sharing the same activity again returns its existing receipt while that entry is retained. A new draft or manually written update is a separate submission.

For an activity result, keep the default independent read state or select **Link to this exact activity item**. With linking enabled, **Devices** reconciles read marks when the main device menu opens. An acknowledgment on any paired tab can clear that exact editor alert, and reading the editor alert can clear its shared copy. A later turn, replacement event or another project stays separate. Updating a read mark never answers an agent prompt.

### Read one shared update in Voice

On Windows, open **Devices → Shared inbox** in the original project.
Select an unread update that is still eligible for a paired alert. Choose
**Review in Voice** and verify the project, title, complete text and read
policy before **Read once**. A new service version is required for this
owner-only action. It is unavailable for a silent inbox copy, a desktop
reservation, a result already read or claimed by a tab, or while device
quiet hours or mute apply.

Voice waits for exclusive audio access. The worker then reserves the
specific update and marks it read on all devices in one local save.
Linked activity gets its own exact read receipt. If a paired tab claims
the alert first, Voice cannot read it. If Voice wins, later notification
claims on paired tabs are suppressed. **Voice reserved** records the
attempt. An interruption or lost receipt never triggers automatic playback.
The underlying text stays available in the inbox.

## Share and review

- **Share an update** lets you preview one message, short draft or event. All approved tabs can see retained and future updates and device schedules. The service keeps the latest 100 deliveries. Removing a published copy leaves any previously generated summaries and external copies intact.
- **Mark read** updates the shared device inbox. Use **Mark read on all devices** in the desktop update viewer to acknowledge the same entry. The first enabled tab to claim an unread alert receives it. A lost response or blocked banner may leave the entry visible only in the inbox. The claim cannot confirm that anyone saw it. The IDE agent event retains its independent read state unless linking was selected. **Enable alerts** requests browser notification permission. In-page notices work while the page is active. System banners depend on browser support. No push service runs. Copy the Assistant quiet hours under **Notification rules** or mute alerts for all paired tabs. The worker uses its local clock and the copied hours stay fixed until changed.
- **Reply** binds a request to a specific update. **Review device requests** in UCLI previews the text, original update and target project. Appending requires approval and an unchanged Agent draft. An interrupted claim requires checking the draft before closing the receipt. No automatic replay or model submission occurs.
- If delivery fails, keep the tab open. Check **Requests**, then **Retry this request**. The tab retains one pending message in memory. A repeated ID with identical content returns its receipt. Changed content is rejected. A reload loses unsent text. The worker retains up to 200 requests and preserves unanswered requests and active-device receipts.
- **Device schedules** supports one-time, hourly or 24-hour reminders and summaries of shared unread titles. A phone can propose a one-time reminder or request pause and resume for an existing schedule. The editor reviews each change. A newer delivery or edit invalidates outstanding requests. Dismiss a stale request before proposing another change. Each occurrence and next due time share one local save. Restarting after missed periods creates one catch-up entry per job. Review the last delivery time or pause and remove schedules in the editor. The limit is 32 schedules per project.

## Scope and checks

The HTTP endpoint accepts device actions on 127.0.0.1 only. It checks the browser origin, host and device token. The owner uses the local editor workspace storage directory for control. Protect this directory and its readable messages. The service offers no remote command execution, access to arbitrary files, provider authorization, hosted worker, device identity service or PC-off processing. The [Android Devices build](../companion/README.md) opens the same dashboard on a privately forwarded port. It requires the optional paired APK. The offline Handoff package has no Internet permission.

Run `node --test ide/tests/devices.test.js` for synthetic grant, replay, storage, schedule, process restart, origin and revocation checks. For a browser pass, pair a disposable tab, publish two updates, reply to the older one while offline, reconnect and retry. Confirm one receipt for the correct update. Approve a reminder, inspect narrow and wide views, then revoke and verify the next sync disconnects the tab. Check actual phone forwarding, background notification policy and the editor's approval dialogs separately.

Run `node --test ide/tests/devices-profile.test.js ide/tests/devices-routing.test.js` for isolated editor and worker checks. They use synthetic account metadata, simulated sync registrations, a disposable preference file and an in-memory worker. They check cancellation, account changes, offline controls, scoped exports, notification claims, quiet hours, deduplication and exact-event read receipts. They do not contact GitHub, authenticate a user or exercise a live sync service.
