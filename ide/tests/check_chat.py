"""Headless checks on Agent assets with synthetic stream data and a stub clipboard.

Run python ide/tests/check_chat.py with the local Playwright Chromium shell.
The host suite separately checks the VSCodium webview and model route.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
MEDIA = ROOT / 'ide' / 'extension' / 'media'
PROOF = ROOT / '.build' / 'ide' / 'chat'
THEME = """
:root{
  --vscode-font-family:Arial;
  --vscode-editor-font-family:Consolas;
  --vscode-editor-background:light-dark(#fff,#1e1e1e);
  --vscode-editor-foreground:light-dark(#242424,#d4d4d4);
  --vscode-foreground:var(--vscode-editor-foreground);
  --vscode-descriptionForeground:light-dark(#555,#b7b7b7);
  --vscode-panel-border:light-dark(#d4d4d4,#474747);
  --vscode-sideBar-background:light-dark(#f3f3f3,#252526);
  --vscode-textCodeBlock-background:light-dark(#f6f6f6,#151515);
  --vscode-textLink-foreground:light-dark(#006ab1,#75beff);
  --vscode-editorWarning-foreground:light-dark(#805600,#cca700);
  --vscode-focusBorder:light-dark(#006ab1,#75beff);
  --vscode-input-background:var(--vscode-sideBar-background);
  --vscode-input-foreground:var(--vscode-editor-foreground);
  --vscode-button-background:light-dark(#006ab1,#0078d4);
  --vscode-button-foreground:#fff;
}
"""


def exercise(page):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', lambda route: route.abort())
    page.set_default_timeout(3500)
    page.set_content('<body data-view="chat"><main id="app"></main></body>')
    page.add_style_tag(content=THEME)
    for filename in ['workbench.css', 'workspace.css']:
        page.add_style_tag(path=MEDIA / filename)
    page.evaluate("""()=>{
        window.copies=[];window.actions=[];
        window.acquireVsCodeApi=()=>({postMessage:data=>actions.push(data)});
        const fake=Object.freeze({async writeText(value){
            if(window.blockCopy)throw new Error("synthetic denial");
            copies.push(value);
        }});
        Object.defineProperty(navigator,"clipboard",{value:fake});
        if(navigator.clipboard!==fake)throw new Error("Mock clipboard missing");
    }""")
    page.add_script_tag(path=MEDIA / 'chat.js')
    raw = '<img src=x onerror=alert(1)>'
    code = 'const text = "' + raw + '";\r\n'
    run = dict(id='r', model='Local · Demo', prompt='Prompt only\n~~~\nprivate\n~~~', state='running',
               events=['Read a file'], answer='Here is the check.\n```js\r\n'+code)
    data = dict(workspace='UCLI', projectId='one', draft='', messages=[], status='Saved locally',
                attempts=[run], model=dict(label='Local · Demo', detail='Local request', busy=True))
    send = lambda value: page.evaluate("data=>window.dispatchEvent(new MessageEvent('message',{data}))", value)
    refresh = lambda: send(dict(type='state', state=data))
    refresh()
    assert page.locator('.reply-meta button').first.inner_text() == 'Review'
    assert page.locator('.answer code').text_content() == code
    assert page.locator('.answer img, .model-request button').count() == 0
    assert 'Incomplete block' in page.locator('.language').last.inner_text()
    page.evaluate('document.querySelector(".answer button").click()')
    assert page.evaluate('copies') == []
    page.get_by_role('button', name='Copy code').click()
    assert page.evaluate('copies') == [code]
    page.get_by_role('button', name='Copy answer').press('Enter')
    assert page.evaluate('copies') == [code, run['answer']]
    page.evaluate('window.blockCopy=true')
    page.get_by_role('button', name='Copy code').click()
    assert 'Copy unavailable' in page.locator('.answer .copy-result').inner_text()
    assert page.evaluate('copies.length') == 2
    assert page.evaluate('actions.map(a=>a.type)') == ['ready']
    print('PASS trusted code and answer snapshots, denied and untrusted copies, inert HTML')

    page.locator('.model-request summary').click()
    page.locator('.reply-activity summary').click()
    page.evaluate("""()=>{
        const code=document.querySelector('.answer code').firstChild;
        window.originalCode=code;
        getSelection().setBaseAndExtent(code,10,code,6);
    }""")
    run['answer'] += 'const id = 1;\n``'
    run['events'].append('Checked workspace')
    refresh()
    run['answer'] += '`\nThe check is ready.'
    refresh()
    assert page.evaluate('getSelection().toString()') == 'text'
    assert page.evaluate('getSelection().anchorNode===originalCode && getSelection().anchorOffset===10')
    assert page.locator('details[open]').count() == 2
    assert page.locator('.reply-activity li').count() == 2
    page.evaluate('getSelection().removeAllRanges()')
    page.locator('.answer button').focus()
    run['answer'] += ' Append.'
    refresh()
    assert page.evaluate('document.activeElement===document.querySelector(".answer button")')
    assert 'Incomplete block' not in page.locator('.language').last.inner_text()
    print('PASS retained backward selection, details and focus through closing fence')
    page.locator('.model-request summary').click()
    page.locator('.reply-activity summary').click()
    prompt = page.locator('#prompt')
    prompt.fill('unsaved local draft')
    prompt.evaluate('e=>e.setSelectionRange(3,9)')
    run['answer'] += '\n' + 'Long message\n'*110
    refresh()
    assert prompt.input_value() == 'unsaved local draft'
    assert page.evaluate('thread.scrollHeight-thread.clientHeight-thread.scrollTop<=2')
    page.evaluate('thread.scrollTop-=55')
    top = page.evaluate('thread.scrollTop')
    send(dict(type='draftResult', revision=1, saved=False))
    run['answer'] += 'continued\n'*15
    refresh()
    assert page.locator('#status').inner_text() == 'Draft not saved'
    assert page.evaluate('thread.scrollTop') == top
    assert prompt.input_value() == 'unsaved local draft'
    assert prompt.evaluate('e=>[e===document.activeElement,e.selectionStart,e.selectionEnd]') == [True,3,9]
    prompt.fill('next draft')
    send(dict(type='draftResult', revision=2, saved=True))
    refresh()
    assert prompt.input_value() == 'next draft'
    data['draft'] = 'next draft'
    run.update(state='unknown', note='Stopped listening. Server cancellation is unconfirmed.')
    data['model'].update(busy=False, enabled=True)
    refresh()
    assert 'Partial reply.' in page.locator('.reply-status.issue').inner_text()
    assert 'unconfirmed' in page.locator('.reply-status.issue').inner_text()
    assert page.locator('.state').inner_text().lower() == 'unknown'
    assert prompt.input_value() == 'next draft'
    print('PASS follow at bottom, scroll back by 55 px, failed draft save, caret and partial warning')
    run['answer'] = 'Here is the check.\n```js\r\n'+code+'const id = 1;\n```\nInspect the variable first.'
    data['draft'] = ''
    run['id'] = 'next'
    refresh()
    assert page.locator('.reply-activity summary').inner_text().startswith('Activity (2)')
    assert not page.locator('details[open]').count()
    for theme, width in [('dark',850),('light',320)]:
        page.emulate_media(color_scheme=theme,reduced_motion='reduce')
        page.set_viewport_size(dict(width=width,height=900))
        page.evaluate('thread.scrollTop=0')
        assert page.evaluate('thread.scrollWidth<=thread.clientWidth && document.body.scrollWidth<=innerWidth')
        page.screenshot(path=PROOF / f'{theme}.png')
    # The host drops the oldest attempts from its window while appending new ones.
    older = dict(run, id='old', answer='Earlier reply\n'*8)
    run.update(answer='Line from retained reply\n'*75, state='finished', note='')
    data.update(attempts=[older, run])
    refresh()
    page.evaluate('''()=>{
        window.anchor=document.querySelector('.model-reply:last-child .answer .paragraph');
        thread.scrollTop+=anchor.getBoundingClientRect().top-thread.getBoundingClientRect().top+30;
    }''')
    before = page.evaluate('anchor.getBoundingClientRect().top')
    data.update(attempts=[run, dict(run, id='empty', state='accepted', answer='', events=[])])
    refresh()
    assert page.evaluate('anchor.isConnected')
    assert abs(before-page.evaluate('anchor.getBoundingClientRect().top')) < 1
    latest = page.locator('.model-reply').last
    assert latest.locator('.copy-control').is_hidden()
    assert latest.locator('.reply-activity').is_hidden()
    assert 'Waiting' in latest.locator('.reply-status').inner_text()
    print('PASS reading position after attempt rollover and empty reply controls')
    data.update(projectId='two', draft='other project', attempts=[])
    refresh()
    assert page.locator('.model-reply').count() == 0 and prompt.input_value() == 'other project'
    assert not errors, errors
    print('PASS light/narrow and dark layouts, project reset', PROOF)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions are required')
    PROOF.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True,args=['--disable-background-networking'])
        try:
            exercise(browser.new_page(viewport=dict(width=900,height=900),offline=True))
        finally:
            browser.close()
