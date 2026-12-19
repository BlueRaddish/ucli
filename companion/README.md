# UCLI Handoff

This offline companion lets you take a single editable draft from UCLI to another device and bring a reply or revision back. The standalone page is [index.html](index.html). It needs a modern browser with local file selection, downloads and Web Crypto random values. No server, account or network request is required.

## UCLI Devices for Android

The optional Devices APK opens a local port form. **Connect** opens the project inbox and **Open handoff file** goes to the separate offline reader. Closing the connection discards the in-memory session. Use the desktop Devices command to revoke an old session.

1. Run `python companion/build_android.py --paired --debug`. Install the separate `ucli-companion-paired-dev.apk` only on a trusted test device. For an update, install a later build signed with the same key. Release signing remains separate.
2. In UCLI, start Devices for the selected project. Forward its exact port over your own trusted private connection to the same port on the phone's loopback interface. For an already authorized development device, use `adb -s SERIAL reverse tcp:PORT tcp:PORT` with the actual serial and port. The listener stays local. Use only a trusted forward.
3. Enter that port, request a code in the editor and check the displayed characters on both ends before approving. Keep the app open while syncing. Only the paired build requests Internet access. It loads the bundled dashboard and uses the selected loopback port for the device API. The paired dashboard has a restricted system picker for one exported WAV. Its notification channel accepts fixed permission and count messages from the bundled dashboard.
4. Disconnect the tab, revoke the device in the editor and remove the forward with `adb -s SERIAL reverse --remove tcp:PORT` when done. Reopen and pair again if the session was lost. Background notifications and physical-device testing are pending.

### Silent Android alerts

In the paired 0.2 app, choose **Enable alerts** in a connected inbox. Allow notifications if you want a silent Android notice showing the number of new updates. Declining leaves in-page alerts. No project names, chat text, codes or recording details are included. **Mute alerts** clears the notice. Reading the updates, disconnecting or receiving revocation on sync also clears it. The app requests expiry after two minutes.

Keep the session open and connected. The app uses the existing dashboard refresh while Android lets it run. It has no background push service. Offline recovery needs the same live tab and a valid grant. If you close it or restart the app, reconnect and approve a new pairing.

Use `python -B companion/check_android.py --paired --wav --alerts` on the development machine. To also check an in-place upgrade, add `--upgrade-from PATH` with the prior signed version 1 development APK. This uses a disposable emulator. The check verifies the package and signer before installing, then requires the same application UID after replacing the package. Only the paired build gained notification access in this change.

### Send a recording for review

An approved tab can send one previously exported recording when invited. Pairing never grants microphone access. The separate Recorder app remains offline.

