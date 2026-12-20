# Voice in UCLI

Open **Voice** with Ctrl+Alt+Shift+V in a trusted local Windows workspace.
The first row names the input and offers **Import WAV**. Record controls,
actual capture status and the destination stay above the editable transcript.
A narrow editor wraps the same controls instead of hiding them in a menu.
The text remains available while you compare a proposed rewrite.

## Live captions for one phrase

In **Spoken conversation**, choose **Windows default microphone** and then **Live phrase**. Confirm **Listen**. The panel displays tentative words during recognition. Windows stops after the first phrase or a 45-second timeout. Stop, loss of focus or closing the panel discards the partial phrase. No audio file is saved. Use **Record** for a take that can be retried.

The final text goes into the editable transcript. Choosing **Review turn** shows the selected model and credit warning. A model request still needs approval. Replies can stream into the panel during the turn. The microphone stays off during playback and a new recording requires another action. This is turn-based voice with live captions. The paid option below runs separately.

## Optional paid Realtime voice

In a trusted Windows project, choose **Spoken conversation** and expand **OpenAI Realtime**. Finish other Voice actions and disable global Ctrl+Win first. The project's model permissions must allow direct API requests. This path is experimental. Only local tests have run.

1. Use **Review paid session**. Check the project, destination, model and billing warning. Cancel here to return to local speech. Continue only if you want to use a separately billed OpenAI API key. Enter the key in the editor's password field. UCLI passes it to the Windows helper for this connection and does not save it with the project or send it to the webview.
2. Check the selected input. **Review live microphone** asks for a new decision each turn. Approving streams live sound, including people nearby, directly to OpenAI. Your existing transcript, saved takes and Agent draft stay local.
3. Choose **Finish turn** to request a text reply. At 15 seconds the audio stops. Finish or disconnect manually. Earlier turns in this connection can inform subsequent replies. The panel shows the latest reply until a new turn starts or the connection ends.
4. Choose **Disconnect**, **Stop** or Escape to release the session. Hiding Voice, leaving the editor window or changing projects also ends it. Audio already sent may still be processed and billed. There is no automatic reconnect or retry.

