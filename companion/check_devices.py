"""Disposable mobile route via a private loopback worker."""
import subprocess, tempfile, json, time, uuid
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
root=Path(__file__).resolve().parents[1]
OUT=root/'.build/companion'/('devices-'+uuid.uuid4().hex[:12])
OUT.mkdir(parents=True)
if not __debug__:raise RuntimeError('Test requires Python assertions')
instance='project-'+uuid.uuid4().hex[:24]
lease=str(uuid.uuid4())
def wait_for(file):
    end=time.monotonic()+9
    while not file.exists():
        if time.monotonic()>end: raise TimeoutError(file.name)
        time.sleep(.1)
    return json.loads(file.read_text(encoding='utf8'))
def admin(action,**kw):
    token=str(uuid.uuid4())
    file=storage/(token+'.request')
    reply=storage/(token+'.reply')
    tmp=file.with_suffix('.tmp')
    tmp.write_text(json.dumps(dict(token=token,id=instance,lease=lease,command=dict(action=action,**kw),deadline=int(time.time()*1000)+7500)),encoding='utf8')
    tmp.replace(file)
    obj=wait_for(reply)
    reply.unlink()
    assert 'error' not in obj,obj.get('error')
    return obj['value']
def desktop(page):
    return page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
def audio_check(page,context,device):
    import hashlib, io, wave

    wav=page.locator('#wav')
    pick=page.locator('#wavPick')
    review=page.locator('#wavReview')
    attempts=[]
    page.on('request',lambda req:attempts.append(1) if req.headers.get('content-type')=='audio/wav' else None)
    expect(wav).to_be_hidden()

    def sample(frames):
        output=io.BytesIO()
        with wave.open(output,'wb') as sound:
            sound.setparams((1,2,16000,0,'NONE',''))
            sound.writeframes(b'\x10\x00\xf0\xff'*(frames//2))
        return output.getvalue()

    def invite():
        offer=admin('offerTake',deviceId=device)
        page.click('#refresh')
        expect(pick).to_be_visible()
        assert offer['state']=='open'
        return offer['id']

    def choose(data):
        with page.expect_file_chooser() as chooser:
            pick.click()
        chooser.value.set_files({'name':'private.wav','mimeType':'audio/wav','buffer':data})

    first=invite()
    data=sample(4000)
    damaged=bytearray(data)
    damaged[24:28]=(48000).to_bytes(4,'little')
    choose(bytes(damaged))
    expect(wav).to_contain_text('Choose a WAV exported')
    expect(review).to_be_hidden()
    choose(data)
    expect(review).to_contain_text('0.25 seconds')
    expect(review).to_contain_text('8044 bytes')
    page.click('#wavCancel')
    expect(review).to_be_hidden()
    expect(wav).to_contain_text('Nothing sent')
    assert not attempts and admin('status')['take']['state']=='open'
    choose(data)
    expect(review).to_be_visible()
    page.evaluate('document.getElementById("wavSend").click()')
    assert not attempts
    admin('cancelTake',id=first)
    page.click('#refresh')
    expect(wav).to_be_hidden()
    assert not page.locator('#wav input').count()

    second=invite()
    choose(data)
    expect(review).to_be_visible()
    context.set_offline(True)
    page.click('#wavSend')
    expect(wav).to_contain_text('Delivery unconfirmed')
    before=len(attempts)
    context.set_offline(False)
    page.click('#refresh')
    expect(page.locator('#connection')).to_have_text('Connected')
    expect(pick).to_be_hidden()
    expect(review).to_be_hidden()
    expect(page.locator('#outbox')).to_be_hidden()
    assert admin('status')['take']['state']=='open' and len(attempts)==before
    admin('cancelTake',id=second)
    page.click('#refresh')
    expect(wav).to_be_hidden()

    third=invite()
    data=sample(4800000)
    choose(data)
    expect(review).to_contain_text('300.00 seconds')
    expect(review).to_contain_text('9600044 bytes')
    assert desktop(page) and 'private.wav' not in wav.inner_text()
    page.screenshot(path=OUT/'wav-review-dark.png',full_page=True)
    page.click('#wavSend')
    expect(wav).to_contain_text('Recording received')
    status=admin('status')
    assert len(attempts)==before+1 and status['take']['id']==third
    assert status['take']['state']=='ready' and status['take']['bytes']==len(data)
    assert status['take']['digest']==hashlib.sha256(data).hexdigest()
    assert 'take' not in wait_for(storage/'data.json')
    expect(review).to_be_hidden()
    page.click('#refresh')
    expect(pick).to_be_hidden()
    assert len(attempts)==before+1
    print('PASS WAV validation, cancel, desktop withdrawal, offline no retry, trusted send and full five-minute receipt')

with tempfile.TemporaryDirectory(dir=OUT) as folder:
    storage=Path(folder)
    script="const w=require('./ide/extension/devices-worker'); const [root,id,lease]=process.argv.slice(1); w.configure(root,id,'Atlas · Field notes').then(()=>w.run(root,id,lease));"
    service=subprocess.Popen(['node','-e',script,folder,instance,lease],cwd=root,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    page=None
    try:
        beat=wait_for(storage/'worker.json')
        url='http://127.0.0.1:'+str(beat['port'])+'/'
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=['--disable-background-networking','--disable-sync','--no-first-run'])
            context=browser.new_context(color_scheme='light',viewport={'width':390,'height':844})
            context.route('**/*',lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
            page=context.new_page()
            expect.set_options(timeout=12000)
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            try:
                page.goto(url)
                page.screenshot(path=OUT/'pair-light.png',full_page=True)
                assert desktop(page)
                invite=admin('invite')
                page.fill('#label','Review phone')
                page.fill('#code',invite['pin'])
                page.click('#pair button')
                expect(page.locator('#fingerprint')).to_be_visible()
                pending=admin('status')['waiting']
                assert page.locator('#fingerprint').inner_text()==pending['check']
                admin('approve',id=pending['id'])
                expect(page.locator('#project')).to_have_text('Atlas · Field notes')
                page.click('#alerts')
                expect(page.locator('#alerts')).to_have_text('Mute alerts')
                first=admin('publish',title='Review keyboard behavior',body='The worktree is ready for review.\nCheck Esc and Enter before merging.')
                second=admin('publish',title='Build succeeded',body='143 checks passed. <img src=x onerror=alert(1)>')
                page.click('#refresh')
                expect(page.locator('#entries article')).to_have_count(2)
                expect(page.locator('#notice')).to_contain_text('2 new updates')
                assert not page.locator('#entries img').count()
                assert desktop(page)
                page.screenshot(path=OUT/'inbox-light.png',full_page=True)
                page.locator('#entries article').nth(0).get_by_text('Mark read').click()
                expect(page.locator('#heading')).to_have_text('1 unread')
                page.locator('#entries article').nth(1).get_by_text('Reply').click()
                page.fill('#text','Enter closes only the selected alert.')
                page.screenshot(path=OUT/'reply-light.png')
                context.set_offline(True)
                page.locator('button[type=submit]').last.click()
                expect(page.locator('#problem')).to_contain_text('No receipt')
                assert not admin('status')['requests']
                context.set_offline(False)
                page.click('#retry')
                expect(page.locator('#outbox')).to_be_hidden()
                view=admin('status')
                assert len(view['requests'])==1 and view['requests'][0]['target']==first['id']
                page.click('#jobsTab')
                page.click('#request')
                page.fill('#text','Check the review queue')
                page.fill('#time',time.strftime('%Y-%m-%dT%H:%M',time.localtime(time.time()+7200)))
                page.locator('button[type=submit]').last.click()
                expect(page.locator('#outbox')).to_be_hidden()
                view=admin('status')
                assert len(view['requests'])==2 and not view['jobs']
                admin('accept',id=view['requests'][0]['id'])
                page.click('#refresh')
                expect(page.locator('#schedules')).to_contain_text('Check the review queue')
                for operation in ['pause','resume']:
                    page.once('dialog',lambda dialog:dialog.accept())
                    page.get_by_text('Request '+operation,exact=True).click()
                    expect(page.locator('#schedules')).to_contain_text('Change waiting for editor review')
                    status=admin('status')
                    row=status['requests'][0]
                    assert row['operation']==operation and row['target']==status['jobs'][0]['id']
                    assert status['jobs'][0]['paused']==(operation=='resume')
                    admin('accept',id=row['id'])
                    page.click('#refresh')
                    expect(page.locator('#schedules')).to_contain_text('Request '+('resume' if operation=='pause' else 'pause'))
                    assert admin('status')['jobs'][0]['paused']==(operation=='pause')
                page.emulate_media(color_scheme='dark')
                page.set_viewport_size({'width':320,'height':650})
                assert desktop(page)
                page.screenshot(path=OUT/'jobs-dark.png',full_page=True)
                page.click('#inboxTab')
                assert desktop(page)
                page.screenshot(path=OUT/'inbox-dark.png',full_page=True)
                audio_check(page,context,pending['id'])
                page.set_viewport_size({'width':1100,'height':840})
                page.click('#logTab')
                page.screenshot(path=OUT/'requests-wide.png',full_page=True)
                admin('revoke',id=pending['id'])
                page.click('#refresh')
                expect(page.locator('#connect')).to_be_visible()
                assert not page.locator('#entries article').count()
                expect(page.locator('#wav')).to_be_hidden()
                assert not admin('status').get('take')
                assert not errors,errors
                print(OUT)
                print('PASS: Chromium pairing, exact approval, literal text, shared read state, offline retry, scoped reply, reminder approval, reviewed pause/resume, narrow dark and wide layouts, revocation. No JS errors.')
            except Exception:
                print(errors)
                page.screenshot(path=OUT/'failure.png',full_page=True)
                raise
            finally: browser.close()
    finally:
        try: admin('stop');service.wait(timeout=6)
        except Exception:
            if service.poll() is None: service.kill();service.wait()
            raise
