"""CDP access to Electron's isolated webview target, without host desktop input."""
import json
import time
import urllib.request
import websocket
import base64
from pathlib import Path


class View:
    def __init__(self, target, kind):
        self.wire=websocket.create_connection(target['webSocketDebuggerUrl'],suppress_origin=True,timeout=5)
        self.next=0
        self.kind=kind

    def call(self,method,params):
        self.next+=1
        identity=self.next
        self.wire.send(json.dumps({'id':identity,'method':method,'params':params}))
        while True:
            result=json.loads(self.wire.recv())
            if result.get('id')==identity:
                if 'error' in result:
                    raise RuntimeError(result['error'])
                return result.get('result',{})

    def evaluate(self, expression):
        if self.kind is None:
            result=self.call('Runtime.evaluate',{'expression':expression,'returnByValue':True,'awaitPromise':True})
            if result.get('exceptionDetails'):raise RuntimeError(result['exceptionDetails'])
            return result.get('result',{}).get('value')
        lookup="[document,...Array.from(document.querySelectorAll('iframe')).map(f=>{try{return f.contentDocument}catch{return null}})].find(d=>d?.body?.dataset.view==="+json.dumps(self.kind)+")"
        source='(()=>{const d='+lookup+';if(!d)return null;const document=d,window=d.defaultView;return ('+expression+');})()'
        # The outer lookup must use globalThis.document, before local document is initialized.
        source=source.replace('[document,...Array.from(document.querySelectorAll', '[globalThis.document,...Array.from(globalThis.document.querySelectorAll',1)
        result=self.call('Runtime.evaluate',{'expression':source,'returnByValue':True,'awaitPromise':True})
        if result.get('exceptionDetails'):
            raise RuntimeError(result['exceptionDetails'])
        return result.get('result',{}).get('value')

    def locator(self,selector):
        return Element(self, 'Array.from(document.querySelectorAll('+json.dumps(selector)+'))')

    def get_by_role(self,role,name,exact=False):
        selector={'button':'button,[role="button"]','heading':'h1,h2,h3,h4','link':'a'}[role]
        match='===' if exact else '.includes'
        expr='Array.from(document.querySelectorAll('+json.dumps(selector)+'))'
        expr+=' .filter(e=>e.textContent.trim()'+('==='+json.dumps(name) if exact else '.includes('+json.dumps(name)+')')+')'
        return Element(self,expr)


class Element:
    def __init__(self,view,expression):
        self.view=view
        self.expression=expression

    def count(self):return self.view.evaluate(self.expression+'.length') or 0
    def input_value(self):return self.view.evaluate(self.expression+'[0]?.value')
    def inner_text(self):return self.view.evaluate(self.expression+'[0]?.innerText') or ''
    def is_disabled(self):return self.view.evaluate(self.expression+'[0]?.disabled')
    def evaluate(self,function):return self.view.evaluate('('+function+')('+self.expression+'[0])')
    def wait_for(self):
        end=time.monotonic()+10
        while time.monotonic()<end:
            if self.count():return
            time.sleep(.1)
        raise TimeoutError(self.expression)
    def click(self):
        if self.view.kind is not None:
            self.view.evaluate('(()=>{const e='+self.expression+'[0];if(!e)throw Error("Missing click target");e.click();return true})()')
            return
        point=self.view.evaluate('(()=>{const e='+self.expression+'[0];if(!e)throw Error("Missing click target");e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();if(!r.width||!r.height)throw Error("Invisible click target");return {x:r.x+r.width/2,y:r.y+r.height/2}})()')
        self.view.call('Input.dispatchMouseEvent',{'type':'mousePressed',**point,'button':'left','clickCount':1})
        self.view.call('Input.dispatchMouseEvent',{'type':'mouseReleased',**point,'button':'left','clickCount':1})
    def dblclick(self):self.view.evaluate('(()=>{const e='+self.expression+'[0];e.click();e.click();return true})()')
    def fill(self,text):
        self.view.evaluate('(()=>{const e='+self.expression+'[0];e.focus();e.value='+json.dumps(text)+';e.setSelectionRange(e.value.length,e.value.length);e.dispatchEvent(new window.Event("input",{bubbles:true}));return true})()')
    def press(self,key):
        self.view.evaluate('(()=>{'+self.expression+'[0].focus();return true})()')
        modifiers=8 if key.startswith('Shift+') else 0
        self.view.call('Input.dispatchKeyEvent',{'type':'keyDown','key':'Enter','code':'Enter','windowsVirtualKeyCode':13,'nativeVirtualKeyCode':13,'modifiers':modifiers,'text':'\r'})
        self.view.call('Input.dispatchKeyEvent',{'type':'keyUp','key':'Enter','code':'Enter','windowsVirtualKeyCode':13,'nativeVirtualKeyCode':13,'modifiers':modifiers})


def find_view(port,kind='chat'):
    end=time.monotonic()+20
    last=None
    while time.monotonic()<end:
        targets=json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list',timeout=3))
        for target in targets:
            if target['type']!='iframe' or 'extensionId=blueraddish.ucli-ide' not in target['url']:
                continue
            view=None
            try:
                view=View(target,kind)
                if view.evaluate('document.body.dataset.view')==kind:
                    return view
            except Exception as error:
                last=error
            if view:view.wire.close()
        time.sleep(.1)
    raise RuntimeError(f'No {kind} webview target: {last}')


def find_document(port,url):
    end=time.monotonic()+20
    while time.monotonic()<end:
        targets=json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list',timeout=3))
        for target in targets:
            if target['type']=='page' and target['url']==url:
                view=View(target,None)
                view.call('Runtime.runIfWaitingForDebugger',{})
                view.call('Page.bringToFront',{})
                return view
        time.sleep(.1)
    raise RuntimeError(f'Native browser did not open {url}')


def find_workbench(port):
    targets=json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list',timeout=3))
    target=next(t for t in targets if t['type']=='page' and t['url'].startswith('vscode-file:'))
    return View(target,None)


class WorkbenchPage(View):
    def screenshot(self,path,timeout=5000):
        result=self.call('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})
        Path(path).write_bytes(base64.b64decode(result['data']))
    def set_viewport_size(self,size):
        self.call('Emulation.setDeviceMetricsOverride',{**size,'deviceScaleFactor':1,'mobile':False})
    def emulate_media(self,reduced_motion):
        self.call('Emulation.setEmulatedMedia',{'features':[{'name':'prefers-reduced-motion','value':reduced_motion}]})


class EditorCDP:
    """Connect only to the main editor target; do not pause future browser views."""
    def __init__(self,port):
        targets=json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list',timeout=3))
        target=next(t for t in targets if t['type']=='page' and t['url'].startswith('vscode-file:'))
        self.page=WorkbenchPage(target,None)
        self.page.call('Page.bringToFront',{})
        self.url=target['url']
    def __enter__(self):return self
    def __exit__(self,*args):return False
    def close(self):
        try:self.page.call('Browser.close',{})
        finally:self.page.wire.close()