UCLI limits each connection to three minutes, three turns and 256 output tokens per reply, with tools disabled. These limits do not guarantee a particular price. The Windows helper uses a direct WebSocket to `api.openai.com` for `gpt-realtime-2.1`. See [OpenAI WebSockets](https://developers.openai.com/api/docs/guides/realtime-websocket), [Realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations) and [model details](https://developers.openai.com/api/docs/models/gpt-realtime-2.1). Live access, remote event compatibility and costs remain unverified.

## Record and review

1. Use the Windows default input or choose a listed microphone, headset or
   phone exposed as a Windows sound input. Selection lasts for this Voice tab.
   Reselect after a disconnect. UCLI does not change the Windows default.
2. Choose a destination before capturing. **Transcript** keeps text in Voice.
   Other choices are **Editor selection**, **Agent draft**, **Assistant command**,
   **Agent question** and **Spoken conversation**. Press **Record** and wait
   for **Listening**. A named Windows mutex prevents another UCLI
   voice window from starting capture or speaking over the microphone.
3. Stop to transcribe the whole take with the installed Windows dictation
   engine. Takes are limited to five minutes. Escape cancels a pending or
   active action. A short hold released during device startup cancels capture.
   Voice stops a stalled microphone after 12 seconds of startup or five
   seconds without usable samples during capture. Ordinary silence still
   provides samples. Realtime disconnects without requesting a new reply.
   If the microphone disconnects and returns partial audio, **Retry audio**
   can transcribe what arrived. Losing focus during local capture stops
   recording and keeps any complete audio received so far for retry.
   Retrying an unchanged take replaces its last recognition result. When
   you edit first, the retry appends to preserve your changes.
4. Edit the text. **Save take** keeps up to 20 text snapshots in this tab.
   **Recent takes** appends a selected snapshot. Use **Search full
   transcripts** to match a phrase beyond a preview. **Clear** releases the
   latest retry audio, clears the transcript and ends the spoken exchange. Closing Voice clears tab history.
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
mouse movement, can cancel a held shortcut or interrupt a sequence between
taps. **Stop** or Escape also clears a pending gesture before it can open
the microphone. A separate single hold leaves continuous capture running.
Windows may reserve shortcuts or
handle them before UCLI. No typed characters are collected. The helper adds
a tray icon. A blue microphone means idle. Three amber dots mean waiting.
A white dot on red means Windows has announced capture readiness. The glyph
and tooltip change immediately and the background blends over 240 ms. A
second change during the fade starts at the current color.
Capture initiated by the global shortcut can continue when another
app has focus. Use the tray menu, disable the shortcut in Voice, close the tab,
or change projects to end monitoring. It is off at startup.

## Review output

* **Editor selection** captures a single cursor or selection from the local
  project file active when you open Voice. Select up to 4,000 characters.
  **Review insertion** shows the file, location, original selection and
  replacement. **Insert** applies one undoable editor change. No clipboard or
  simulated keystrokes are used. Changing or reopening the document invalidates
  the target. Open Voice from the intended file again for a new target.
* **Append to Agent** adds text to the selected project's editable draft.
  Selecting this destination freezes the conversation and current draft.
  If either changes, switch destinations and choose **Agent draft** again.
* **Agent question** binds the transcript to one current unread question.
  Search by team member, pane, session or turn. **Change question** keeps
  the transcript while you select another target. Cancel to keep the first
  target. A new request from the same actor or a stopped member makes the
  original target stale. Other teammates may have pending questions in
  the same pane.
* Choose **Review reply** to check the project, actor, turn and text.
  **Save private reply** keeps up to 500 characters as a plain text note
  linked to that question. The question stays unread. Open **Assistant →
  Notes → Review private reply** to find the answer after closing Voice.
  Private replies stay out of draft actions, briefing sources and **Add
  note**. The editable transcript stays in Voice until cleared or closed.
* **Open prompt** takes you to the source. Claude Code opens the native
  request inspector, where you can check the exact request before showing
  a live terminal. Opening the original prompt marks it read. Enter any
  reply manually in the native client. Voice cannot approve permissions.
* **Review command** recognizes only “what needs me”, “open notes”, “open
  reminders”, “show schedules”, “open inbox” and “open agent”. Confirm before
  opening a view. The command does not type replies or approve permissions.
* **Vocabulary** manages project-specific corrections. Pause corrections and
  retry a recording to inspect the engine's uncorrected transcript.
* **Promptify** offers offline cleanup, a vocabulary preview and **Clarify locally**.
  Answer questions about the outcome, constraints and assumptions to verify.
  Skip a question with Enter or discard the answers with Esc. Compare the
  editable prompt with the original. For a model rewrite or clarifying
  questions, select a project model and review its route and retention rules.
  **Use rewrite** replaces the transcript. **Revert to original** restores it.
* **Add note** explicitly selects one ordinary Assistant note from this
  project for the next model review. Private reply notes are excluded.
  Select **No note** to remove it. Review the exact payload before continuing.
  Changing the selected note invalidates the review.
* **Read aloud**, **Read latest reply** and **Read alert** use the Windows
  speaking voice on request. A changed source requires a new selection.
  Quiet hours and mute block speech initiation. **Stop** interrupts playback.
  Reading an alert does not mark it read. Snoozed alerts stay silent.
  Voice remembers up to 100 successfully read alerts and model replies in
  this tab. Interrupted speech remains available to retry.

## Read a selected result once

In the current trusted Windows project, choose **Read briefing aloud once**
from a saved local briefing or **Review in Voice** from an eligible shared
update in Devices. Inspect the complete text and project in the confirmation
dialog. Cancelling keeps the result available. **Read once** opens Voice
and waits for the shared audio lock before reserving the result.

Stop, mute, a project change, or hiding Voice cancels playback. Assistant
quiet hours and shared device notification rules still apply. Once reserved,
the result cannot play again from that action even after a crash or restart.
A reservation does not prove the full text was heard. The transcript and
Agent draft remain unchanged. No model request or microphone is needed.

## Spoken conversation

**Spoken conversation** is turn-based. Record or type a question, then
choose **Review turn**. Local Windows speech handles transcription and
playback. Your selected project model receives text only after review.
Choose a local model for local processing. A connected provider may charge
for each turn. Requests and results are retained in Model Attempts.

Voice reads a completed reply aloud while the tab is visible, UCLI has focus
and speech is enabled. Quiet hours still apply. **Next turn** clears the
transcript and carries one previous question and reply into the next review.
Recording always requires a new gesture or button press. **Clear** or a
destination change ends the exchange. The model history remains available.

**Stop** or **Cancel** interrupts capture, playback or the current Voice
model request. Cancelling the connection cannot confirm that a remote
provider stopped processing. Check Model Attempts before retrying.
Closing Voice or changing projects cancels the active request.

## Acceptance scope

Run `node --test ide/tests/voice.test.js` for synthetic input and controlled
process streams. The fixtures also exercise reviewed document edits, exact
alert and conversation bindings, local previews and isolated model cancellation.
On Windows, run `node ide/tests/check_speech.js --acceptance` with an installed
English speaking voice and compatible offline dictation language. Windows
synthesizes a fixed sample into an in-memory WAV and recognizes its text.
The test compiles the same C# modifier filter and audio lock used by Voice.
It supplies synthetic modifier states and times, including a wrapping
Windows tick counter. Two threads compete for an isolated test mutex.

The resulting events drive the real Voice controller through holds, shortcut
conflicts, double taps and both triple-tap modes. A simulated disconnect
retains the generated PCM. Two native recognition retries check project
vocabulary and uncorrected text before a reviewed selection replacement
and draft append in a disposable editor fixture. The test never starts
the global listener, opens a microphone, sends keystrokes or plays audio.
The separate `--fixture` mode writes only the generated WAV for editor QA.

Run `node ide/tests/check_playback.js` separately on Windows with English speech support. It redirects the reviewed speech helper to a memory stream and checks alerts and replies with Windows dictation. It also checks cancellation, quiet hours, replay and contention for the audio lock. No speaker or microphone is used.

Physical acceptance still needs a Windows dictation language,
microphone permission, a local input and an installed speaking voice. Verify
device removal, global shortcut collisions, a partial hold, five-minute
limits, real speech, headset and phone input, cancellation and tray shutdown
before claiming hardware support. These tests do not cover cloud realtime
conversation, automatic delivery or pairing a phone microphone.
