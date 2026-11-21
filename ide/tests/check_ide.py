"""Drive the real VSCodium extension on a private Windows desktop and disposable project."""
import ctypes
from ctypes import wintypes
import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import time
import traceback
import urllib.request
import uuid

from playwright.sync_api import sync_playwright
from cdp_view import find_view
from windows_process import DesktopProcess

ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / '.build/ide'
STAMP = datetime.datetime.now().strftime('%Y%m%dT%H%M%S')
PROOF = BUILD / f'qa-{STAMP}'
PROOF.mkdir(parents=True)
PROJECT = PROOF / 'project'
PROJECT.mkdir()
(PROJECT/'sample.py').write_text('def greeting():\n    return "before"\n')
PROFILE = PROOF / 'profile'
(PROFILE/'User').mkdir(parents=True)
(PROFILE/'User/settings.json').write_text(json.dumps({
    'workbench.startupEditor':'none', 'update.mode':'none', 'telemetry.telemetryLevel':'off',
    'workbench.colorTheme':'Default Dark Modern', 'ucli.openChatOnStartup':False,
    'editor.minimap.enabled':False, 'window.restoreWindows':'none',
    'workbench.secondarySideBar.defaultVisibility':'hidden',
    'extensions.autoUpdate':False, 'git.openRepositoryInParentFolders':'never'
}))
EXTENSIONS=PROOF/'extensions'
shutil.copytree(BUILD/'extensions/blueraddish.ucli-ide-0.1.0',EXTENSIONS/'blueraddish.ucli-ide-0.1.0')
DRIVER=EXTENSIONS/'blueraddish.ucli-ide-qa-0.0.1'
DRIVER.mkdir()
(DRIVER/'package.json').write_text(json.dumps({'name':'ucli-ide-qa','publisher':'blueraddish','version':'0.0.1',
    'engines':{'vscode':'^1.100.0'},'main':'./driver.js','activationEvents':['onStartupFinished'],
    'extensionDependencies':['blueraddish.ucli-ide']}))
shutil.copyfile(ROOT/'ide/extension/tests/host.js',DRIVER/'host.js')
(DRIVER/'driver.js').write_text("""const vscode=require('vscode'),fs=require('node:fs'),path=require('node:path');
exports.activate=()=>{setTimeout(async()=>{try{await require('./host').run();
fs.writeFileSync(path.join(process.env.UCLI_IDE_QA_DIR,process.env.UCLI_IDE_QA_RESTORE?'driver-restore.json':'driver.json'),JSON.stringify({passed:true}));
}catch(error){fs.writeFileSync(path.join(process.env.UCLI_IDE_QA_DIR,'driver-failure.txt'),String(error.stack||error));}
await vscode.commands.executeCommand('workbench.action.quit');},50);};
""")
checks=[]
process=None
desktop=None
browser=None
port=None
user32=ctypes.WinDLL('user32',use_last_error=True)
user32.CreateDesktopW.argtypes=[wintypes.LPCWSTR,wintypes.LPCWSTR,ctypes.c_void_p,wintypes.DWORD,wintypes.DWORD,ctypes.c_void_p]
user32.CreateDesktopW.restype=wintypes.HANDLE
user32.CloseDesktop.argtypes=[wintypes.HANDLE]
desktop_callback=ctypes.WINFUNCTYPE(wintypes.BOOL,wintypes.HWND,wintypes.LPARAM)
user32.EnumDesktopWindows.argtypes=[wintypes.HANDLE,desktop_callback,wintypes.LPARAM]
user32.EnumDesktopWindows.restype=wintypes.BOOL
user32.GetUserObjectInformationW.argtypes=[wintypes.HANDLE,ctypes.c_int,ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(wintypes.DWORD)]
user32.GetForegroundWindow.restype=wintypes.HWND
original_foreground=user32.GetForegroundWindow()
original_clipboard=user32.GetClipboardSequenceNumber()
qa_windows=set()
foreground_stayed_external=True
source_paths=[p for p in (ROOT/'ide').rglob('*') if p.is_file() and '__pycache__' not in p.parts]
source_paths += [ROOT/'tools/ide.py',ROOT/'docs/ide-roadmap.md']
source_hashes={str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in source_paths}
for source in (ROOT/'ide/extension').rglob('*'):
    if source.is_file() and 'tests' not in source.relative_to(ROOT/'ide/extension').parts:
        built=BUILD/'extensions/blueraddish.ucli-ide-0.1.0'/source.relative_to(ROOT/'ide/extension')
        assert source.read_bytes()==built.read_bytes(),f'Rebuild the changed extension before QA: {source}'


