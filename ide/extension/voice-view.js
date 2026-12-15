'use strict';

module.exports=(nonce,source,asset)=>`<!doctype html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${source}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${asset('workbench.css')}">
<link rel="stylesheet" href="${asset('voice.css')}">
</head><body data-view="voice">
<main id="voice">
  <div class="top">
    <div><span id="voiceMode" class="eyebrow">WINDOWS · LOCAL SPEECH</span><h1>Voice</h1></div>
    <span id="project"></span>
  </div>
  <div class="source">
    <button id="input" title="Choose a connected microphone or headset">Windows default microphone</button>
    <button id="import" title="Transcribe a transferred phone recording or local WAV file">Import WAV…</button>
  </div>
  <div id="bar">
    <div class="controls">
      <button id="mic" class="primary"><svg aria-hidden="true" viewBox="0 0 18 18"><rect x="6" y="1" width="6" height="10" rx="3"/><path d="M3 8a6 6 0 0 0 12 0M9 14v3M6 17h6"/></svg>Record</button>
      <button id="stop" disabled>Stop</button>
      <button id="cancel" class="quiet" disabled>Cancel</button>
      <span id="timer" aria-hidden="true">0:00</span>
    </div>
    <div class="status"><i aria-hidden="true"></i><span role="status">Microphone off</span></div>
  </div>
  <div class="strip">
    <label for="destination">Destination</label>
    <select id="destination">
      <option value="review">Transcript</option>
      <option value="editor">Editor selection</option>
      <option value="draft">Agent draft</option>
      <option value="assistant">Assistant command</option>
      <option value="question" hidden>Agent question</option>
      <option value="conversation">Spoken conversation</option>
    </select>
    <button id="rebind" class="quiet" aria-describedby="target" hidden>Change question…</button>
    <button id="keys" class="quiet" aria-pressed="false">Ctrl + Win off</button>
  </div>
  <p id="target" hidden></p>
  <div id="live-mode" hidden>
    <button id="live">Live phrase…</button>
    <span>Offline · Windows default input · One phrase</span>
    <p id="caption" aria-live="polite" hidden></p>
  </div>
  <details id="realtime" hidden>
    <summary id="rtToggle">OpenAI Realtime <span>Paid API · text replies</span></summary>
    <div class="rt-body">
      <p id="rtBilling"><code>gpt-realtime-2.1</code> · OpenAI API billing is separate from your ChatGPT subscription. Exact cost unknown.</p>
      <p id="rtLimits">Up to 180 seconds per session and 3 turns. Each turn allows 15 seconds of audio and 256 output tokens.</p>
      <p id="rtConsent">Approve each turn before your selected microphone streams live to OpenAI. Replies appear here as text. Your local transcript and Agent stay separate.</p>
      <div class="rt-session" aria-live="polite" aria-atomic="true">
        <strong id="rtStage" tabindex="-1"></strong>
        <span id="rtTurns"></span>
      </div>
      <p id="rtDetail"></p>
      <p id="rtDevice"></p>
      <div class="controls">
        <button id="rtConnect" aria-describedby="rtBilling rtLimits rtConsent">Review paid session…</button>
        <button id="rtRecord" class="primary" aria-describedby="rtDevice rtLimits rtBilling" hidden>Review live microphone…</button>
        <button id="rtFinish" class="primary" hidden>Finish turn</button>
        <button id="rtDisconnect" hidden>Disconnect</button>
      </div>
      <section id="rtResponse" hidden>
        <h2 id="rtResponseHeading">Realtime reply</h2>
        <div id="rtAnswer" tabindex="0" aria-labelledby="rtResponseHeading"></div>
      </section>
    </div>
  </details>
  <p id="commands" hidden>Try “what needs me”, “open reminders”, “open notes”, “show schedules”, “open inbox” or “open agent”. Review each command before it opens.</p>
  <div class="editor">
    <textarea placeholder="Speak, import a recording or type here…" maxlength="32000" aria-label="Editable transcript"></textarea>
    <div class="controls">
      <button id="retry" class="quiet" disabled>Retry audio</button>
      <button id="clear" class="quiet">Clear</button>
      <span id="count">0 characters</span>
    </div>
  </div>
  <div class="controls output">
    <button id="use" class="primary" disabled>Save take</button>
    <button id="promptify" disabled>Promptify…</button>
    <button id="context" class="quiet" title="Review one project note for the next model action">Add note…</button>
    <button id="keep" hidden>Save take</button>
    <button id="recent">Recent takes</button>
  </div>
  <section hidden id="exchange">
    <h2>Last spoken turn</h2>
    <p id="answer"></p>
    <div class="controls">
      <button id="next" title="Clear the transcript and keep this turn for review with the next question">Next turn</button>
      <span>Clear ends the exchange. Recording always starts manually.</span>
    </div>
  </section>
  <section hidden id="proposal">
    <h2>Proposed rewrite</h2>
    <p id="warning"></p>
    <textarea aria-label="Proposed rewrite" maxlength="32000"></textarea>
    <button id="accept">Use rewrite</button> <button id="discard">Dismiss</button>
  </section>
  <div class="controls secondary">
    <button id="read" disabled>Read aloud</button>
    <button id="reply">Read latest reply…</button>
    <button id="alert" hidden>Read alert…</button>
    <button id="mute" aria-pressed="false">Mute speech</button>
    <button id="vocabulary">Vocabulary…</button>
  </div>
  <details id="privacy">
    <summary>Shortcuts, phones and privacy</summary>
    <p>Hold Space on the page background for 300 ms and wait for Listening. Release to transcribe, or double-tap to start and stop. Triple-tap returns to the transcript or toggles Assistant recording. Escape cancels.</p>
    <p>Ctrl + Win is optional and stays active outside UCLI until disabled or this tab closes. Other input can cancel a hold. Do not use it alongside another app listening for the same shortcut.</p>
    <p>Transfer a phone recording as uncompressed 16-bit PCM WAV, mono or stereo, 8–48 kHz. You can also choose a phone or headset already connected as a Windows input. Each recording can last up to five minutes.</p>
    <p>Record and Live phrase use local recognition. Paid Realtime sends live audio to OpenAI only after separate approval. The latest audio is kept in memory for retry until you clear it, replace it or close this tab. Saved text takes stay here until the tab closes. Project vocabulary persists. Promptify can work offline. Model requests have a separate review and may use credits.</p>
  </details>
</main>
<script nonce="${nonce}" src="${asset('voice.js')}"></script>
</body></html>`;
