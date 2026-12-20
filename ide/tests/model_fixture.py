"""Offline Ollama protocol fixture for the disposable VSCodium editor check.

Only synthetic prompts are accepted. The listener is IPv4 loopback, has no
credentials, no proxy support and no code path to a real model service.
"""
import hashlib
import http.server
import json
from pathlib import Path
import socket
import threading
import time

MODEL = 'ucli-fixture:qa'
DIGEST = '1' * 64
DRAFT = 'Unsent follow-up survives restart'
FOLLOW = 'Synthetic follow-up for the local fixture'
INTERRUPT = 'Synthetic interruption for the local fixture'
FIRST = 'Streaming local fixture\n~~~js\nconst sample = "<img src=x>";'
ANSWER = FIRST + '\n~~~\nComplete ☕'
SECOND = 'Confirmed follow-up pair'
PARTIAL = 'Partial result pending stop'
BOUNDARY = b"const host = '127.0.0.1', port = 11434;"


def expected_messages(number):
    first = {'role': 'user', 'content': DRAFT}
    second = {'role': 'user', 'content': FOLLOW}
    if number == 1:
        return [first]
    if number == 2:
        return [first, {'role': 'assistant', 'content': ANSWER}, second]
    if number == 3:
        return [second, {'role': 'assistant', 'content': SECOND}, {'role': 'user', 'content': INTERRUPT}]
    raise ValueError('unexpected submission')


def request_body(number):
    return {'model': MODEL, 'stream': True, 'think': 'low',
            'messages': expected_messages(number), 'options': {'num_predict': 2048 if number == 1 else 512}}


def frame(content, done=False):
    value = {'model': MODEL, 'done': done, 'message': {'role': 'assistant', 'content': content}}
    if done:
        value.update(done_reason='stop', prompt_eval_count=18, eval_count=5)
    return (json.dumps(value, ensure_ascii=False) + '\n').encode('utf-8')


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(25)

    def respond(self, status, value):
        payload = json.dumps(value).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        fixture = self.server.fixture
        with fixture.lock:
            fixture.connections += 1
        if self.client_address[0] != '127.0.0.1' or self.headers.get('Host') != f'127.0.0.1:{fixture.port}':
            return self.respond(403, {})
        if any(name in self.headers for name in ('Authorization', 'Proxy-Authorization', 'Cookie', 'X-API-Key',
                                                  'Origin', 'Transfer-Encoding')):
            return self.respond(403, {})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 <= length <= 8192:
                raise ValueError()
            body = json.loads(self.rfile.read(length)) if length else None
        except (ValueError, UnicodeError, OSError):
            return self.respond(400, {})
        model = {'name': MODEL, 'digest': DIGEST, 'size': 1048576}
        catalog = {
            '/api/version': {'version': '1.2.3'},
            '/api/status': {'cloud': {'disabled': True}},
            '/api/tags': {'models': [model, {**model, 'name': 'excluded:cloud'}]},
        }
        if self.command == 'GET' and body is None and self.path in catalog:
            fixture.record(self.path)
            return self.respond(200, catalog[self.path])
        if self.command == 'POST' and self.path == '/api/show' and body == {'model': MODEL}:
            fixture.record(self.path)
            return self.respond(200, {'capabilities': ['completion'], 'thinking': {'values': ['low', 'high']},
                                      'serving_context_length': 8192})
        if self.command != 'POST' or self.path != '/api/chat':
            return self.respond(404, {})
        with fixture.lock:
            turn = fixture.turns + 1
            if turn > 3 or body != request_body(turn):
                fixture.rejected += 1
                return self.respond(422, {})
            fixture.turns = turn
            fixture.record(self.path, messages=len(body['messages']), effort=body['think'],
                           limit=body['options']['num_predict'])
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.send_header('Connection', 'close')
        self.end_headers()
        try:
            if turn == 1:
                self.wfile.write(frame(FIRST))
                self.wfile.flush()
                if not fixture.release.wait(25):
                    return
                tail = frame(ANSWER[len(FIRST):], True)
                split = tail.index('☕'.encode()) + 1
                self.wfile.write(tail[:split])
                self.wfile.flush()
                self.wfile.write(tail[split:])
            elif turn == 2:
                self.wfile.write(frame(SECOND, True))
            else:
                self.wfile.write(frame(PARTIAL))
                self.wfile.flush()
                # No terminal row. Only a client disconnect can complete this check.
                try:
                    if self.connection.recv(1) == b'':
                        fixture.disconnected.set()
                except ConnectionResetError:
                    fixture.disconnected.set()
        except (BrokenPipeError, ConnectionResetError, socket.timeout):
            pass