def capture_windows():
    if not desktop:
        return
    callback=desktop_callback(lambda hwnd,unused: (qa_windows.add(hwnd) or True))
    ctypes.set_last_error(0)
    enumerated=user32.EnumDesktopWindows(desktop,callback,0)
    error=ctypes.get_last_error()
    name=ctypes.create_unicode_buffer(256)
    needed=wintypes.DWORD()
    user32.GetUserObjectInformationW(desktop,2,name,ctypes.sizeof(name),ctypes.byref(needed))
    (PROOF/'desktop.json').write_text(json.dumps({'desktop':name.value,'enumerated':bool(enumerated),'error':error,'window_count':len(qa_windows)}))


def check(condition,label):
    global foreground_stayed_external
    capture_windows()
    foreground_stayed_external &= user32.GetForegroundWindow() not in qa_windows
    if not condition:
        raise AssertionError(label)
    checks.append(label)
    print(f'PASS: {label}',flush=True)


def wait_json(file,timeout=60):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        if process is not None and process.poll() is not None and not file.exists():
            raise RuntimeError(f'Editor exited {process.returncode} before {file.name}; inspect editor.log')
        try:
            return json.loads(file.read_text())
        except (OSError,ValueError):
            time.sleep(.1)
    raise TimeoutError(str(file))


def action(command,**params):
    identity=uuid.uuid4().hex
    temporary=PROOF/'control-next.json'
    temporary.write_text(json.dumps({'id':identity,'command':command,**params}))
    temporary.replace(PROOF/'control.json')
    end=time.monotonic()+20
    while time.monotonic()<end:
        try:
            result=json.loads((PROOF/'control-result.json').read_text())
            if result['id']==identity:
                if not result['ok']:
                    raise RuntimeError(result.get('error'))
                return result.get('snapshot')
        except (OSError,ValueError):
            pass
        time.sleep(.1)
    raise TimeoutError(command)


def start_editor(restore=False):
    global process,desktop
    name='UCLI-QA-'+uuid.uuid4().hex
    desktop=user32.CreateDesktopW(name,None,None,0,0x10000000,None)
    if not desktop:
        raise ctypes.WinError(ctypes.get_last_error())
    with socket.socket() as reservation:
        reservation.bind(('127.0.0.1',0))
        port=reservation.getsockname()[1]
    environment=os.environ.copy()
    environment['UCLI_IDE_QA_DIR']=str(PROOF)
    environment.pop('UCLI_IDE_OPEN_ROADMAP',None)
    if restore:
        environment['UCLI_IDE_QA_RESTORE']='1'
    command=[str(BUILD/'vscodium/VSCodium.exe'), '--user-data-dir',str(PROFILE),
             '--extensions-dir',str(EXTENSIONS), '--new-window','--skip-welcome','--skip-release-notes',
             '--disable-workspace-trust','--disable-gpu',
             '--remote-debugging-address=127.0.0.1',f'--remote-debugging-port={port}',str(PROJECT)]
    log=(PROOF/('editor-restore.log' if restore else 'editor.log')).open('w',encoding='utf8')
    process=DesktopProcess(command,name,ROOT,environment,log)
    return port


def stop_editor():
    global process,desktop,browser
    if browser:
        try:
            browser.new_browser_cdp_session().send('Browser.close')
        except Exception:
            pass
        browser=None
    if process:
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
            process.wait(timeout=10)
        process.close()
        process=None
    if desktop:
        user32.CloseDesktop(desktop)
        desktop=None


def find_frame(kind='chat'):
    page=browser.contexts[0].pages[0]
    return page,find_view(port,kind)


