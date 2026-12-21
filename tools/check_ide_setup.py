"""Run from a Windows checkout with Playwright Chromium. Uses a stub clipboard, no account access."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import re
from contextlib import redirect_stdout
from io import StringIO
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os
import sys

import ide_setup as setup


def test_launcher():
    # Never invoke a provider. Even a regression in the confirmation step
    # must only reach a fake subprocess, with disposable profile paths.
    with TemporaryDirectory() as tmp, redirect_stdout(StringIO()), \
            patch.dict(os.environ, {'USERPROFILE':tmp, 'APPDATA':tmp, 'OPENAI_API_KEY':'not-a-key',
                                    'ANTHROPIC_API_KEY':'not-a-key'}), \
            patch.object(setup, 'powershell') as verify, patch.object(setup.subprocess, 'run') as run:
        run.return_value.returncode = 0
        paths = set()
        for slot in setup.PROFILES:
            codex = slot.startswith('codex')
            name = 'codex.exe' if codex else 'claude.exe'
            exe = Path(tmp) / ('npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/test/bin'
                               if codex else '.local/bin') / name
            exe.parent.mkdir(parents=True, exist_ok=True)
            exe.touch()
            folder = setup.profile(slot)
            assert folder not in paths
            paths.add(folder)
            with patch.object(sys.stdin, 'isatty', return_value=True):
                with patch('builtins.input', return_value=''):
                    setup.login(slot)
                assert not folder.exists()
                run.assert_not_called()
                with patch('builtins.input', return_value='YES'):
                    setup.login(slot)
                run.assert_called_once()
                cmd = run.call_args.args[0]
                opts = run.call_args.kwargs
                assert cmd == [exe.resolve(), *(['login'] if codex else ['auth','login','--claudeai'])]
                assert opts['cwd'] == folder and not opts['shell']
                assert opts['env']['CODEX_HOME' if codex else 'CLAUDE_CONFIG_DIR'] == str(folder)
                assert not {'OPENAI_API_KEY','ANTHROPIC_API_KEY'}.intersection(opts['env'])
                run.reset_mock()
        verify.side_effect = ValueError('unverified')
        with patch.object(sys.stdin, 'isatty', return_value=True), patch('builtins.input', return_value='YES'):
            try:
                setup.login('codex-a')
            except ValueError as exc:
                assert str(exc) == 'unverified'
            else:
                raise AssertionError('Unverified app was accepted')
        run.assert_not_called()
    print('PASS simulated confirmation, cancellation, profile isolation, key exclusion and signature failure')


test_launcher()
root=Path(__file__).resolve().parents[1]
out=root/'.build/ide/setup-proof'
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    b=p.chromium.launch()
    page=b.new_page(viewport=dict(width=1240,height=1000))
    errors=[]
    page.on('pageerror', lambda ex: errors.append(str(ex)))
    page.on('request',lambda req: errors.append('unexpected request') if not req.url.startswith('file:') else None)
    page.add_init_script("""Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{if(window.deny)throw Error();window.last=text;}}});""")
    page.goto((root/'docs/ide-remaining.html').as_uri())
    assert not errors,errors
    assert page.locator('#heading').inner_text()=='Codex with ChatGPT'
    for mode,width in [('light',1240),('dark',390),('light',320)]:
        page.emulate_media(color_scheme=mode)
        page.set_viewport_size(dict(width=width,height=970))
        page.screenshot(path=str(out/f'{mode}{width}.png'),full_page=True)
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.locator('#preview').click()
    shortcut=Path(page.locator('#previewLaunch code').text_content())
    assert shortcut.name=='00 UCLI Preview.lnk'
    page.locator('#previewLaunch button').click()
    assert page.evaluate('window.last').endswith('00 UCLI Preview.lnk"')
    page.locator('#closePreview').click()
    page.locator('#launch button').first.click()
    assert page.evaluate('window.last').endswith('01 Codex.lnk"')
    page.evaluate('window.deny=true')
    page.locator('#launch button').first.click()
    assert page.locator('#launch details').first.evaluate('e=>e.open')
    page.locator('#ready').click()
    page.reload()
    assert '1 of 11' in page.inner_text('#progress')
    page.locator('#ready').click()
    assert '0 of 11' in page.inner_text('#progress')
    page.locator('#later').click()
    page.locator('#next').click()
    page.locator('#ready').click()
    page.locator('#share').click()
    assert 'Claude Code' in page.input_value('#summary') and 'Later — Codex' in page.input_value('#summary')
    page.locator('#copy').click()
    assert page.evaluate('window.last')==page.input_value('#summary')
    page.keyboard.press('Escape')
    assert not page.locator('#handoff').is_visible()
    page.locator('#roadTab').click()
    ranks=re.findall(r'^- \[ \] \*\*(\d+) · (.+?)\*\*',(root/'docs/ide-roadmap.md').read_text(encoding='utf8'),re.M)
    assert len(ranks)==27
    assert [r[0] for r in ranks]==page.locator('#items .code').all_text_contents()
    assert [r[1].rstrip('.') for r in ranks]==page.locator('#items strong').all_text_contents()
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.fill('#query','no match example')
    assert 'No matches' in page.inner_text('#count')
    page.locator('#clear').click()
    page.select_option('#filters','phone')
    assert page.locator('#items .task:visible').count()==3
    page.locator('#items .task:visible button').first.click()
    assert 'Android' in page.inner_text('#heading')
    page.locator('#roadTab').click()
    assert page.locator('#items .task:visible').count()==3
    page.emulate_media(media='print')
    assert page.locator('#items .task:visible').count()==27
    page.pdf(path=str(out/'checklist.pdf'),format='A4',margin={'top':'14mm','bottom':'14mm','left':'14mm','right':'14mm'})
    page.emulate_media(media='screen',color_scheme='dark')
    page.locator('#clear').click()
    page.set_viewport_size(dict(width=1024,height=800))
    page.screenshot(path=str(out/'roadmap.png'))
    for i in range(27):
        row=page.locator('#items .task').nth(i)
        n=row.locator('button').count()
        assert n>0
        for j in range(n):
            name=row.locator('button').nth(j).inner_text().split(' · ')[0].split(' →')[0]
            row.locator('button').nth(j).click()
            assert page.inner_text('#heading')==name
            page.locator('#roadTab').click()
    page.locator('#setupTab').click()
    for i in range(11):
        page.locator('#list button').nth(i).click()
        assert page.locator('#steps li').count()==3
        for href in page.locator('#links a').evaluate_all('a=>a.map(e=>e.getAttribute("href"))'):
            if not href.startswith(('https://','ms-settings:')):assert (root/'docs'/href).exists(),href
        for name in page.locator('#launch code').all_text_contents():
            assert Path(name).is_relative_to(root/'.build'),name
        page.set_viewport_size(dict(width=320,height=840))
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),i
        page.set_viewport_size(dict(width=1024,height=800))
    page.add_init_script('Object.defineProperty(window,"localStorage",{get(){ throw Error(); }});')
    page.reload()
    assert 'unavailable' in page.inner_text('#save')
    page.locator('#ready').click()
    assert '1 of 11' in page.inner_text('#progress')
    assert not errors,errors
    print('PASS 27 ranks, 11 areas, paths, navigation, reload, undo, offline, clipboard stub, storage failure and print')
    b.close()
