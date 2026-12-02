# Voice in UCLI

Open **Voice** with Ctrl+Alt+Shift+V in a trusted local Windows workspace.
The first row names the input and offers **Import WAV**. Record controls,
actual capture status and the destination stay above the editable transcript.
A narrow editor wraps the same controls instead of hiding them in a menu.
The text remains available while you compare a proposed rewrite.

## Record and review

1. Use the Windows default input or choose a listed microphone, headset or
   phone exposed as a Windows sound input. Selection lasts for this Voice tab.
   Reselect after a disconnect. UCLI does not change the Windows default.
2. Choose **Transcript**, **Agent draft** or **Assistant**. Press **Record**
   and wait for **Listening**. A named Windows mutex prevents another UCLI
   voice window from starting capture or speaking over the microphone.
3. Stop to transcribe the whole take with the installed Windows dictation
   engine. Takes are limited to five minutes. Escape cancels a pending or
   active action. A short hold released during device startup cancels capture.
   If the microphone disconnects and returns partial audio, **Retry audio**
   can transcribe what arrived. A retry appends the result to the transcript.
4. Edit the text. **Save take** keeps up to 20 text snapshots in this tab.
   **Recent takes** appends a selected snapshot. **Clear** releases the latest
   retry audio and clears the transcript. Closing Voice clears tab history.
   Switching projects stops capture. Workspace storage retains up to 100
   explicitly saved vocabulary corrections per project.

Use **Import WAV** to transcribe a transferred recording from a phone. Choose
a local uncompressed 16-bit PCM WAV with one or two channels at 8–48 kHz,
up to five minutes and 64 MiB. The importer converts it to mono 16 kHz in
memory. UCLI does not pair or install anything on a phone. Bluetooth audio
requires an input exposed by Windows.

## Gestures

With the page background focused, hold Space for 300 ms, then release to finish.
Double-tap to toggle recording. Triple-tap focuses the transcript, or toggles
recording if the selected destination is Assistant. Text fields retain normal
Space behavior. Local capture stops when the tab or editor loses visibility
or the window loses focus.

**Ctrl + Win off** opens a consent prompt for system-wide gestures. Pause other
tools using this chord, including standalone Murmur, before enabling it.
The helper checks only Ctrl, Windows, Shift, Alt and the Windows last-input
timestamp. It leaves normal key delivery to Windows. Extra input, including
mouse movement, can cancel a held shortcut. Windows may reserve shortcuts or
handle them before UCLI. No typed characters are collected. The helper adds
a tray icon. Capture initiated by the global shortcut can continue when another
app has focus. Use the tray menu, disable the shortcut in Voice, close the tab,
or change projects to end monitoring. It is off at startup.

## Review output

* **Append to Agent** adds text to the selected project's editable draft.
  There is no automatic submission or paste into the foreground application.
* **Review command** recognizes only “what needs me”, “open notes”, “open
  reminders”, “show schedules”, “open inbox” and “open agent”. Confirm before
  opening a view. The command does not type replies or approve permissions.
* **Promptify** sends text to the chosen model only after model review.
  Check its route and retention rules before proceeding. Compare a rewrite
  or clarification questions and choose whether to use, revert or dismiss.
* **Read aloud**, **Read latest reply** and **Read alert** use the Windows
  speaking voice on request. A changed source requires a new selection.
  Quiet hours and mute block speech initiation. **Stop** interrupts playback.
  Reading an alert does not mark it read.

## Acceptance scope

Run `node --test ide/tests/voice.test.js` for synthetic input and controlled
process streams. Physical acceptance still needs a Windows dictation language,
microphone permission, a local input and an installed speaking voice. Verify
device removal, global shortcut collisions, a partial hold, five-minute
limits, real speech, headset and phone input, cancellation and tray shutdown
before claiming hardware support. These tests do not cover cloud realtime
conversation, automatic delivery or pairing a phone microphone.