def main():
    global browser,port
    print(f'IDE evidence: {PROOF}',flush=True)
    port=start_editor()
    ready=wait_json(PROOF/'ready.json')
    checks.extend(ready['checks'])
    print('Native editor and extension host are ready.',flush=True)
    with sync_playwright() as playwright:
        browser=playwright.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
        (PROOF/'targets.json').write_text(json.dumps(json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list')),indent=2))
        (PROOF/'contexts.json').write_text(json.dumps([{'pages':[{'url':p.url,'frames':[f.url for f in p.frames]} for p in c.pages]} for c in browser.contexts],indent=2))
        page,frame=find_frame()
        frame.locator('#prompt').wait_for()
        check(frame.get_by_role('heading',name='What are we building?').count()==1,'Chat workspace is rendered in the real editor')
        check('No model connected' in frame.locator('body').inner_text(),'No model connection is invented')
        frame.locator('#prompt').press('Enter')
        check(len(action('state')['messages'])==0,'Empty Enter does not save or start work')
        prompt='Review this code:\n```python\ndef greeting():\n    return "hello"\n```\n<img src=x onerror="window.injected=true">'
        frame.locator('#prompt').fill(prompt)
        frame.get_by_role('button',name='Save prompt',exact=True).dblclick()
        frame.locator('.message').wait_for()
        snapshot=action('state')
        check(len(snapshot['messages'])==1 and snapshot['messages'][0]['text']==prompt,'One exact prompt is persisted through the real Save button')
        conversation=snapshot['conversation']['id']
        check(frame.locator('.message img').count()==0 and frame.evaluate('window.injected') is None,'Prompt text cannot create executable UI')
        frame.locator('#prompt').fill('Follow-up draft')
        frame.locator('#prompt').press('Shift+Enter')
        check('\n' in frame.locator('#prompt').input_value(),'Shift+Enter inserts a newline without saving')
        action('reopen')
        page,frame=find_frame()
        frame.locator('#prompt').wait_for()
        check(frame.locator('#prompt').input_value()=='Follow-up draft\n','Unsent draft survives closing and reopening chat')
        frame.get_by_role('button',name='New chat',exact=True).click()
        end=time.monotonic()+5
        while action('state')['conversation'] is not None and time.monotonic()<end:
            time.sleep(.1)
        frame.locator('#prompt').fill('A separate new draft')
        action('load',conversation=conversation)
        page,frame=find_frame()
        check(frame.locator('#prompt').input_value()=='Follow-up draft\n','Conversation switching preserves the original unsent draft')
        action('sourceContext')
        page,frame=find_frame()
        check('File: sample.py' in frame.locator('#prompt').input_value(),'Selected source can be attached while chat has focus')
        check(len(action('state')['messages'])==1,'Attaching source never submits or saves a prompt')
        frame.locator('#prompt').fill('Second saved prompt')
        frame.get_by_role('button',name='Save prompt',exact=True).click()
        end=time.monotonic()+5
        while len(action('state')['messages'])!=2 and time.monotonic()<end:
            time.sleep(.1)
        frame.get_by_role('button',name='New chat',exact=True).click()
        time.sleep(.2)
        check(frame.locator('#prompt').input_value()=='A separate new draft','Saving in another conversation preserves the separate new draft')
        action('load',conversation=conversation)
        page,frame=find_frame()
        frame.locator('#prompt').fill('Unsent follow-up survives restart')
        action('state')
        page.screenshot(path=str(PROOF/'dark.png'))
        action('theme',theme='Default Light Modern')
        time.sleep(.8)
        page.screenshot(path=str(PROOF/'light.png'))
        colors=frame.locator('body').evaluate('(e)=>({fg:getComputedStyle(e).color,bg:getComputedStyle(e).backgroundColor})')
        check(colors['fg']!=colors['bg'],'Light theme pairs distinct actual foreground and background')
        page.set_viewport_size({'width':950,'height':850})
        page.emulate_media(reduced_motion='reduce')
        time.sleep(.3)
        check(frame.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),'Narrow split view has no horizontal overflow')
        page.screenshot(path=str(PROOF/'narrow.png'))
        page.set_viewport_size({'width':1500,'height':1000})
        action('theme',theme='Default Dark Modern')
        action('shell')
        frame.get_by_role('button',name='Agent work',exact=True).click()
        page,inspect=find_frame('inspector')
        inspect.get_by_role('heading',name='Agent work',exact=True).wait_for()
        check('QA project shell' in inspect.locator('body').inner_text(),'Agent inspector reports an actual project terminal')
        check('Terminal open' in inspect.locator('body').inner_text(),'Inspector reports terminal state without claiming task completion')
        page.screenshot(path=str(PROOF/'agent-work.png'))
        action('closeShell')
        inspect.get_by_role('button',name='Terminal closed',exact=True).wait_for()
        check(inspect.get_by_role('button',name='Terminal closed',exact=True).is_disabled(),'Closed terminal cannot be reopened through a stale session action')
        action('done')
        process.wait(timeout=30)
        check(process.returncode==0,'Native extension-host integration route passed')
        browser=None
    stop_editor()
    start_editor(restore=True)
    restored=wait_json(PROOF/'restore.json')
    checks.extend(restored['checks'])
    process.wait(timeout=30)
    check(process.returncode==0,'Fresh-process persistence route passed')
    stop_editor()
    check(bool(qa_windows) and foreground_stayed_external,'QA windows stayed off the foreground desktop')
    check(user32.GetClipboardSequenceNumber()==original_clipboard,'Checks preserved the clipboard sequence')


try:
    main()
except Exception:
    (PROOF/'failure.txt').write_text(traceback.format_exc())
    if browser:
        try:
            browser.contexts[0].pages[0].screenshot(path=str(PROOF/'failure.png'))
        except Exception:
            pass
    raise
finally:
    stop_editor()
    unchanged=all(hashlib.sha256((ROOT/p).read_bytes()).hexdigest()==digest for p,digest in source_hashes.items())
    (PROOF/'receipt.json').write_text(json.dumps({'checks':checks,'count':len(checks),
        'passed':not (PROOF/'failure.txt').exists() and unchanged,'source_unchanged':unchanged,
        'source_sha256':source_hashes,'foreground_window_changed':user32.GetForegroundWindow()!=original_foreground,
        'qa_window_count':len(qa_windows),'scope':'real Windows editor, disposable project, no provider inference'},indent=2)+'\n')
