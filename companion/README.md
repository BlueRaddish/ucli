# UCLI Handoff

This offline companion lets you take a single editable draft from UCLI to another device and bring a reply or revision back. The standalone page is [index.html](index.html). It needs a modern browser with local file selection, downloads and Web Crypto random values. No server, account or network request is required.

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

The manifest targets API 36 with a minimum of 26. The page needs a current Android System WebView. Android device behavior, installation, system picker cancellation, interrupted saves, desktop browser downloads, themes and narrow touch layouts await the combined manual test pass. Device pairing, push notifications, cloud jobs, authentication, durable sync and signed releases remain outside this companion.