class ModelFixture:
    def __init__(self, proof, extension, driver):
        self.proof = Path(proof).resolve(strict=True)
        self.turns = self.rejected = self.connections = 0
        self.completed_at = None
        self.lock = threading.RLock()
        self.requests = []
        self.release = threading.Event()
        self.disconnected = threading.Event()
        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.fixture = self
        self.port = self.server.server_port
        try:
            if self.port == 11434 or not 1024 <= self.port <= 65535:
                raise RuntimeError('Unsafe QA port')
            self.endpoint = f'http://127.0.0.1:{self.port}'
            self.configure(Path(extension), Path(driver))
            self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
            self.thread.start()
        except BaseException:
            self.server.server_close()
            raise

    def configure(self, extension, driver):
        parent = self.proof / 'extensions'
        if extension.resolve(strict=True).parent != parent or driver.resolve(strict=True).parent != parent:
            raise ValueError('Model checks require disposable extension directories')
        source = extension / 'models-ollama.js'
        if source.resolve(strict=True) != source or source.stat().st_nlink != 1:
            raise ValueError('Expected a private copy of the Ollama adapter')
        original = source.read_bytes()
        if original.count(BOUNDARY) != 1:
            raise ValueError('Ollama transport changed. Review the QA port binding first.')
        replacement = BOUNDARY.replace(b'11434', str(self.port).encode('ascii'))
        instrumented = original.replace(BOUNDARY, replacement)
        if instrumented.replace(replacement, BOUNDARY) != original:
            raise ValueError('Port binding is not reversible')
        self.hashes = {'production': hashlib.sha256(original).hexdigest(),
                       'fixture': hashlib.sha256(instrumented).hexdigest()}
        with (driver / 'fixture-ollama.js').open('xb') as output:
            output.write(instrumented)

    def record(self, path, **fields):
        with self.lock:
            self.requests.append({'path': path, **fields})

    def no_replay(self):
        with self.lock:
            return self.completed_at == self.connections and self.turns == 3 and not self.rejected

    def close(self):
        self.release.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        with self.lock:
            receipt = {'hashes': self.hashes, 'endpoint': self.endpoint, 'turns': self.turns,
                       'rejected': self.rejected, 'requests': self.requests,
                       'client_disconnected': self.disconnected.is_set(), 'no_replay': self.no_replay()}
            (self.proof / 'model-transport.json').write_text(json.dumps(receipt, indent=2), encoding='utf-8')

    def exercise(self, *, page, agent, native, action, enter, check):
        def wait_for(predicate, label):
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                if self.rejected:
                    raise AssertionError(f'Unexpected chat payload during {label}')
                if predicate():
                    return
                time.sleep(.08)
            raise TimeoutError(f'{label} · {self.turns} approved requests received')

        def ready():
            return agent.evaluate('!document.querySelector("#request").disabled')

        def confirm(button, *required):
            dialog = native.locator('.monaco-dialog-box')
            dialog.wait_for()
            detail = dialog.inner_text()
            for value in required:
                if value not in detail:
                    raise AssertionError(f'Missing expected review detail {value!r}')
            clicked = native.evaluate('(()=>{const target=Array.from(document.querySelectorAll('
                                      '".monaco-dialog-box .monaco-button")).find(b=>b.innerText.trim()==='
                                      + json.dumps(button) + ');if(!target)return false;target.click();return true})()')
            if not clicked:
                raise AssertionError(f'Missing review action {button}')
            wait_for(lambda: dialog.count() == 0, 'close review confirmation')

        def latest(count, state, answer):
            actual = agent.evaluate('Array.from(document.querySelectorAll(".model-reply"),'
                                    'a=>({state:a.querySelector(".state").textContent,text:a.textContent}))')
            return bool(actual and len(actual) == count and actual[-1]['state'] == state and answer in actual[-1]['text'])

        def capture(name):
            agent.evaluate('document.querySelector(".model-reply:last-child").scrollIntoView({block:"end"})')
            page.screenshot(path=str(self.proof / name))

        def follow(text, previous, answer):
            agent.evaluate('document.querySelector(".model-reply:last-child .reply-meta button").click()')
            enter('finished · ' + MODEL, 'Follow up')
            enter('Follow up with ' + MODEL, text)
            confirm('Send once', self.endpoint, MODEL, previous, answer.splitlines()[0], text)

        proof = action('modelFixture', endpoint=self.endpoint)
        if not isinstance(proof, dict) or proof.get('endpoint') != self.endpoint:
            raise RuntimeError('QA transport not bound. No model action is allowed.')
        check(self.connections == 0, 'Model fixture sees no automatic metadata or chat requests')
        def pin(field):
            return agent.locator('#pin-' + field)
        check(agent.evaluate('document.querySelectorAll("#route-pins button:enabled").length') == 5,
              'All five settings can be edited from the Agent composer')
        pin('provider').click()
        enter('Choose provider ·', 'Ollama')
        enter('Installed models · Ollama', MODEL)
        enter('Effort · ' + MODEL, 'low')
        wait_for(ready, 'selected local route')
        check(MODEL in agent.locator('#model').inner_text() and 'effort low' in agent.locator('#route-info').inner_text(),
              'Agent selects the synthetic local model and its advertised effort')
        action('tool',name='modelDiagnostics')
        enter('Provider capabilities', 'Ollama')
        enter('Ollama ·', 'Refresh catalog only')
        confirm('Refresh catalog', self.endpoint, 'No prompt')
        enter('Cached catalog · Ollama', MODEL)
        confirm('Check local model', DIGEST, 'Text support and effort unverified')
        summary = native.locator('.monaco-dialog-box')
        summary.wait_for()
        check(all(term in summary.inner_text() for term in
                  ['Local model checked', MODEL, 'cloud disabled', 'low', 'high', '8192', DIGEST]),
              'Catalog refresh checks the exact local weights, effort, context and cloud policy')
        native.evaluate('document.querySelector(".monaco-dialog-box .monaco-button").click()')
        wait_for(ready, 'return from model inspection')
        check(MODEL in pin('model').inner_text() and 'low' in pin('effort').inner_text()
              and self.turns == 0 and agent.locator('#prompt').input_value() == DRAFT,
              'Checking the catalog leaves selection, effort and unsent draft intact')
        pin('account').click()
        confirm('Cancel', 'Local Ollama models use no account')
        wait_for(ready, 'dismissed local account help')
        pin('permissions').click()
        enter('Project model permissions ·', 'Local Ollama only')
        confirm('Change permissions', 'All reviewed routes', 'Local Ollama only')
        wait_for(lambda: ready() and 'Local Ollama only' in pin('permissions').inner_text(), 'restricted policy')
        pin('effort').click()
        enter('Effort · ' + MODEL, 'high')
        wait_for(lambda: ready() and 'high' in pin('effort').inner_text(), 'high effort')
        pin('model').click()
        enter('Installed models · Ollama', MODEL)
        wait_for(ready, 'reviewed model')
        check(MODEL in pin('model').inner_text() and 'high' in pin('effort').inner_text()
              and 'Local Ollama only' in pin('permissions').inner_text() and self.turns == 0
              and agent.locator('#prompt').input_value() == DRAFT,
              'Account help, permission change and model reselection keep the draft and compatible effort')
        page.screenshot(path=str(self.proof / 'model-pins.png'))
        pin('effort').click()
        enter('Effort · ' + MODEL, 'low')
        wait_for(lambda: ready() and 'low' in pin('effort').inner_text(), 'low effort')
        pin('permissions').click()
        enter('Project model permissions ·', 'All reviewed routes')
        confirm('Change permissions', 'Local Ollama only', 'All reviewed routes')
        wait_for(lambda: ready() and 'All reviewed routes' in pin('permissions').inner_text(), 'restored policy')
        check(self.turns == 0 and 'low' in pin('effort').inner_text(),
              'Restoring the original test policy does not send or change effort')
        def choose(label):
            wait_for(ready, 'ready for model options')
            agent.locator('#model').click()
            enter('Model ·', label)

        choose('Save personal defaults')
        confirm('Save defaults', 'effort low · 2048 tokens max')
        choose('Change response limit')
        enter('Maximum generated tokens','512')
        choose('Save as project preset')
        enter('Name this project preset','Compact local')
        choose('Apply personal defaults')
        confirm('Apply defaults', 'Current · effort low · 512 tokens max', 'Personal · effort low · 2048 tokens max')
        wait_for(lambda: ready() and '2048' in agent.locator('#route-info').inner_text(), 'applied personal defaults')
        choose('Use Compact local')
        wait_for(lambda: ready() and '512' in agent.locator('#route-info').inner_text(), 'restored project preset')
        choose('Forget personal defaults')
        confirm('Forget defaults','Forget personal defaults?')
        wait_for(ready, 'removed personal defaults')
        check('512' in agent.locator('#route-info').inner_text() and self.turns==0,
              'A named project preset survives applying and forgetting personal defaults without sending')
        choose('Plan model and effort')
        enter('Plan model and effort','This task needs tools')
        enter('No compatible tool route')
        check(self.turns==0 and '512' in agent.locator('#route-info').inner_text(),
              'A task requiring tools cannot silently select a text-only model')
        choose('Plan model and effort')
        enter('Plan model and effort','Review or reason through code')
        enter('Response budget','4096')
        enter('Effort override','Suggest effort')
        enter('Review saved routes','Quality preference')
        enter('Quality preference ·',MODEL)
        enter('Review saved routes','Suggested')
        confirm('Cancel','Your quality preference','effort high','512 tokens max','Text only','capacity unknown')
        wait_for(ready,'cancel plan')
        check(self.turns==0 and 'effort low' in agent.locator('#route-info').inner_text(),
              'Task planning explains quality preference and respects the preset budget and cancellation')
        agent.locator('#request').click()
        confirm('Cancel', self.endpoint, DIGEST, DRAFT, 'effort low')
        wait_for(ready, 'dismissed local request')
        check(self.turns == 0 and not action('state')['attempts'], 'Declining model review starts no attempt')
        agent.locator('#request').click()
        confirm('Adjust once…', self.endpoint, DIGEST, DRAFT, '512 tokens max')
        enter('Effort for this prompt','low')
        enter('Output limit for this prompt','2048')
        confirm('Send once', self.endpoint, DIGEST, DRAFT, 'model from preset · Compact local',
                'effort from prompt override', 'limit from prompt override', 'trusted project',
                'This prompt only.', 'effort low · 512 tokens max')
        check(True, 'One prompt can override a preset only after final review of every setting source')
        wait_for(lambda: latest(1, 'running', FIRST.splitlines()[0]), 'partial first turn')
        check(agent.evaluate('document.querySelectorAll("#route-pins button:disabled").length') == 5,
              'The composer locks all five controls while a response is streaming')
        check(self.turns == 1 and not ready(), 'The real Agent renders a partial stream before the server finishes')
        check(agent.evaluate('document.querySelector(".answer code").textContent')==FIRST.splitlines()[-1]
              and 'Incomplete block' in agent.locator('.answer').inner_text()
              and agent.locator('.answer img').count()==0 and agent.locator('.answer button').count()==1,
              'An unfinished fenced code block renders as inert text with an explicit copy control')
        agent.locator('#prompt').fill('Next unsent question')
        wait_for(lambda: action('state')['draft']=='Next unsent question', 'typing during stream')
        agent.evaluate('document.querySelector(".model-request").open=true')
        capture('model-stream.png')
        wait_for(lambda: latest(1, 'waiting', FIRST.splitlines()[0]), 'quiet stream still listening')
        check('Still listening' in agent.locator('.reply-status').inner_text() and
              agent.locator('#prompt').input_value() == 'Next unsent question' and
              agent.evaluate('document.getElementById("stop-model").getClientRects().length > 0') and self.turns == 1 and not ready(),
              'A quiet partial stream shows waiting while preserving the draft, stop control and single request')
        self.release.set()
        wait_for(lambda: latest(1, 'finished', 'Complete ☕') and ready(), 'complete first turn')
        check(agent.evaluate('document.querySelector(".model-request").open') and
              agent.locator('#prompt').input_value()=='Next unsent question' and
              'Still listening' not in agent.locator('.reply-status').inner_text() and
              'Incomplete block' not in agent.locator('.answer').inner_text(),
              'Finishing a split UTF-8 stream preserves expanded details and the next draft')
        agent.locator('#prompt').fill(DRAFT)
        wait_for(lambda: action('state')['draft']==DRAFT, 'restore QA draft')
        follow(FOLLOW, DRAFT, ANSWER)
        wait_for(lambda: latest(2, 'finished', SECOND) and ready(), 'reviewed follow-up')
        check('512' in agent.locator('#route-info').inner_text(),'The next turn returns to the original 512-token cap')
        check(self.turns == 2, 'Follow-up transmits only the previous prompt, its answer and the new prompt')
        follow(INTERRUPT, FOLLOW, SECOND)
        wait_for(lambda: latest(3, 'running', PARTIAL), 'stream pending interruption')
        agent.locator('#stop-model').click()
        confirm('Stop listening', 'Stop this model request?', MODEL)
        wait_for(lambda: latest(3, 'unknown', PARTIAL) and self.disconnected.is_set() and ready(), 'uncertain stop')
        check(self.turns == 3 and not self.rejected, 'Stop disconnects the selected request and retains the uncertain partial answer')
        last='.model-reply:last-child '
        timeline=agent.evaluate('document.querySelector(".model-reply:last-child .reply-activity").textContent')
        check('Stop requested' in timeline and 'Outcome uncertain' in timeline and
              'unconfirmed' in agent.locator(last+'.reply-status').inner_text(),
              'Stopped stream has a visible timeline and an explicit uncertain cancellation notice')
        capture('model-interruption.png')
        agent.get_by_role('button',name='Attempts',exact=True).click()
        enter('Model attempts', INTERRUPT)
        enter('unknown · '+MODEL,'Review uncertain outcome')
        confirm('Cancel','Acknowledge the unknown outcome?','A future send could repeat this request')
        wait_for(ready,'declined review')
        check(self.turns==3 and action('state')['attempts'][-1]['state']=='unknown',
              'Searching and cancelling review of an uncertain attempt never resubmits it')
        agent.locator('#model').click()
        enter('Model ·', 'Clear selection')
        wait_for(lambda: not ready() and 'Choose model' in agent.locator('#model').inner_text(), 'clear model selection')
        snapshot = action('state')
        check(not snapshot['modelConnected'] and snapshot['draft'] == DRAFT and
              [r['state'] for r in snapshot['attempts']] == ['finished', 'finished', 'unknown'],
              'Clearing the route keeps the unsent draft and all three local attempts')
        with self.lock:
            self.completed_at = self.connections