1. In Windows UCLI, open **Devices → Receive one WAV**. Select the intended paired tab in the correct project and confirm the two-minute invitation. Restart an older device service first if the option is unavailable.
2. On the invited phone or browser tab, choose **Sync now** and **Choose exported WAV**. Select one local file exported with **UCLI Recorder Dev**. The Android app uses the [system document picker](https://developer.android.com/training/data-storage/shared/documents-files) without requesting broad storage access. The accepted layout is 16 kHz mono PCM16, up to five minutes, with a standard 44-byte header and no extra chunks.
3. Check the project, deadline, duration and byte count. **Cancel** clears your selection. **Send once** transfers the selected audio over the existing loopback connection. Keep the private forward connected. The dashboard never queues or automatically retries audio. If the response is lost, check the desktop before requesting another invitation.
4. Before expiry, return to **Devices → Receive one WAV → Review in Voice**. Review the target and any existing retry audio before choosing **Transcribe locally**. Review the editable transcript before taking any further action. To decline the transfer, discard it from Devices.

The worker holds one invited recording in memory. Discarding it, revoking the tab, stopping the service or reaching the deadline clears a pending transfer. Once Voice has received the take, clear its retry audio in Voice. The original exported file remains on the phone until you remove it.

Use `python -B companion/check_devices.py` with local Node.js and Playwright Chromium to verify selection, cancellation, offline handling and the full five-minute synthetic WAV receipt. After building the paired APK, `python -B companion/check_android.py --paired --wav` also checks a generated 0.25-second sample using the system picker on a disposable, audio-disabled emulator. Neither check opens a microphone or performs transcription.

## UCLI Recorder Dev for Android

Recorder 0.2 records one take at a time. It has its own package, no Internet permission and no bridge to Devices. The handoff and paired apps retain their existing permissions. Pairing a phone gives UCLI no microphone access.

1. Build with the local prerequisites below. Run `python companion/build_android.py --recorder --debug` to produce `.build/companion/ucli-companion-recorder-dev.apk`. Use the development build only on a trusted test device.
2. Connect a headset through Android settings if needed, then choose an input in **UCLI Recorder Dev**. The list includes phone, wired, USB and Bluetooth SCO or BLE microphones reported by Android. An entry means the input is listed. The recorder checks the [actual audio route](https://developer.android.com/reference/android/media/AudioRecord#getRoutedDevice%28%29) and stops if it cannot verify that input. It never scans for devices or forces Bluetooth connections. If the selected input disappears, choose an input again even if the same headset reconnects. UCLI cancels the pending confirmation when the input is lost.
3. Only record with permission. **Start recording** requests microphone and notification permissions if needed. If access is missing, read the specific reason. Use **Open Android settings** to change access yourself. After granting access, tap Start again and review the selected input and screen behavior. **Record** starts the take. Opening the app, granting access and reconnecting a headset never start a take.
4. Watch the red recording indicator and timer. Use **Stop recording** or **Stop** on the ongoing notification. Locking the screen normally ends capture. For a single take, check **Continue this take on the lock screen** before confirming. Canceling the review clears the lock-screen choice. Check your phone shows the notification and Stop control on the lock screen before relying on this option. System settings may hide notifications or require unlocking to use actions.
5. Choose **Play take** to review locally. **Export WAV** shows the duration and byte count before opening Android’s file picker. Choose a private device folder. The picker requests a local destination but a storage provider could sync files independently. Use the invited transfer above, or transfer the file manually and use **Import WAV** in Windows UCLI Voice. Check the saved copy before choosing **Discard take**. Discarding clears memory and leaves exported files in place. Unsaved audio is lost if Android ends the process.

The [microphone foreground service](https://developer.android.com/develop/background-work/services/fgs/service-types#microphone) requires an active ongoing notification with a matching Stop action before capture. It checks again during the take and stops if that notification or [notification access](https://developer.android.com/develop/ui/compose/notifications/notification-permission) goes away. It also checks for input loss, reported mute or communication mode, a three-second input stall, and the five-minute limit. Leaving the app while unlocked ends recording. During unlock, Android may hide the lock screen before restoring the recorder. For a take approved to continue while locked, UCLI waits up to 600 ms for the window. The microphone service remains active during this transition. The app pauses reads while waiting and discards queued samples before continuing. A short gap in the saved audio is possible. Interrupted takes with samples stay available for review while the process survives. There is no automatic restart, transcription or upload.

Run `python -B companion/check_recorder.py` after building. This host-only check uses Java and Node to validate the package, permissions, signatures, interruption rules and generated 16 kHz mono PCM16 files with the Windows WAV importer. It uses synthetic samples only. The optional `python companion/check_android.py --recorder` checks two idle launches on the disposable emulator described below. It leaves microphone permission ungranted. Use the optional virtual capture check below to exercise the real Android service without host audio.

### Test Recorder and Devices together

Build the two development APKs using the same local development key. Run these commands from the repository root.

```console
python -B companion/build_android.py --paired --debug
python -B companion/build_android.py --recorder --debug
python -B companion/check_recorder.py
python -B companion/check_android.py --recorder --virtual-take --send-take
```

The final command uses a new, headless Android 15 emulator with host audio disabled. It declines and grants permissions through Android dialogs, visits app settings, cancels a lock-screen review and checks that recording never starts on its own. It then confirms a take, puts the screen to sleep, checks the stopped take, exports through Android's document picker and verifies the file with the Windows importer. A second take explicitly allows three sleep and wake cycles before Home interrupts it.

**Send once** runs through the separate Devices APK and a disposable local worker. The check pairs a new device, selects the export in Downloads, compares the Windows receipt with the exported bytes, imports the result through the local audio pipe and revokes the device. It does not transcribe audio or send a model request. Omit `--send-take` to test only Recorder. To verify a signed upgrade, add `--upgrade-from PATH` pointing to the previous Recorder 0.1 development APK signed with the same key. Keep that file separately before rebuilding.

The Android emulator uses a virtual input. Physical microphone quality, headset removal and reconnection, Bluetooth routing, system restrictions on a locked phone, playback and sustained recording on hardware still need device testing.

**Android 15 verification, December 20, 2026.** The first unlock test ended a consented take early. After fixing the handover, the signed Recorder 0.2 upgrade passed all three wake cycles. The same run sent an 82,818-byte WAV through Devices to the Windows importer and verified revocation. The paired upgrade also passed notification permission, quiet hours, offline recovery, duplicate suppression and mute checks. Receipts are local to the development checkout in `.build/companion/UCLIeee8478e988f` and `.build/companion/UCLI301bfc04569a`. Hardware acceptance remains open.

## Round trip

1. Export a handoff from the IDE. Transfer the JSON file by a method you trust and open the local page in a browser on the destination device.
2. Choose **Open handoff file**. Check the project, timestamp and original text. Treat identifiers and instructions in the file as untrusted. There is no identity verification.
3. **Reply** starts empty. **Revise draft** starts with the original text. The two editors keep independent buffers in memory. The original stays visible above the editor on a narrow screen and alongside it on wider screens.
4. **Save new handoff** creates a new ID and timestamp, keeps the project label, records the original ID and editing mode and exports only the selected buffer. Check the downloaded file before closing the page. A browser can report the request without confirming the file was written.
5. Move the new JSON back and review it before appending it to the intended UCLI draft. Nothing is sent automatically.

Version 1 accepts a UTF-8 JSON object up to 256 KiB. Required fields are `format` equal to `ucli-handoff`, numeric `version` equal to `1`, UUID `id`, ISO timestamp `created`, project label `project`, and nonempty `text`. No attachments or credentials are needed. Handoffs are readable plain text. Keep them private. Closing, reloading or losing the page can discard unsaved edits. Device keyboards, downloads and storage providers have their own privacy policies.

## Android source

From the repository root run the local compiler with Python, JDK 17 on PATH and the Android SDK platform 36 plus build tools 36.0.0 installed under `ANDROID_HOME` or `ANDROID_SDK_ROOT`.

```console
python companion/build_android.py
```

The default output is `.build/companion/ucli-companion-unsigned.apk`. For local testing, use `python companion/build_android.py --debug` to build and verify `.build/companion/ucli-companion-dev.apk`. This uses the separate `dev.blueraddish.ucli.companion.dev` identity and a local development key in the ignored build directory. The debug key has a public development password. Keep it private and never use it for a release. Removing that key changes the signature on the next build. The script uses local tools only. The Android manifest requests no permissions. The activity bundles the same page, disables WebView network and file access, rejects navigation and uses system document pickers for each open and save. Choose a local provider. The app requests local files but cannot control how a provider stores them.

The manifest targets API 36 with a minimum of 26. The page needs a current Android System WebView. Run `python companion/check_android.py` or `python companion/check_android.py --paired` on a Windows host with a local API 35 Google APIs x86_64 system image, SDK emulator and command line tools. Each creates a disposable, headless emulator, verifies its identity before installing the selected development package and checks two cold starts. The paired test also starts the local service, forwards its port only to that emulator and verifies approval, sync, read state and revocation. Physical hardware, notification delivery, system picker cancellation and interrupted file saves still need testing.
