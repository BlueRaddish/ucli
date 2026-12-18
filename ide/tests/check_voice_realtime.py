"""Offline interaction check for the production Voice webview.

Use python -B ide/tests/check_voice_realtime.py with local Node and Playwright.
A mock host records button names. No microphone, key, socket or speech helper.
"""
import subprocess
from playwright.sync_api import sync_playwright, expect
from check_chat import MEDIA, THEME

PROOF = MEDIA.parents[2] / '.build/ide/voice-realtime'
ORIGIN = 'https://voice.invalid/'


def exercise(page):
    template = subprocess.run(
        ['node', '-e', """process.stdout.write(require('./voice-view')('local',"'self'",name=>'/'+name))"""],
        cwd=MEDIA.parent, capture_output=True, check=True, encoding='utf8',
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)).stdout
    errors, blocked = [], []

    def route(request):
        url = request.request.url
        if url == ORIGIN:
            return request.fulfill(body=template, content_type='text/html; charset=utf-8')
        for name in ['voice.js', 'voice.css', 'workbench.css']:
            if url == ORIGIN + name:
                css = name.endswith('.css')
                content = (MEDIA / name).read_text(encoding='utf8')
                if name == 'workbench.css':
                    content += THEME
                return request.fulfill(body=content, content_type='text/css' if css else 'text/javascript')
        blocked.append('unexpected request')
        request.abort()

    page.set_default_timeout(2500)
    page.route('**/*', route)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script("""window.sent = [];
        window.acquireVsCodeApi=()=>({postMessage:message=>sent.push(message)});
    """)
    page.goto(ORIGIN)
    field = page.locator('.editor textarea')
    get = lambda name: page.locator('#' + name)
    count = lambda: page.evaluate('sent.length')
    last = lambda: page.evaluate('sent.at(-1)')
    local = 'Keep this local transcript.'
    base = dict(stage='idle', paidAllowed=True, destination='conversation', project='Demo',input='Studio headset',
                detail='Microphone off',history=1,hasAudio=True,canReadAlerts=True)
    remote = dict(stage='ready', turns=0, answer='', detail='Review before each turn.')

    def render(**values):
        page.evaluate("data=>window.dispatchEvent(new MessageEvent('message',{data}))", {**base, **values})

    def stage(name, **values):
        render(busy=name!='closed',realtime={**remote, 'stage':name, **values})

    def shot(name, width=350, theme='dark'):
        page.set_viewport_size(dict(width=width, height=800))
        page.emulate_media(color_scheme=theme, reduced_motion='reduce')
        assert page.evaluate('document.body.scrollWidth<=innerWidth')
        page.screenshot(path=PROOF / (name+'.png'), full_page=True)

    render(destination='review',value=local)
    expect(get('realtime')).to_be_hidden()
    expect(field).to_be_editable()
    render()
    shot('collapsed-dark',320)
    expect(get('live')).to_be_enabled()
    expect(get('rtConnect')).to_be_hidden()
    get('rtToggle').click()
    assert count()==1 and last()==dict(type='ready')
    assert page.locator('input, #realtime textarea').count()==0
    for term in ['gpt-realtime-2.1','OpenAI API','ChatGPT subscription','Exact cost unknown','180 seconds',
                 '3 turns','15 seconds','256 output tokens','Studio headset']:
        assert term in get('realtime').inner_text(),term
    render(paidAllowed=False)
    expect(get('rtConnect')).to_be_disabled()
    expect(get('rtDetail')).to_contain_text('Review Permissions')
    expect(get('live')).to_be_enabled()
    page.evaluate("window.dispatchEvent(new MessageEvent('message',{data:{type:'voicePolicy',paidAllowed:true}}))")
    expect(get('rtConnect')).to_be_enabled()
    assert count()==1
    render(hotkeys=True)
    expect(get('rtConnect')).to_be_disabled()
    expect(get('rtDetail')).to_contain_text('Ctrl + Win')
    render(busy=True)
    expect(get('rtConnect')).to_be_disabled()
    expect(get('rtDetail')).to_contain_text('Waiting')
    render()
    shot('review-light',760,'light')
    print('PASS optional paid disclosure, local transcript and hotkey exclusion')

    get('rtConnect').click()
    assert last()==dict(type='rtConnect')
    render(busy=True)
    expect(get('rtStage')).to_contain_text('Waiting for editor')
    stage('connecting')
    expect(get('rtDisconnect')).to_be_enabled()
    render(busy=True,realtime={**remote,'stage':'connecting'},value='Unrelated text',reset=True,focus=True)
    assert field.input_value()==local and field.is_disabled()
    assert page.evaluate("""Array.from(document.querySelectorAll('button,textarea,select'))
      .filter(b=>!b.disabled).map(b=>b.id).sort()""")==['rtDisconnect','stop']
    messages = count()
    page.keyboard.press('Space')
    page.keyboard.press('Control+Meta')
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    get('rtToggle').click()
    assert count()==messages and get('realtime').evaluate('e=>e.open')
    stage('closed',detail='Connection cancelled.')
    expect(field).to_be_editable()
    assert field.input_value()==local
    get('rtConnect').click()
    stage('ready')
    get('rtRecord').press('Enter')
    assert last()==dict(type='rtRecord')
    expect(get('rtRecord')).to_be_disabled()
    stage('ready',awaitingMic=True)
    expect(get('rtRecord')).to_be_disabled()
    stage('ready',detail='Microphone off. No new audio sent.')
    expect(get('rtRecord')).to_be_enabled()
    get('rtRecord').click()
    stage('recording',turns=1,detail='Streaming to OpenAI. Finish the turn to request text.')
    expect(get('rtStage')).to_contain_text('Streaming live')
    expect(get('rtFinish')).to_be_enabled()
    expect(get('destination')).to_be_disabled()
    expect(get('live')).to_be_disabled()
    shot('recording-dark',320)
    stage('recording',turns=1,capped=True,detail='Finish the turn to request text.')
    expect(get('rtStage')).to_contain_text('limit')
    expect(page.locator('.status')).to_contain_text('Microphone off')
    get('rtFinish').click()
    assert last()==dict(type='rtFinish')
    stage('recording',turns=1,capped=True,detail='Finishing audio input…')
    expect(get('rtFinish')).to_be_disabled()
    stage('waiting',turns=1)
    expect(get('rtRecord')).to_be_hidden()
    expect(get('rtDisconnect')).to_be_enabled()
    print('PASS controls lock, gesture suppression, approval cancel, live indicator and capped manual finish')

    answer = '<img src="remote"> text-only reply.'
    stage('replying',turns=1,answer=answer)
    page.evaluate("""()=>{
        const node=document.querySelector('#rtAnswer').firstChild;
        const start=node.data.indexOf('text');
        getSelection().setBaseAndExtent(node,start+4,node,start);
    }""")
    stage('replying',turns=1,answer=answer+' More.')
    assert page.evaluate('getSelection().toString()')=='text'
    assert not get('rtAnswer').locator('img').count()
    stage('ready',turns=3,answer=answer,detail='Text reply received.')
    expect(get('rtRecord')).to_be_hidden()
    expect(get('rtStage')).to_contain_text('limit')
    shot('turn-limit-light',360,'light')
    page.keyboard.press('Escape')
    assert last()==dict(type='rtDisconnect')
    stage('closed',turns=3,answer=answer,detail='Disconnected.')
    assert field.input_value()==local and get('rtAnswer').text_content()==answer
    expect(get('destination')).to_be_enabled()
    expect(get('live')).to_be_enabled()
    expect(get('rtConnect')).to_be_enabled()
    for button in ['stop','rtDisconnect']:
        get('rtConnect').click()
        stage('connecting')
        get(button).click()
        assert last()==dict(type='rtDisconnect')
        stage('closed',detail='Disconnected.')
    render(destination='draft')
    expect(get('realtime')).to_be_hidden()
    assert get('rtAnswer').text_content()=='' and field.input_value()==local
    assert page.evaluate('sent')==[dict(type=kind) for kind in [
        'ready','rtConnect','rtConnect','rtRecord','rtRecord','rtFinish','rtDisconnect',
        'rtConnect','rtDisconnect','rtConnect','rtDisconnect']]
    assert not errors and not blocked,(errors,blocked)
    print('PASS isolated text answer, turn limit, Escape, Stop and Disconnect, transcript retained',PROOF)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions are required')
    PROOF.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(headless=True,args=['--disable-background-networking'])
        try:
            exercise(browser.new_page(viewport=dict(width=800,height=900),offline=True))
        finally:
            browser.close()
