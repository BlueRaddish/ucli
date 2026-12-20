"""Drive the real VSCodium extension on a private Windows desktop and disposable project."""
import ctypes
from ctypes import wintypes
import datetime
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import time
import threading
import traceback
import urllib.request
import uuid

from cdp_view import find_view,find_document,find_workbench,EditorCDP
from windows_process import DesktopProcess
from model_fixture import ModelFixture
from paired_audio import exercise_take

ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / '.build/ide'
STAMP = datetime.datetime.now().strftime('%Y%m%dT%H%M%S')
PROOF = BUILD / f'qa-{STAMP}'
PROOF.mkdir(parents=True)
PROJECT = PROOF / 'project'
PROJECT.mkdir()
OTHER=PROOF/'other'/'project'
OTHER.mkdir(parents=True)
WORKSPACE=PROOF/'pair.code-workspace'
WORKSPACE.write_text(json.dumps({'folders':[{'path':str(PROJECT)},{'path':str(OTHER)}]}))
def local_git(*args):
    subprocess.run(['git','-c','core.hooksPath=NUL','-c','commit.gpgSign=false','-c','user.name=UCLI QA','-c','user.email=qa@localhost',*args],cwd=OTHER,check=True,capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
local_git('init','-b','review')
local_git('config','--local','branch.review.github-pr-owner-number','sample#checkout#31')
(OTHER/'review.txt').write_text('Before')
local_git('add','review.txt')
local_git('commit','-m','QA baseline')
(OTHER/'review.txt').write_text('After')

(PROJECT/'sample.py').write_text('def greeting():\n    return "before"\n')
(PROJECT/'tasks').mkdir()
(PROJECT/'voice-target.txt').write_text('before target')
(PROJECT/'.ucli').mkdir()
(PROJECT/'.ucli'/'commands.json').write_text(json.dumps({'commands':[{'name':'Project test','cwd':'tasks','command':'echo unexpected > unwanted.txt','kind':'test'},
    {'name':'Approved proof','cwd':'tasks','command':'Add-Content approved.txt UCLI_APPROVED','kind':'build'}]}))
(PROJECT/'sessions').mkdir(exist_ok=True)
(PROJECT/'sessions'/'demo.md').write_text('# Session\nKeep the aqua branch for review.\nUnselected private detail.\n')
(PROJECT/'qa-history.jsonl').write_text('\n'.join(json.dumps(item) for item in [
    {'type':'session_meta','payload':{'id':'qa-session','cwd':str(PROJECT)}},
    {'type':'response_item','timestamp':'2026-10-03T09:10:00Z','payload':{'type':'message','role':'assistant',
        'content':[{'type':'output_text','text':'review the patch'},{'type':'tool','text':'tool-secret'}]}}]))
if os.environ.get('UCLI_CHECK_SPEECH')=='1':
    subprocess.run(['node',ROOT/'ide/tests/check_speech.js','--fixture'],cwd=ROOT,check=True,creationflags=subprocess.CREATE_NO_WINDOW)
    shutil.copyfile(BUILD/'generated-qa-speech.wav',PROOF/'qa.wav')
PROFILE = PROOF / 'profile'
(PROFILE/'User').mkdir(parents=True)
(PROFILE/'User/settings.json').write_text(json.dumps({
    'workbench.startupEditor':'none', 'window.dialogStyle':'custom', 'update.mode':'none', 'telemetry.telemetryLevel':'off',
    'workbench.colorTheme':'Default Dark Modern', 'ucli.openChatOnStartup':False,
    'ucli.openWorkspaceOnStartup':False,'terminal.integrated.defaultProfile.windows':'Command Prompt',
    'terminal.integrated.confirmOnKill':'never','terminal.integrated.enablePersistentSessions':False,
    'editor.minimap.enabled':False, 'window.restoreWindows':'none',
    'workbench.secondarySideBar.defaultVisibility':'hidden',
    'extensions.autoUpdate':False, 'git.openRepositoryInParentFolders':'never'
}))
EXTENSIONS=PROOF/'extensions'
EXTENSION_VERSION=json.loads((ROOT/'ide/extension/package.json').read_text())['version']
shutil.copytree(BUILD/'extension-build',EXTENSIONS/f'blueraddish.ucli-ide-{EXTENSION_VERSION}')
DRIVER=EXTENSIONS/'blueraddish.ucli-ide-qa-0.0.1'
DRIVER.mkdir()
(DRIVER/'package.json').write_text(json.dumps({'name':'ucli-ide-qa','publisher':'blueraddish','version':'0.0.1',
    'engines':{'vscode':'^1.100.0'},'main':'./driver.js','activationEvents':['onStartupFinished'],
    'extensionDependencies':['blueraddish.ucli-ide']}))
shutil.copyfile(ROOT/'ide/extension/tests/host.js',DRIVER/'host.js')
if os.environ.get('UCLI_CHECK_SSH')=='1':shutil.copyfile(ROOT/'ide/tests/ssh_editor.js',DRIVER/'ssh_editor.js')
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
        built=BUILD/'extension-build'/source.relative_to(ROOT/'ide/extension')
        assert source.read_bytes()==built.read_bytes(),f'Rebuild the changed extension before QA: {source}'

class PageHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/next'):
            page='<html><title>UCLI next page</title><body><h1>Next page reached</h1></body></html>'
        else:
            page='<html><title>UCLI browser proof</title><body><h1>UCLI web pane</h1><input id="browser-draft" aria-label="Browser draft"><a href="/next">Next page</a></body></html>'
        data=page.encode()
        self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def log_message(self,*args):pass

server=http.server.ThreadingHTTPServer(('127.0.0.1',0),PageHandler)
threading.Thread(target=server.serve_forever,daemon=True).start()
web_url=f'http://127.0.0.1:{server.server_port}/'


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
            return json.loads(file.read_text(encoding='utf-8'))
        except (OSError,ValueError):
            time.sleep(.1)
    raise TimeoutError(str(file))


def action(command,**params):
    identity=uuid.uuid4().hex
    temporary=PROOF/'control-next.json'
    temporary.write_text(json.dumps({'id':identity,'command':command,**params}))
    # Windows may briefly deny replacement while the other process reads.
    # Retry only the atomic rename of this same unpublished action ID.
    deadline=time.monotonic()+2
    while True:
        try:
            temporary.replace(PROOF/'control.json')
            break
        except PermissionError:
            if time.monotonic()>=deadline:raise
            time.sleep(.02)
    end=time.monotonic()+20
    while time.monotonic()<end:
        try:
            result=json.loads((PROOF/'control-result.json').read_text(encoding='utf-8'))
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
    environment['UCLI_IDE_QA_MODEL_PORT']=str(fixture.port)
    environment.pop('UCLI_IDE_OPEN_ROADMAP',None)
    if restore:
        environment['UCLI_IDE_QA_RESTORE']='1'
    command=[str(BUILD/'vscodium/VSCodium.exe'), '--user-data-dir',str(PROFILE),
             '--extensions-dir',str(EXTENSIONS), '--new-window','--skip-welcome','--skip-release-notes',
             '--disable-workspace-trust','--disable-gpu',
             '--remote-debugging-address=127.0.0.1',f'--remote-debugging-port={port}',str(WORKSPACE)]
    log=(PROOF/('editor-restore.log' if restore else 'editor.log')).open('w',encoding='utf8')
    process=DesktopProcess(command,name,ROOT,environment,log)
    return port


def stop_editor():
    global process,desktop,browser
    if browser:
        try:
            browser.close()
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
    page=browser.page
    return page,find_view(port,kind)


def wait_for_prompt(frame,expected):
    end=time.monotonic()+6
    while frame.locator('#prompt').input_value()!=expected and time.monotonic()<end:
        time.sleep(.05)
    return frame.locator('#prompt').input_value()==expected


timings={}
def elapsed(start):
    return round((time.monotonic()-start)*1000,1)

def main():
    global browser,port
    print(f'IDE evidence: {PROOF}',flush=True)
    launched=time.monotonic()
    port=start_editor()
    ready=wait_json(PROOF/'ready.json',timeout=120)
    timings['host_ready_ms']=elapsed(launched)
    checks.extend(ready['checks'])
    print('Native editor and extension host are ready.',flush=True)
    with EditorCDP(port) as connected:
        browser=connected
        (PROOF/'targets.json').write_text(json.dumps(json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list')),indent=2))
        (PROOF/'contexts.json').write_text(json.dumps({'url':browser.url,'transport':'Direct CDP; no auto-attach or paused future browser targets'},indent=2))
        page,frame=find_frame()
        frame.locator('#prompt').wait_for()
        frame.get_by_role('heading',name='What are we building?').wait_for()
        check(frame.get_by_role('heading',name='What are we building?').count()==1,'Chat workspace is rendered in the real editor')
        check('No model connected' in frame.locator('body').inner_text(),'No model connection is invented')
        frame.locator('#prompt').press('Enter')
        check(len(action('state')['messages'])==0,'Empty Enter does not save or start work')
        prompt='Review this code:\n```python\ndef greeting():\n    return "hello"\n```\n<img src=x onerror="window.injected=true">'
        timings['draft_ack_ms']=frame.evaluate('''new Promise((resolve,reject)=>{
          const input=document.querySelector('#prompt'),status=document.querySelector('#status');
          const begin=window.performance.now();
          const observer=new window.MutationObserver(()=>{
            if(status.textContent!=='Saved locally')return;
            observer.disconnect();window.clearTimeout(timer);resolve(Math.round((window.performance.now()-begin)*10)/10);
          });
          const timer=window.setTimeout(()=>{observer.disconnect();reject(new Error('Draft acknowledgement not received'));},8000);
          observer.observe(status,{childList:true,subtree:true,characterData:true});
          input.value="QA timing sample";
          input.dispatchEvent(new window.Event("input",{bubbles:true}));
        })''')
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
        end=time.monotonic()+5
        while frame.locator('#status').inner_text()!='Saved locally' and time.monotonic()<end:
            time.sleep(.05)
        check(frame.locator('#status').inner_text()=='Saved locally' and action('state')['draft']=='Follow-up draft\n','Latest draft revision is acknowledged before closing the tab')
        action('reopen')
        page,frame=find_frame()
        frame.locator('#prompt').wait_for()
        check(wait_for_prompt(frame,'Follow-up draft\n'),'Unsent draft survives closing and reopening chat')
        frame.get_by_role('button',name='New chat',exact=True).click()
        end=time.monotonic()+5
        while action('state')['conversation'] is not None and time.monotonic()<end:
            time.sleep(.1)
        frame.locator('#prompt').fill('A separate new draft')
        action('load',conversation=conversation)
        page,frame=find_frame()
        check(wait_for_prompt(frame,'Follow-up draft\n'),'Conversation switching preserves the original unsent draft')
        action('sourceContext')
        page,frame=find_frame()
        end=time.monotonic()+5
        while 'File: sample.py' not in frame.locator('#prompt').input_value() and time.monotonic()<end:
            time.sleep(.05)
        check('File: sample.py' in frame.locator('#prompt').input_value(),'Selected source can be attached while chat has focus')
        check(len(action('state')['messages'])==1,'Attaching source never submits or saves a prompt')
        frame.locator('#prompt').fill('Second saved prompt')
        frame.get_by_role('button',name='Save prompt',exact=True).click()
        end=time.monotonic()+5
        while len(action('state')['messages'])!=2 and time.monotonic()<end:
            time.sleep(.1)
        frame.get_by_role('button',name='New chat',exact=True).click()
        time.sleep(.2)
        check(wait_for_prompt(frame,'A separate new draft'),'Saving in another conversation preserves the separate new draft')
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
        action('workspace')
        page,hub=find_frame('workspace')
        hub.get_by_role('heading',name='Choose how to work',exact=True).wait_for()
        check(hub.get_by_role('button',name='Open CLI',exact=True).count()==1 and hub.get_by_role('button',name='Open agent',exact=True).count()==1 and hub.get_by_role('button',name='Open web',exact=True).count()==1,'Workspace exposes CLI, Agent and Web surfaces')
        action('maximize')
        page.screenshot(path=str(PROOF/'workspace-dark.png'))
        action('theme',theme='Default Light Modern')
        time.sleep(.3)
        page.screenshot(path=str(PROOF/'workspace-wide-light.png'))
        action('theme',theme='Default Dark Modern')
        action('maximize')
        hub.get_by_role('button',name='Open CLI',exact=True).click()
        pane_state=action('cliProof')
        check(pane_state['cliInEditor'],'CLI is a real terminal editor tab')
        check((PROJECT/'cli-proof.txt').read_text().strip()=='UCLI_CLI_PANE','CLI pane executed a real shell command in the project')
        action('workspace')
        page,hub=find_frame('workspace')
        hub.get_by_role('button',name='Open agent',exact=True).click()
        page,agent=find_frame()
        check(agent.locator('#prompt').input_value()=='Unsent follow-up survives restart','Agent pane keeps the selected conversation and draft')
        action('workspace')
        page,hub=find_frame('workspace')
        hub.locator('#web-address').fill('javascript:alert(1)')
        hub.get_by_role('button',name='Open web',exact=True).click()
        end=time.monotonic()+5
        while 'https://' not in hub.locator('#workspace-notice').inner_text() and time.monotonic()<end:time.sleep(.1)
        check('https://' in hub.locator('#workspace-notice').inner_text(),'Unsupported web schemes are refused before navigation')
        hub.locator('#web-address').fill(web_url)
        hub.locator('#web-address').press('Enter')
        time.sleep(.5)
        (PROOF/'browser-targets.json').write_text(json.dumps(json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list')),indent=2))
        page.screenshot(path=str(PROOF/'browser-open.png'),timeout=5000)
        web=find_document(port,web_url)
        web.get_by_role('heading',name='UCLI web pane',exact=True).wait_for()
        check(web.get_by_role('heading',name='UCLI web pane',exact=True).count()==1,'Native browser rendered a real loopback web page')
        web.locator('#browser-draft').fill('Browser input survives layout')
        action('workspace')
        page,hub=find_frame('workspace')
        hub.get_by_role('button',name='Open three-pane layout',exact=True).click()
        pane_state=action('layoutState')
        check(pane_state['threeGroups'] and pane_state['cliFirst'] and pane_state['agentMiddle'] and pane_state['browserLast'],'Three-pane layout places CLI, Agent and Web in separate editor groups')
        check(find_document(port,web_url).locator('#browser-draft').input_value()=='Browser input survives layout','Layout reuses the live browser and its page input')
        count,pid=pane_state['terminalCount'],pane_state['cliPID']
        pane_state=action('repeatLayout')
        check(pane_state['threeGroups'] and pane_state['cliFirst'] and pane_state['agentMiddle'] and pane_state['browserLast'],'Repeat layout preserves all three native group positions')
        check(pane_state['terminalCount']==count and pane_state['cliPID']==pid,'Repeating the layout preserves the existing CLI process')
        page.screenshot(path=str(PROOF/'three-panes.png'))
        action('saveWorkspace',url=web_url)
        native=find_workbench(port)
        def picker(title):
            end=time.monotonic()+6
            while time.monotonic()<end:
                if title in native.locator('.quick-input-widget').inner_text():
                    return native.locator('.quick-input-widget input')
                time.sleep(.1)
            raise RuntimeError('Expected native picker '+title+' found '+native.locator('.quick-input-widget').inner_text())
        layout_name=picker('Save Project Layout')
        native.call('Input.insertText',{'text':'Build and preview'})
        layout_name.press('Enter')
        action('checkWorkspace')
        check(find_document(port,web_url).locator('#browser-draft').input_value()=='Browser input survives layout','Saving and reopening a named layout reuses the shell and preserves real browser input')
        web=find_document(port,web_url)
        web.get_by_role('link',name='Next page',exact=True).click()
        next_page=find_document(port,web_url+'next');next_page.get_by_role('heading',name='Next page reached',exact=True).wait_for()
        check(next_page.get_by_role('heading',name='Next page reached',exact=True).count()==1,'Browser navigation follows a real page link')
        (PROOF/'browser-history-before.json').write_text(json.dumps(next_page.call('Page.getNavigationHistory',{}),indent=2))
        workbench=find_workbench(port)
        controls=workbench.evaluate('Array.from(document.querySelectorAll("[aria-label]" )).filter(e=>/Back/.test(e.getAttribute("aria-label"))).map(e=>({tag:e.tagName,label:e.getAttribute("aria-label"),cls:e.className,role:e.getAttribute("role"),parents:[e.parentElement?.className,e.parentElement?.parentElement?.className,e.parentElement?.parentElement?.parentElement?.className]}))')
        (PROOF/'back-controls.json').write_text(json.dumps(controls,indent=2))
        back=workbench.locator('.browser-navbar [aria-label^="Go Back"]')
        check(back.count()==1,'Browser exposes its native scoped Back control')
        (PROOF/'browser-active-state.json').write_text(json.dumps(action('layoutState'),indent=2))
        (PROOF/'browser-navbar.txt').write_text(workbench.locator('.browser-navbar').inner_text())
        deadline=time.monotonic()+5
        while back.evaluate('(e)=>e.classList.contains("disabled")') and time.monotonic()<deadline:time.sleep(.1)
        back.click()
        time.sleep(.3)
        (PROOF/'browser-history-after.json').write_text(json.dumps(next_page.call('Page.getNavigationHistory',{}),indent=2))
        previous=find_document(port,web_url);previous.get_by_role('heading',name='UCLI web pane',exact=True).wait_for()
        check(previous.get_by_role('heading',name='UCLI web pane',exact=True).count()==1,'Native browser Back returns to the prior page')
        action('closeLayoutPanes')
        action('recreateLayout',url=web_url)
        recreated=find_document(port,web_url);recreated.get_by_role('heading',name='UCLI web pane',exact=True).wait_for()
        pane_state=action('layoutState')
        check(pane_state['cliFirst'] and pane_state['agentMiddle'] and pane_state['browserLast'] and pane_state['cliPID']!=pid,'Layout recreates the closed CLI and browser in their intended groups')
        recovery=action('settledCLI')
        check(recovery['liveCount']==1 and recovery['unknownCount']==0 and recovery['tabs']==1,'Recovery leaves one live CLI process and one CLI editor tab')
        action('stopCLI')
        action('recreateLayout',url=web_url)
        pane_state=action('layoutState')
        check(pane_state['cliFirst'] and pane_state['cliPID']!=pid,'Layout creates a new CLI after the former shell actually exits')
        action('cliProof',recovery=True)
        check((PROJECT/'cli-recovery-proof.txt').read_text().strip()=='UCLI_CLI_PANE','Recreated CLI executes a fresh shell command')
        action('workspace')
        page,hub=find_frame('workspace')
        action('theme',theme='Default Light Modern')
        time.sleep(.4)
        page.screenshot(path=str(PROOF/'workspace-light.png'))
        page.set_viewport_size({'width':950,'height':850})
        page.emulate_media(reduced_motion='reduce')
        check(hub.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),'Workspace launcher fits a narrow editor group without overflow')
        page.screenshot(path=str(PROOF/'workspace-narrow.png'))
        page.set_viewport_size({'width':1600,'height':1020})
        action('theme',theme='Default Dark Modern')
        bridge=action('startBridge')
        def cli(*args,fail=False):
            result=subprocess.run(['node',bridge['cli'],'--session',bridge['descriptor'],*args],capture_output=True,text=True,timeout=15,creationflags=subprocess.CREATE_NO_WINDOW)
            if fail:
                assert result.returncode!=0 and result.stderr, (args,result.stdout)
                return
            assert result.returncode==0,(args,result.stderr)
            return json.loads(result.stdout)
        def approved_operation(label,scope,*args):
            child=subprocess.Popen(['node',bridge['cli'],'--session',bridge['descriptor'],*args],
                                   stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,
                                   encoding='utf8',creationflags=subprocess.CREATE_NO_WINDOW)
            try:
                dialog=native.locator('.monaco-dialog-box')
                dialog.wait_for()
                assert scope in dialog.inner_text(),dialog.inner_text()
                native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==='+json.dumps(label)+').click()')
                result,error=child.communicate(timeout=25)
                assert child.returncode==0,error
                return json.loads(result)
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()
        inventory=cli('list')
        primary,secondary=inventory['projects']
        capability=cli('capabilities')
        check(capability['api']==1 and 'overview' in capability['operations'] and 'send' in capability['disabled'],'Local control reports version, operations and disabled tools')
        check(cli('tools')=={'api':1,'tools':[]},'Desktop tools start with no registrations')
        action('tool',name='desktop')
        picker('Desktop tools').press('Enter')
        filebox=picker('Choose an open project file')
        filebox.evaluate('e=>e.focus()')
        native.call('Input.insertText',{'text':'sample.py'})
        time.sleep(.4)
        filebox.press('Enter')
        picker('Register a desktop tool').press('Enter')
        dialog=native.locator('.monaco-dialog-box')
        dialog.wait_for()
        check('sample.py' in dialog.inner_text() and 'Editor diagnostics' in dialog.inner_text(),
              'Registration discloses one file and one read-only operation')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Register").click()')
        time.sleep(.4)
        registered=cli('tools')['tools']
        check(len(registered)==1 and registered[0]['kind']=='diagnostics' and 'sample.py' not in json.dumps(registered),
              'Control lists tool IDs without disclosing the document name')
        result=approved_operation('Run once','sample.py','tool',registered[0]['id'])
        check(set(result['value'])=={'errors','warnings','total'},'A desktop tool returns only the reviewed diagnostic counts')
        action('tool',name='revokeDesktop')
        time.sleep(.3)
        cli('tool',registered[0]['id'],fail=True)
        check(not cli('tools')['tools'],'Revoked desktop tool cannot be replayed')
        for operation in ['connections','attempts','sessions','attention','workflows']:
            state=cli(operation,inventory['current'])
            check(state['api']==1 and state['projectId']==inventory['current'] and
                  all(secret not in json.dumps(state) for secret in ['Unsent follow-up','Review this code','sample.py',str(PROJECT)]),
                  operation+' exposes versioned project metadata without private draft or file content')
            cli(operation,next(p['id'] for p in inventory['projects'] if p['id']!=inventory['current']),fail=True)
        spaces=cli('workspaces')
        check(spaces['api']==1 and spaces['current']==inventory['current'] and
              {p['id'] for p in spaces['projects']}=={p['id'] for p in inventory['projects']},
              'CLI and IDE agree on versioned workspaces and active project')
        cli('review','connections',secondary['id'],fail=True)
        request=approved_operation('Open review','Model connections','review','connections',inventory['current'])
        picker('Model connections ·').press('Escape')
        check(request=={'api':1,'projectId':inventory['current'],'review':'connections','dispatched':True},
              'A reviewed CLI request opens the native picker and returns only its dispatch receipt')
        time.sleep(.4)
        overview=cli('overview',inventory['current'])
        check(overview['projectId']==inventory['current'] and not overview['model']['attempts'] and
              'Unsent follow-up' not in json.dumps(overview) and 'Review this code' not in json.dumps(overview),
              'Project status excludes drafts, prompt text and account identity')
        cli('overview',next(p['id'] for p in inventory['projects'] if p['id']!=inventory['current']),fail=True)
        check(primary['id']!=secondary['id'] and primary['name']==secondary['name'] and secondary['branch']=='review' and secondary['pr']=='sample/checkout#31','Same-named projects have distinct IDs and local Git branch and PR context')
        check(int(web_url.split(':')[-1].strip('/')) in primary['ports'],'Recent localhost preview belongs to the original project')
        check('Unsent follow-up' not in json.dumps(inventory),'Control inventory contains no prompt or draft content')
        cli('focus','missing-qa-pane',fail=True)
        preview=cli('create','web',primary['id'])
        check(preview['kind']=='web' and cli('focus',preview['id'])==preview,'CLI creates and focuses a new blank browser by its exact ID')
        cli('focus',secondary['id'])
        chat=cli('create','agent',secondary['id'])
        original_chat=next(p for p in inventory['panes'] if p['kind']=='agent')
        check(original_chat['id']!=chat['id'] and cli('inspect',original_chat['id'])['projectId']==primary['id'],'Logical Agent IDs retain their original project across switches')
        check(cli('inspect',chat['id'])['projectId']==secondary['id'],'Authenticated CLI opens and inspects a targeted Agent pane')
        page,second=find_frame()
        second.locator('#prompt').wait_for()
        check(second.locator('#prompt').input_value()=='','Second project starts with its own empty composer')
        second.locator('#prompt').fill('Other project draft')
        check(action('state')['draft']=='Other project draft','Separate second-project draft is saved')
        request=['draft',chat['id'],'qa_review_once_01','Reviewed local addition']
        result=approved_operation('Append',request[-1],*request)
        cli(*request,fail=True)
        check(result['appended'] and not result['submitted'] and wait_for_prompt(second,'Other project draft\n\nReviewed local addition'),
              'An approved local draft request appends once, never submits, and rejects replay')
        second.locator('#prompt').fill('Other project draft')
        check(action('state')['draft']=='Other project draft','Reviewed text can be edited before submission')
        shell=cli('create','cli',secondary['id'])
        action('rememberShell')
        snapshot=action('trackHooks',pane=shell['id'])
        check(snapshot['projectId']==primary['id'] and snapshot['draft']=='Unsent follow-up survives restart','Generated Claude hook helpers deliver synthetic events without stealing focus or losing the original draft')
        check(cli('inspect',secondary['id'])['unread']==1 and cli('inspect',primary['id'])['unread']==0,'Two deliveries of one permission event produce one unread alert in the owning project')
        page.screenshot(path=str(PROOF/'inbox.png'))
        snapshot=action('jumpToAlert',target=secondary['id'])
        check(snapshot['draft']=='Other project draft','Next unread returns to the exact sibling terminal and restores that project draft')
        page,detail=find_frame('inspector')
        detail.get_by_role('button',name='Open file',exact=True).wait_for()
        check('Permission requested' in detail.locator('body').inner_text() and 'review.txt' in detail.locator('body').inner_text(),'Agent work displays timestamped hook history and associated changes')
        page.screenshot(path=str(PROOF/'hook-history.png'))
        action('theme',theme='Default Light Modern')
        page.set_viewport_size({'width':1040,'height':900})
        time.sleep(.55)
        check(detail.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1 && document.querySelector(".inspect").scrollWidth<=document.querySelector(".inspect").clientWidth+1'),'Activity fits the narrow light inspector')
        page.screenshot(path=str(PROOF/'hook-light.png'))
        detail.evaluate('document.querySelector(".inspect").scrollTop=135')
        before_scroll=detail.evaluate('document.querySelector(".inspect").scrollTop')
        detail.get_by_role('button',name='Open file',exact=True).click()
        action('evidence')
        page,detail=find_frame('inspector')
        check(before_scroll>0 and abs(detail.evaluate('document.querySelector(".inspect").scrollTop')-before_scroll)<3,'Returning from the file preserves the activity scroll position')
        detail.get_by_role('button',name='View diff',exact=True).click()
        action('diffProof')
        check(True,'Open file and View diff resolve the associated file in the correct checkout')
        action('closedAlert',pane=shell['id'])
        cli('focus',shell['id'],fail=True)
        check(not any(x['id']==shell['id'] for x in cli('list')['panes']),'Closed targets show history and reject stale focus without creating a replacement')
        action('liveCommand')
        check(True,'Tracked PowerShell execution streams real output, verifies its exit code and keeps command text out of history')
        tracked=next(p for p in cli('list')['panes'] if p.get('name')=='QA live output')
        evidence=approved_operation('Share once','347','output',tracked['id'])
        changes=cli('events',tracked['id'])
        check('347' in evidence['output'] and any(e['state']=='result' for e in changes['events']),
              'One approved CLI output snapshot and a matching result event belong to the owned pane')
        action('stopBridge',pane=shell['id'])
        cli('list',fail=True)
        check(not Path(bridge['descriptor']).exists(),'Disabling local control invalidates the CLI and removes its session file')
        page.set_viewport_size({'width':1500,'height':950})
        action('phaseTwo')
        search=picker('Search Saved Prompts')
        native.call('Input.insertText',{'text':'Review this code'})
        time.sleep(.3)
        results=native.locator('.quick-input-widget').inner_text()
        check('Review this code' in results and 'Other project draft' not in results,'Native prompt search finds a saved message in another project and excludes drafts')
        page.screenshot(path=str(PROOF/'prompt-search.png'))
        search.press('Enter')
        action('checkSearch')
        check(True,'Next and previous project and pane commands, scoped project launchers and search return to the original draft')
        page,launcher=find_frame('workspace')
        launcher.get_by_role('button',name='Review & restore…',exact=True).wait_for()
        check(launcher.evaluate('!document.querySelector("#resume-row").hidden') and 'Saved layouts (1)' in launcher.locator('body').inner_text(),'Workspace launcher shows an automatic checkpoint and the named layout')
        time.sleep(.35)
        check('UCLI Workspace' in native.locator('.editor-group-container.active .tab.active').inner_text(),'Workspace is the visible active tab after prompt navigation')
        check(launcher.evaluate('document.querySelector(".workspace-home").scrollWidth <= document.querySelector(".workspace-home").clientWidth'),'Recovery controls fit a narrow editor group')
        launcher.evaluate('document.querySelector(".workspace-home").scrollTop=0')
        time.sleep(.15)
        page.screenshot(path=str(PROOF/'recovery-narrow.png'))
        action('maximize')
        time.sleep(.35)
        page.screenshot(path=str(PROOF/'recovery-launcher.png'))
        def preview_and_cancel(label, required):
            dialog=native.locator('.monaco-dialog-box')
            dialog.wait_for()
            detail=dialog.inner_text()
            (PROOF/(label+'-preview.txt')).write_text(detail,encoding='utf8')
            check(all((str(text).casefold() in detail.casefold()) if isinstance(text,Path) else text in detail for text in required),label+' shows the exact scope before confirmation')
            page.screenshot(path=str(PROOF/(label+'-preview.png')))
            native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Cancel")?.click() ?? null')
            end=time.monotonic()+4
            while time.monotonic()<end and dialog.count():time.sleep(.1)
            check(not dialog.count(),label+' can be cancelled without starting work')
        launcher.get_by_role('button',name='Review & restore…',exact=True).click()
        preview_and_cancel('Recovery',['sample.py','Agent',PROJECT])
        launcher.get_by_role('button',name='Project commands…',exact=True).click()
        picker('Project Commands').press('Enter')
        preview_and_cancel('Command',['echo unexpected > unwanted.txt',PROJECT/'tasks','.ucli/commands.json'])
        check(not (PROJECT/'tasks'/'unwanted.txt').exists(),'Cancelled command leaves project files untouched')
        action('maximize')
        action('prepareLaunch')
        command_input=picker('Project Commands')
        native.call('Input.insertText',{'text':'Approved proof'})
        time.sleep(.3)
        command_input.press('Enter')
        dialog=native.locator('.monaco-dialog-box')
        dialog.wait_for()
        detail=dialog.inner_text()
        check('Add-Content approved.txt UCLI_APPROVED' in detail and str(PROJECT/'tasks').casefold() in detail.casefold(),'Named command preview targets the selected project folder')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Run").click()')
        action('verifyLaunch')
        check((PROJECT/'tasks'/'approved.txt').read_text().splitlines()==['UCLI_APPROVED'],'Confirmed project command runs exactly once and reports success through shell integration')
        def close_picker():
            for event in ('keyDown','keyUp'):
                native.call('Input.dispatchKeyEvent',{'type':event,'key':'Escape','code':'Escape','windowsVirtualKeyCode':27,'nativeVirtualKeyCode':27})
            end=time.monotonic()+4
            while time.monotonic()<end:
                if not native.evaluate('document.querySelector(".quick-input-widget")?.offsetHeight'):return
                time.sleep(.08)
            raise RuntimeError('Quick input did not close')
        for tool,title in [('tools','UCLI tools'),('assistant','What needs me?'),('notes','Local notes'),
                           ('schedules','Schedules'),('reminders','Reminders'),('externalSessions','External Sessions'),
                           ('transfer','Transfer context'),('devices','Devices ·'),('connections','Model connections'),('browser','Isolated browser')]:
            action('tool',name=tool)
            picker(title)
            close_picker()
            check(True,tool+' opens and dismisses in the native editor')
        def enter(title,text=None):
            box=picker(title)
            if text is not None:
                box.evaluate('e=>{e.focus();e.select()}')
                native.call('Input.insertText',{'text':text})
                time.sleep(.3)
            box.press('Enter')
            time.sleep(.35)
        def quick_text():
            return native.locator('.quick-input-widget').inner_text()
        def delivery():
            action('tool',name='quiet')
            picker('Assistant delivery')
        def enable_type(label,title,kind):
            delivery()
            enter('Assistant delivery',label)
            box=picker(title)
            found=native.evaluate("""(() => {
                const rows=Array.from(document.querySelectorAll('.quick-input-widget .monaco-list-row'));
                const row=rows.find(e=>e.innerText.includes("""+json.dumps(kind)+"""));
                const toggle=row?.querySelector('[role=checkbox]');
                if(!toggle)return false;
                if(toggle.getAttribute('aria-checked')!=='true')toggle.click();
                return true;
            })()""")
            assert found,'Expected the delivery type checkbox for '+kind
            box.press('Enter')
            time.sleep(.45)
        enable_type('Choose notification types','Show editor notifications','Failures')
        enable_type('Choose local log types','Record activity counts','Failures')
        def set_quiet():
            now=time.time()
            delivery()
            enter('Assistant delivery','Set quiet hours')
            enter('Quiet hours',time.strftime('%H:%M',time.localtime(now-1800)))
            enter('Quiet hours',time.strftime('%H:%M',time.localtime(now+1800)))
        set_quiet()
        action('quietPair')
        set_quiet()
        delivery()
        check('2 currently deferred' in quick_text() and 'View delivery log' in quick_text(),
              'Two failures stay deferred during quiet hours while the local count log records delivery')
        enter('Assistant delivery','Turn off quiet hours')
        def summaries():
            return native.evaluate("""Array.from(document.querySelectorAll('.notification-list-item-message')).filter(
              el=>el.innerText.includes('Quiet hours ended. 2 items need attention in UCLI.')).length""")
        end=time.monotonic()+4
        while time.monotonic()<end and not summaries():time.sleep(.1)
        check(summaries()==1,'Ending quiet hours produces one grouped editor message for both deferred failures')
        delivery()
        check('0 currently deferred' in quick_text(),'Catch-up consumes the held items')
        enter('Assistant delivery','View delivery log')
        action('quietLog')
        check(summaries()<=1,'Opening the count log does not issue a second catch-up')
        action('tool',name='remote')
        enter('Remote connections','Open SSH workspace')
        enter('OpenSSH destination','example.invalid')
        picker('example.invalid ·')
        check(all(choice in quick_text() for choice in ['Read file or agent log','Forward a port','Open agent terminal','Inspect worker']),
              'A direct SSH workspace groups agent, preview and file actions before connecting')
        enter('example.invalid ·','Remember workspace')
        native.locator('.monaco-dialog-box').wait_for()
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Remember").click()')
        time.sleep(.4)
        action('tool',name='remote')
        picker('Remote connections')
        check('example.invalid' in quick_text() and 'Saved workspace' in quick_text(),
              'A saved SSH destination reopens without starting a connection')
        close_picker()
        if os.environ.get('UCLI_CHECK_SSH')=='1':
            # Complete two local schedule slots before the SSH endpoint exists.
            # Only the three allowlisted snapshots go into the SFTP fixture.
            job=PROOF/'offline-job'
            source=PROOF/'worker-input.txt'
            source.write_bytes(b'Local worker receipt check.')
            def job_cli(command,*args,expected=0):
                env={key:os.environ[key] for key in ('SystemRoot','TEMP','TMP','WINDIR') if key in os.environ}
                result=subprocess.run([shutil.which('node.exe'),ROOT/'worker/cli.js',command,job,*args],
                                      cwd=PROOF,env=env,capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW)
                assert result.returncode==expected,(command,result.returncode,result.stderr[:300])
                return json.loads(result.stdout)
            start=(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(seconds=90)).strftime('%Y-%m-%dT%H:%M:%SZ')
            setup=job_cli('init','--mode','local','--input',source,'--start',start,'--count','2','--every','90','--grace','60')
            plan=job_cli('review')
            assert plan['job']['mode']=='local' and plan['text']==source.read_text() and plan['job']['count']==2
            task=job_cli('run','--approve',plan['approval'],expected=3)
            assert task['jobId']==setup['jobId'] and task['missed']==1 and task['state']=='finished'
            before={p:p.read_bytes() for p in job.rglob('*') if p.is_file()}
            assert not (job/'run-0001/result.txt').exists() and task['occurrence']==2
            ssh=action('sshFixture',step='info')
            host=ssh['host']
            def approve_ssh(label,expected):
                box=native.locator('.monaco-dialog-box')
                box.wait_for()
                detail=box.inner_text()
                check(host in detail and expected in detail and label in detail,
                      label+' review identifies the SSH endpoint and exact operation')
                native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==='+json.dumps(label)+').click()')
            action('tool',name='remote')
            enter('Remote connections','Open SSH workspace')
            enter('OpenSSH destination',host)
            enter(host+' ·','Read file or agent log')
            enter('Read a remote file',ssh['remoteFile'])
            approve_ssh('Read snapshot',ssh['remoteFile'])
            check(action('sshFixture',step='read')['reads']>1,'Authenticated SFTP read reaches a plaintext editor intact')
            def open_agent_shell(turn):
                action('tool',name='remote')
                enter('Remote connections','Open SSH workspace')
                enter('OpenSSH destination',host)
                enter(host+' ·','Open agent terminal')
                approve_ssh('Open SSH','No task is submitted automatically')
                admitted=action('sshFixture',step='connected')
                check(admitted['connections']==turn and host in admitted['name'],
                      f'Authenticated SSH agent terminal {turn} belongs to the chosen host')
            open_agent_shell(1)
            action('tool',name='remote')
            picker('Remote connections')
            check('Local copy #1' in quick_text() and ssh['remoteFile'] in quick_text() and 'SSH agent · '+host in quick_text(),
                  'The same host groups a live agent terminal and the exact SFTP snapshot')
            enter('Remote connections','Local copy #1')
            check(action('sshFixture',step='copy')['copies']==1,'Reopening a local copy returns to the same document without another read')
            first=action('sshFixture',step='disconnect')
            check(first['connections']==1 and first['exec']==0,'The first SSH terminal closed without launching work')
            open_agent_shell(2)
            second=action('sshFixture',step='disconnect')
            check(second['connections']==2 and second['exec']==0,'Reconnecting starts a shell without replaying a remote task')
            action('tool',name='remote')
            enter('Remote connections','Open SSH workspace')
            enter('OpenSSH destination',host)
            enter(host+' ·','Inspect worker')
            enter('Worker status ·','/qa/status.json')
            approve_ssh('Read worker status','/qa/status.json')
            dialog=native.locator('.monaco-dialog-box')
            def wait_worker(title):
                deadline=time.monotonic()+10
                while time.monotonic()<deadline:
                    if dialog.count()==1 and title in dialog.inner_text():
                        return dialog.inner_text()
                    time.sleep(.06)
                raise TimeoutError(title)
            status=wait_worker('Review result')
            check(task['jobId'] in status and '2 of 2 · 1 missed' in status and 'finished' in status,
                  'A separate local worker reports one missed and one finished occurrence over authenticated SFTP')
            native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Review result").click()')
            wait_worker('Read worker receipt')
            approve_ssh('Read worker receipt','/qa/run-0002/receipt.json')
            wait_worker('Read worker output')
            approve_ssh('Read worker output','/qa/run-0002/result.txt')
            summary=wait_worker('Result matches worker receipt')
            check('Offline text report' in summary and hashlib.sha256(source.read_bytes()).hexdigest() in summary and
                  before=={p:p.read_bytes() for p in job.rglob('*') if p.is_file()},
                  'The exact result matches the worker receipt and inspection leaves every claim unchanged')
            native.evaluate('document.querySelector(".monaco-dialog-box .monaco-button").click()')
            action('tool',name='remote')
            enter('Remote connections','Forward a port')
            enter('OpenSSH destination',host)
            enter('Port on '+host,str(ssh['appPort']))
            enter('This computer',str(ssh['port']))
            mapping=f"127.0.0.1:{ssh['port']} → {host} → 127.0.0.1:{ssh['appPort']}"
            approve_ssh('Open tunnel',mapping)
            receipt=action('sshFixture',step='preview')
            check(receipt['verified']>=2 and receipt['requests']>=1 and 'UCLI SSH preview' in receipt['page'],
                  'Authenticated SSH tunnel loads the development server inside the editor browser')
            action('tool',name='remote')
            picker('Remote connections')
            check(mapping in quick_text(),'Active preview retains its complete forwarding route')
            close_picker()
            result=action('sshFixture',step='release')
            check(result['released'] and not result['exec'],'Closing the precise browser tab releases the local listener without executing a job')
            (PROOF/'ssh.json').write_text(json.dumps(result))
        action('tool',name='notes')
        enter('Local notes','Search memory')
        enter('Search memory','Current project')
        enter('Search scope','Session notes')
        enter('Search note contents','aqua branch')
        picker('Memory results')
        check('demo.md' in quick_text() and 'aqua branch' in quick_text(),'Scoped session content search locates the matching Markdown line')
        enter('Memory results')
        enter('demo.md','Preview excerpt')
        enter('Choose excerpt length','One line')
        dialog=native.locator('.monaco-dialog-box')
        dialog.wait_for()
        check('demo.md' in dialog.inner_text() and 'aqua branch' in dialog.inner_text() and 'Unselected private' not in dialog.inner_text(),
              'Excerpt preview identifies the exact source and omits adjacent text')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Cancel").click()')
        time.sleep(.3)
        check(action('state')['draft']=='Unsent follow-up survives restart','Cancelling memory attachment keeps the original draft')
        action('tool',name='notes')
        enter('Local notes','New local note')
        enter('New note','Check the aqua branch')
        action('tool',name='schedules')
        enter('Schedules','Schedule a local briefing')
        enter('Local briefing ·','16:29')
        enter('Local briefing ·','Every day')
        enter('Local briefing sources')
        enter('Briefing instructions','Only local tasks')
        dialog.wait_for()
        check('16:29' in dialog.inner_text() and 'Only local tasks' in dialog.inner_text(),'Schedule review displays instructions and selected time')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Save").click()')
        time.sleep(.45)
        action('tool',name='schedules')
        enter('Schedules','16:29')
        enter('Daily · 16:29','Run now')
        picker('Briefing ·')
        check('Open full briefing' in quick_text(),'A manual run exposes the saved local briefing')
        enter('Briefing ·','Read briefing aloud once')
        dialog=native.locator('.monaco-dialog-box')
        dialog.wait_for()
        check('Read this result aloud once?' in dialog.inner_text() and 'Saved briefing' in dialog.inner_text(),
              'A saved briefing requires a separate one-time speech review')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Cancel").click()')
        time.sleep(.3)
        def open_digest():
            action('tool',name='schedules')
            enter('Schedules','16:29')
            enter('Daily · 16:29','Manual')
            enter('Briefing ·','Offline digest')
            picker('Offline digest ·')
        open_digest()
        check('[Recent notes 1]' in quick_text() and 'Check the aqua branch' in quick_text(),
              'Offline digest shows a numbered excerpt of the selected local note')
        def rank_topic(query):
            enter('Offline digest ·','Rank by topic')
            enter('Local BM25 model',query)
            picker('Offline digest ·')
        rank_topic('nomatchfixture')
        check('No matching items' in quick_text() and 'Preview digest in Agent draft' not in quick_text(),
              'A local model with no topic match withholds draft delivery')
        rank_topic('aqua')
        check('Current topic · aqua' in quick_text() and '[Recent notes 1]' in quick_text(),
              'A local topic model returns a matching entry with the saved citation')
        enter('Offline digest ·','Recent notes 1')
        action('digestSource')
        check(True,'A digest citation highlights the exact saved source line')
        open_digest()
        rank_topic('aqua')
        enter('Offline digest ·','Preview digest in Agent draft')
        dialog.wait_for()
        check('Append offline digest to Agent?' in dialog.inner_text() and 'Check the aqua branch' in dialog.inner_text()
              and 'Local BM25 · Topic · aqua' in dialog.inner_text(),
              'Digest handoff previews the destination and excerpt before changing a draft')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Append").click()')
        end=time.monotonic()+6
        while time.monotonic()<end and 'Offline digest' not in action('state')['draft']:time.sleep(.1)
        page,editor=find_frame()
        check('Check the aqua branch' in editor.locator('#prompt').input_value(),'A reviewed digest reaches the intended unsent draft')
        editor.locator('#prompt').fill('Unsent follow-up survives restart')
        assert action('state')['draft']=='Unsent follow-up survives restart'
        open_digest()
        check('Preview digest in Agent draft' not in quick_text(),'A saved receipt prevents duplicate digest handoff')
        close_picker()
        action('tool',name='schedules')
        enter('Schedules','16:29')
        enter('Daily · 16:29','Inspect schedule')
        action('checkSchedule')
        check(True,'Schedule inspection shows host, time zone, next run, source coverage and manual receipt')
        action('tool',name='devices')
        enter('Devices ·','Identity and settings')
        picker('Identity and settings')
        check('Delivery preferences' in quick_text() and 'Export preferences' in quick_text() and 'GitHub' in quick_text(),
              'Offline device preferences open without starting a service or requesting a GitHub session')
        close_picker()
        for name,title in [('desktop','Windows desktop banners'),('sound','Windows sound cues')]:
            action('tool',name='quiet')
            picker('Assistant delivery')
            check('Choose Windows '+name+' types' in quick_text() and '0 enabled' in quick_text(),
                  'The Windows '+name+' channel is opt-in')
            enter('Assistant delivery','Choose Windows '+name+' types')
            picker(title)
            check(not native.evaluate('document.querySelector(".quick-input-widget [role=checkbox][aria-checked=true]")!==null'),
                  'Windows '+name+' choices start unselected')
            close_picker()
        action('tool',name='modelDiagnostics')
        picker('Provider capabilities')
        check(all(label in quick_text() for label in ['Codex','Claude','Antigravity','Meta Muse','Ollama','Anthropic']),
              'Provider capability review includes unverified runtimes without connecting')
        close_picker()
        action('historyFixture')
        enter('External Sessions','Review active session')
        dialog=native.locator('.monaco-dialog-box')
        dialog.wait_for()
        check('qa-history.jsonl' in dialog.inner_text() and str(PROJECT).casefold() in dialog.inner_text().casefold(),
              'Indexing reviews the source file and selected project before reading')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Index selected").click()')
        enter('Search session history','agent:Codex date:2026-10-03 text:"review the patch"')
        picker('Session history ·')
        check('Read only' in quick_text() and 'qa-session' in quick_text() and 'review the patch' in quick_text(),'Scoped native history result identifies its source, session and read-only status')
        page.screenshot(path=str(PROOF/'session-search.png'))
        enter('Session history ·')
        enter('Exact resume unavailable','Open read-only transcript')
        action('checkTranscript')
        check(True,'Read-only native transcript includes its precise source and excludes tool payloads')
        action('tool',name='reminders')
        enter('Reminders ·','New reminder')
        enter('New reminder ·','Verify checkout')
        enter('New reminder ·')
        action('tool',name='assistant')
        picker('What needs me?')
        check('Verify checkout' in quick_text() and 'Pending after restart' in quick_text(),'Assistant shows the saved task alongside waiting work from a sibling project')
        enter('What needs me?','Work map')
        picker('Work map')
        page.screenshot(path=str(PROOF/'work-map.png'))
        enter('Work map','Show compact list')
        picker('Compact work list')
        check('Verify checkout' in quick_text(),'Compact list keeps the same project task as the work map')
        close_picker()
        action('tool',name='reminders')
        enter('Reminders ·','Verify checkout')
        enter('Verify checkout','Complete reminder')
        action('tool',name='reminders')
        enter('Reminders ·','Verify checkout')
        picker('Verify checkout')
        check('Reopen reminder' in quick_text(),'A completed checklist item has a working undo path')
        enter('Verify checkout','Reopen reminder')
        action('tool',name='chat')
        page,agent=find_frame()
        agent.locator('#model').wait_for()
        agent.locator('#model').click()
        picker('Model ·')
        options=native.locator('.quick-input-widget').inner_text()
        check(all(x in options for x in ['Claude Code','Codex','Ollama','Anthropic API']),'Agent exposes native, local and separately billed model choices')
        page.screenshot(path=str(PROOF/'model-picker.png'))
        close_picker()
        state=action('state')
        check(not state['modelConnected'] and not state['attempts'] and state['draft']=='Unsent follow-up survives restart','Cancelling the picker keeps the draft and starts no attempt')
        fixture.exercise(page=page,agent=agent,native=native,action=action,enter=enter,check=check)
        if any(Path(f).is_file() for f in ('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
                'C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe')):
            action('tool',name='browser')
            picker('Isolated browser').press('Enter')
            address=picker('open one site')
            address.evaluate('e=>{e.focus();e.select()}')
            native.call('Input.insertText',{'text':web_url})
            if address.input_value()!=web_url:raise RuntimeError('Unexpected site input')
            address.press('Enter')
            page,isolated=find_frame('browser')
            isolated.get_by_role('button',name='Add to draft').wait_for()
            check(web_url in isolated.locator('body').inner_text() and isolated.locator('img').count()==1,'Isolated profile renders only the chosen local page and screenshot')
            page.screenshot(path=str(PROOF/'browser-profile.png'))
            isolated.get_by_role('button',name='Add to draft').click()
            preview_and_cancel('Element',[web_url,'UCLI web pane'])
            check(action('state')['draft']=='Unsent follow-up survives restart','Declined element leaves the original draft untouched')
            bridge=action('startBridge')
            browser_id=next(row['id'] for row in cli('list')['panes'] if row['kind']=='browser')
            capture=approved_operation('Share once',web_url,'page',browser_id)
            check(capture['url']==web_url and capture['image'] and len(capture['elements'])==3,
                  'One approval shares only the displayed browser capture')
            link=next(i for i,node in enumerate(capture['elements']) if node['tag']=='a')
            click=['click',browser_id,capture['id'],str(link)]
            result=approved_operation('Allow once',web_url,*click)
            check(result['outcome']=='dispatched' and 'Next page reached' in isolated.locator('body').inner_text(),
                  'Approved browser click reaches the expected local destination')
            cli(*click,fail=True)
            check('Next page reached' in isolated.locator('body').inner_text(),'Consumed browser snapshot cannot be replayed')
            isolated.get_by_role('button',name='Add to draft').click()
            dialog=native.locator('.monaco-dialog-box')
            dialog.wait_for()
            assert 'Next page reached' in dialog.inner_text()
            native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Append to draft").click()')
            end=time.monotonic()+6
            while time.monotonic()<end and 'Next page reached' not in action('state')['draft']:time.sleep(.1)
            page,editor=find_frame()
            check('Next page reached' in editor.locator('#prompt').input_value() and web_url+'next' in action('state')['draft'],
                  'Chosen element reaches an editable draft with its original URL')
            editor.locator('#prompt').fill('Unsent follow-up survives restart')
            check(action('state')['draft']=='Unsent follow-up survives restart','Edited draft keeps only approved content')
            cli('focus',browser_id)
            page,isolated=find_frame('browser')
            action('endBrowserBridge')
            isolated.get_by_role('button',name='Close profile').click()
            time.sleep(.5)
        action('tool',name='workflows')
        page,board=find_frame('workflows')
        board.get_by_role('heading',name='Plan parallel work').wait_for()
        check(board.get_by_role('button',name='New workflow').count()==1,'Workflow editor opens without launching a command')
        board.get_by_role('button',name='Parallel agent review').click()
        picker('Create workflow').press('Enter')
        board.get_by_role('button',name='Pause',exact=True).wait_for()
        check('2 ready' in board.locator('body').inner_text(),'Independent review lanes are ready with the final decision blocked')
        board.get_by_role('button',name='Pause',exact=True).click()
        board.get_by_role('button',name='Resume',exact=True).wait_for()
        check('New starts paused' in board.locator('body').inner_text(),'Paused workflow prevents new starts')
        page.screenshot(path=str(PROOF/'workflows.png'))
        board.get_by_role('button',name='Patch review…',exact=True).click()
        enter('Create workflow')
        start_check=board.get_by_role('button',name='Start check',exact=True)
        start_check.wait_for()
        start_check.click()
        skip=board.get_by_role('button',name='Skip check…',exact=True)
        skip.wait_for()
        skip.click()
        enter('Define the change','Temporary gap')
        board.get_by_role('button',name='Retry step…',exact=True).wait_for()
        check('Temporary gap' in board.locator('body').inner_text() and 'Blocked' in board.locator('body').inner_text(),
              'Skipped evidence blocks dependents while retaining the reason and retry action')
        page.screenshot(path=str(PROOF/'workflow-retry.png'))
        board.get_by_role('button',name='Delivery plan…',exact=True).click()
        enter('Create workflow')
        def board_text(expected,selector='body'):
            end=time.monotonic()+8
            while time.monotonic()<end:
                if expected in board.locator(selector).inner_text():return
                time.sleep(.12)
            raise TimeoutError('Workflow text missing: '+expected+' · '+board.locator(selector).inner_text()[:900])
        board_text('Missing input · brief')
        check(start_check.count()==0,'A workflow with missing required input cannot start')
        board.get_by_role('button',name='Set brief…',exact=True).click()
        enter('Input · brief','Synthetic release')
        start_check.wait_for()
        board.get_by_role('button',name='Check plan',exact=True).click()
        board_text('Plan checked','[role=status]')
        check(True,'Supplying a named input unlocks a valid delivery plan')
        board.get_by_role('button',name='Show list',exact=True).click()
        board.get_by_role('button',name='Show map',exact=True).click()
        board.get_by_role('button',name='Connect output',exact=True).click()
        board.evaluate("document.querySelectorAll('.step')[1].click()")
        enter('Connect output','extra')
        board_text('scope → extra')
        check(True,'Visual workflow editing links a named output to a downstream input')
        page.screenshot(path=str(PROOF/'workflow-plan.png'))
        action('voiceWaiting')
        action('tool',name='voice')
        page,voice=find_frame('voice')
        voice.locator('body[data-stage="idle"] #mic').wait_for()
        check(voice.evaluate('document.querySelector("#keys").getAttribute("aria-pressed")==="false" && document.querySelector("#stop").disabled'),'Voice opens idle with hotkeys off')
        voice.evaluate("(()=>{const s=document.querySelector('#destination');s.value='question';s.dispatchEvent(new window.Event('change'));})()")
        enter('Bind transcript to one question','Confirm the blue branch')
        response=voice.locator('#voice .editor textarea')
        response.fill('Keep the blue branch')
        voice.locator('#use').click()
        modal=native.locator('.monaco-dialog-box')
        modal.wait_for()
        check(all(item in modal.inner_text() for item in ('Confirm the blue branch','voice-session','voice-turn','Keep the blue branch')),
              'Private voice reply review binds the exact question, session and turn')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Save private reply").click()')
        end=time.monotonic()+6
        while time.monotonic()<end and 'Private reply saved' not in voice.locator('body').inner_text():time.sleep(.1)
        check('Private reply saved' in voice.locator('body').inner_text() and response.input_value()=='Keep the blue branch' and
              action('voiceUnread')['draft']=='Unsent follow-up survives restart','Saving a private voice reply keeps the alert unread and the Agent draft unchanged')
        def destination(kind,button):
            voice.evaluate("(()=>{const s=document.querySelector('#destination');s.value="+json.dumps(kind)+";s.dispatchEvent(new window.Event('change'));})()")
            end=time.monotonic()+5
            while time.monotonic()<end and button not in voice.locator('#use').inner_text():time.sleep(.1)
            assert button in voice.locator('#use').inner_text()
        destination('editor','Review insertion')
        response.fill('after')
        voice.locator('#use').click()
        modal.wait_for()
        check('voice-target.txt' in modal.inner_text() and 'before' in modal.inner_text() and 'after' in modal.inner_text(),
              'Voice shows both sides of an edit to the selection captured before opening')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Insert").click()')
        action('voiceInsert')
        check((PROJECT/'voice-target.txt').read_text()=='after target','Confirmed Voice insertion edits only the selected range')
        destination('assistant','Review command')
        response.fill('Open reminders')
        voice.locator('#use').click()
        modal.wait_for()
        assert 'Open reminders?' in modal.inner_text()
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Open").click()')
        picker('Reminders ·')
        close_picker()
        check((PROJECT/'voice-target.txt').read_text()=='after target' and action('state')['draft']=='Unsent follow-up survives restart',
              'A reviewed assistant command opens reminders without inserting text into code or Agent')
        destination('draft','Append to Agent')
        response.fill('Reviewed dictation')
        voice.locator('#use').click()
        end=time.monotonic()+6
        while time.monotonic()<end and 'Reviewed dictation' not in action('state')['draft']:time.sleep(.1)
        page,editor=find_frame()
        check(editor.locator('#prompt').input_value()=='Unsent follow-up survives restart\n\nReviewed dictation',
              'Voice appends the selected transcript to the existing draft without a send')
        editor.locator('#prompt').fill('Unsent follow-up survives restart')
        assert action('state')['draft']=='Unsent follow-up survives restart'
        action('tool',name='voice')
        page,voice=find_frame('voice')
        voice.locator('#voice .editor textarea').fill('')
        destination('review','Save take')
        if (PROOF/'qa.wav').exists():
            action('speechFixture')
            transcript=voice.locator('#voice .editor textarea')
            end=time.monotonic()+35
            while time.monotonic()<end and not transcript.input_value():time.sleep(.2)
            check('project' in transcript.input_value().lower() and not transcript.is_disabled(),
                  'Windows offline recognizer imports generated speech into the editable Voice transcript')
            original=transcript.input_value()
            voice.locator('#vocabulary').click()
            enter('Technical vocabulary','Add a correction')
            enter('Project vocabulary','project')
            enter('Project vocabulary','UCLIProject')
            voice.locator('#retry').click()
            end=time.monotonic()+35
            while time.monotonic()<end and 'UCLIProject' not in transcript.input_value():time.sleep(.2)
            check('UCLIProject' in transcript.input_value() and transcript.input_value().lower().count('project')==original.lower().count('project'),
                  'Vocabulary corrects the retained take on retry without duplicating the transcript')
            voice.locator('#vocabulary').click()
            enter('Technical vocabulary','Pause vocabulary')
            voice.locator('#retry').click()
            end=time.monotonic()+35
            while time.monotonic()<end and 'UCLIProject' in transcript.input_value():time.sleep(.2)
            check('UCLIProject' not in transcript.input_value() and 'project' in transcript.input_value().lower(),
                  'Pausing project vocabulary restores uncorrected recognition on the same take')
            transcript.fill('Edited local take')
            voice.locator('#use').click()
            time.sleep(.3)
            check('Recent takes (1)' in voice.locator('body').inner_text() and action('state')['draft']=='Unsent follow-up survives restart',
                  'Saving a voice take keeps the unsent Agent draft intact')
            transcript.fill('Um,  name')
            voice.locator('#promptify').click()
            enter('Promptify','Clean up dictation')
            proposal=voice.locator('#proposal textarea')
            proposal.wait_for()
            check(proposal.input_value()=='name' and transcript.input_value()=='Um,  name',
                  'Offline Promptify compares original and revised text before replacing anything')
            voice.locator('#accept').click()
            check(transcript.input_value()=='name','Applying the reviewed rewrite updates the transcript')
            voice.locator('#accept').click()
            check(transcript.input_value()=='Um,  name' and action('state')['draft']=='Unsent follow-up survives restart',
                  'Revert restores the original and leaves the Agent draft intact')
            voice.locator('#discard').click()
            transcript.fill('Um,  repair the test')
            voice.locator('#promptify').click()
            enter('Promptify','Clarify locally')
            enter('Clarify locally · Outcome','Green tests')
            enter('Clarify locally · Constraints','No downloads')
            enter('Clarify locally · Assumptions','Check the branch')
            draft='repair the test\n\nOutcome\nGreen tests\n\nConstraints\nNo downloads\n\nAssumptions to verify\nCheck the branch'
            check(proposal.input_value()==draft and transcript.input_value()=='Um,  repair the test',
                  'Guided Promptify compares the selected take and the exact answers before replacing it')
            voice.locator('#accept').click()
            check(transcript.input_value()==draft,'Explicit review applies the local prompt with assumptions')
            voice.locator('#accept').click()
            check(transcript.input_value()=='Um,  repair the test' and action('state')['draft']=='Unsent follow-up survives restart',
                  'Guided Promptify can be reverted without changing Agent')
            voice.locator('#discard').click()
            transcript.fill('')
            voice.evaluate("(()=>{const s=document.querySelector('#destination');s.value='conversation';s.dispatchEvent(new window.Event('change'));})()")
            end=time.monotonic()+4
            while time.monotonic()<end and voice.evaluate("document.querySelector('#live-mode').hidden"):time.sleep(.1)
            check(voice.evaluate("!document.querySelector('#live-mode').hidden"),'Live phrase has separate controls in spoken conversation')
            voice.locator('#rtToggle').click()
            check('separate' in voice.locator('#rtBilling').inner_text() and '15 seconds' in voice.locator('#rtLimits').inner_text()
                  and not voice.locator('#rtConnect').is_disabled(),'Realtime has a separate cost and turn review')
            voice.locator('#rtConnect').click()
            dialog=native.locator('.monaco-dialog-box')
            dialog.wait_for()
            check(all(term in dialog.inner_text() for term in ('Connect to paid Realtime voice?', 'api.openai.com',
                  'gpt-realtime-2.1','Separate API billing','Continue to key')), 'Paid connection requires native review before key entry')
            native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Cancel").click()')
            end=time.monotonic()+5
            while time.monotonic()<end and 'cancelled' not in voice.locator('#rtDetail').inner_text():time.sleep(.1)
            check('cancelled' in voice.locator('#rtDetail').inner_text() and not voice.locator('#live').is_disabled()
                  and transcript.input_value()=='' and action('state')['draft']=='Unsent follow-up survives restart',
                  'Cancelling before key entry restores local voice without changing Agent')
            page.screenshot(path=str(PROOF/'voice-realtime.png'))
            voice.locator('#rtToggle').click()
            action('liveFixture')
            end=time.monotonic()+35
            while time.monotonic()<end and not transcript.input_value():time.sleep(.1)
            check('morning' in transcript.input_value().lower() and action('state')['draft']=='Unsent follow-up survives restart',
                  'Generated live speech returns to editable review without sending a model request')
        page.screenshot(path=str(PROOF/'voice.png'))
        if (PROOF/'qa.wav').exists():
            exercise_take(PROOF,action('state')['projectId'],voice,page,native,action,enter,check)
        if os.environ.get('UCLI_CHECK_CLAUDE'):
            member=action('clientTeam')
            check(bool(member.get('task') and member.get('member')),'Claude Code emitted task and permission events for one native subagent')
        action('teamFixture')
        page,team=find_frame('native-team')
        request=team.get_by_role('button',name='Review request',exact=True)
        request.wait_for()
        team_text=team.locator('body').inner_text()
        check(all(word in team_text for word in ['qa-native-team','reviewer','Task 42','Read','qa-team-turn']),
              'Opt-in hook helpers group a fixture task and permission under the same native member')
        if os.environ.get('UCLI_CHECK_CLAUDE'):
            check(all(value in team_text for value in (member['member'],'Task '+member['task'],'Subagent stopping','Previous request · Write')),
                  'The real subagent, reported task and prior tool request appear together in native team history')
            assignment=team.locator('.owners').inner_text()
            check('Task '+member['task']+' · Last owner ·' in assignment and member['member'] in assignment,
                  'The native team pane distinguishes a confirmed task owner from the event reporter')
            team.get_by_role('button',name='Previous request · Write',exact=True).click()
            dialog=native.locator('.monaco-dialog-box')
            dialog.wait_for()
            detail=dialog.inner_text()
            check('Historical observation' in detail and member['member'] in detail and 'file_path' in detail
                  and 'Dummy fixture data' not in detail and 'Show original terminal' not in detail,
                  'Stopped native work exposes a historical request with raw arguments withheld and no stale decision control')
            native.evaluate('document.querySelector(".monaco-dialog-box .monaco-button").click()')
            time.sleep(.3)
        page.screenshot(path=str(PROOF/'native-team.png'))
        request.click()
        dialog=native.locator('.monaco-dialog-box')
        dialog.wait_for()
        detail=dialog.inner_text()
        check('Show original terminal' in detail and 'file_path' in detail and 'private fixture body' not in detail and 'Approve' not in detail,
              'Permission review offers the exact native terminal and withholds raw argument values')
        native.evaluate('Array.from(document.querySelectorAll(".monaco-dialog-box .monaco-button")).find(e=>e.innerText.trim()==="Cancel").click()')
        time.sleep(.3)
        action('tool',name='chat')
        action('done')
        process.wait(timeout=90)
        check(process.returncode==0,'Native extension-host integration route passed')
        browser=None
    stop_editor()
    reopening=time.monotonic()
    start_editor(restore=True)
    restored=wait_json(PROOF/'restore.json')
    timings['restore_checks_ms']=elapsed(reopening)
    checks.extend(restored['checks'])
    process.wait(timeout=90)
    check(process.returncode==0,'Fresh-process persistence route passed')
    check(fixture.no_replay(),'Restart produces no model requests or replay')
    stop_editor()
    check(bool(qa_windows) and foreground_stayed_external,'QA windows stayed off the foreground desktop')
    check(user32.GetClipboardSequenceNumber()==original_clipboard,'Checks preserved the clipboard sequence')


fixture=None
try:
    fixture=ModelFixture(PROOF,EXTENSIONS/f'blueraddish.ucli-ide-{EXTENSION_VERSION}',DRIVER)
    main()
except Exception:
    (PROOF/'failure.txt').write_text(traceback.format_exc())
    if browser:
        try:
            browser.page.screenshot(path=str(PROOF/'failure.png'))
        except Exception:
            pass
    raise
finally:
    stop_editor()
    if fixture:fixture.close()
    server.shutdown();server.server_close()
    unchanged=all(hashlib.sha256((ROOT/p).read_bytes()).hexdigest()==digest for p,digest in source_hashes.items())
    (PROOF/'receipt.json').write_text(json.dumps({'checks':checks,'count':len(checks),'timings':timings,
        'passed':not (PROOF/'failure.txt').exists() and unchanged,'source_unchanged':unchanged,
        'source_sha256':source_hashes,'foreground_window_changed':user32.GetForegroundWindow()!=original_foreground,
        'qa_window_count':len(qa_windows),'scope':'real Windows editor, disposable project, no provider inference'},indent=2)+'\n')
