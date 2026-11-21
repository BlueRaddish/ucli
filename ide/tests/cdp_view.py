"""CDP access to Electron's isolated webview target, without host desktop input."""
import json
import time
import urllib.request
import websocket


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
        selector={'button':'button','heading':'h1,h2,h3,h4'}[role]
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
    def click(self):self.view.evaluate('(()=>{const e='+self.expression+'[0];if(!e)throw Error("Missing click target");e.click();return true})()')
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
