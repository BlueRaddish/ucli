# UCLI Handoff

This offline companion lets you take a single editable draft from UCLI to another device and bring a reply or revision back. The standalone page is [index.html](index.html). It needs a modern browser with local file selection, downloads and Web Crypto random values. No server, account or network request is required.

## UCLI Devices for Android

The optional Devices APK opens a local port form. **Connect** opens the project inbox and **Open handoff file** goes to the separate offline reader. Closing the connection discards the in-memory session. Use the desktop Devices command to revoke an old session.

1. Run `python companion/build_android.py --paired --debug`. Install the separate `ucli-companion-paired-dev.apk` only on a trusted test device. For an update, install a later build signed with the same key. Release signing remains separate.
2. In UCLI, start Devices for the selected project. Forward its exact port over your own trusted private connection to the same port on the phone's loopback interface. For an already authorized development device, use `adb -s SERIAL reverse tcp:PORT tcp:PORT` with the actual serial and port. The listener stays local. Use only a trusted forward.
3. Enter that port, request a code in the editor and check the displayed characters on both ends before approving. Keep the app open while syncing. Only the paired build requests Internet access. It loads the bundled dashboard and uses the selected loopback port for the device API. It has no native file bridge in this view.
4. Disconnect the tab, revoke the device in the editor and remove the forward with `adb -s SERIAL reverse --remove tcp:PORT` when done. Reopen and pair again if the session was lost. Background notifications and physical-device testing are pending.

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
