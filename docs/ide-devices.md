# UCLI Devices

Use Devices to share a short project update, review a reply on the original computer, and keep a local schedule running when the editor closes. The browser shows the project, last sync and unread count before the list. A reply shows its original update even if a newer one arrives. The Requests tab keeps delivery and editor approval separate.

## Pair a tab

1. Open **UCLI: Devices** in a trusted local project. Choose a trusted local Node.js executable (20.10 or newer), review the project and storage path, and approve a 24-hour service. It runs independently of the editor until expiry, stop or computer shutdown.
2. Choose **Pair a device**. Open the displayed loopback URL on the same computer. A phone browser needs an independently secured, user-managed forward to the same loopback address and port. Loopback on a phone ordinarily refers to that phone. Never expose this service through a public listener or ordinary network proxy.
3. Name the device, enter the single-use ten-digit code, then select **Review request** in UCLI. Compare the twelve characters displayed on both screens. Approve only a match. Invitations and pending approvals each expire after two minutes. Five wrong codes invalidate the invitation.
4. **Revoke a device** rejects future requests immediately. Existing copies can remain on a disconnected device. The browser clears its displayed data on the next rejected sync. **Stop device service** ends all grants. Reloading the tab loses its in-memory credential. Remove abandoned tabs through the editor to reclaim one of the six slots.

## Share and review

- **Share an update** lets you preview one message, short draft or event. All approved tabs can see retained and future updates and device schedules. The service keeps the latest 100 deliveries. Removing a published copy leaves any previously generated summaries and external copies intact.
- **Mark read** updates the shared device inbox. The IDE agent event retains its independent read state. **Enable alerts** requests browser notification permission. In-page notices work while the page is active. System banners depend on browser support. No push service runs. Copy the Assistant quiet hours under **Notification rules** or mute alerts for all paired tabs. The worker uses its local clock and the copied hours stay fixed until changed.
- **Reply** binds a request to a specific update. **Review device requests** in UCLI previews the text, original update and target project. Appending requires approval and an unchanged Agent draft. An interrupted claim requires checking the draft before closing the receipt. No automatic replay or model submission occurs.
- If delivery fails, keep the tab open. Check **Requests**, then **Retry this request**. The tab retains one pending message in memory. A repeated ID with identical content returns its receipt. Changed content is rejected. A reload loses unsent text. The worker retains up to 200 requests and preserves unanswered requests and active-device receipts.
- **Device schedules** supports one-time, hourly or 24-hour reminders and summaries of shared unread titles. A phone can propose a one-time reminder for local approval. Each occurrence and next due time share one local save. Restarting after missed periods creates one catch-up entry per job. Review the last delivery time or pause and remove schedules in the editor. The limit is 32 schedules per project.

## Scope and checks

The HTTP endpoint accepts device actions on 127.0.0.1 only. It checks the browser origin, host and device token. The owner uses the local editor workspace storage directory for control. Protect this directory and its readable messages. The service offers no remote command execution, access to arbitrary files, provider authorization, hosted worker, device identity service or PC-off processing. The [Android Devices build](../companion/README.md) opens the same dashboard on a privately forwarded port. It requires the optional paired APK. The offline Handoff package has no Internet permission.

Run `node --test ide/tests/devices.test.js` for synthetic grant, replay, storage, schedule, process restart, origin and revocation checks. For a browser pass, pair a disposable tab, publish two updates, reply to the older one while offline, reconnect and retry. Confirm one receipt for the correct update. Approve a reminder, inspect narrow and wide views, then revoke and verify the next sync disconnects the tab. Check actual phone forwarding, background notification policy and the editor's approval dialogs separately.
