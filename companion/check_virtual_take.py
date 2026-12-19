"""Opt-in Android 15 recorder journey. Called only by check_android.py on its own silent AVD."""
import hashlib
import io
import re
import subprocess
import time
import wave
from pathlib import Path


def exercise(device, package, component, verify, shell, wait_screen, proof, exported):
    if not __debug__ or package != 'dev.blueraddish.ucli.companion.recorder.dev':
        raise RuntimeError('Expected the disposable recorder package and enabled assertions')
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    permission_packages = {'com.google.android.permissioncontroller', 'com.android.permissioncontroller'}
    pickers = {'com.google.android.documentsui', 'com.android.documentsui'}
    lock_label = 'Continue this take on the lock screen'
    result = {}

    def checked(*args):
        if not verify():
            raise RuntimeError('Lost the disposable emulator')
        return shell(*args)

    def binary(*args):
        assert verify()
        return subprocess.run([*device, 'exec-out', *args], check=True, capture_output=True,
                              creationflags=flags, timeout=25).stdout

    def capture(name):
        data = binary('screencap', '-p')
        assert data.startswith(b'\x89PNG')
        (proof / (name+'.png')).write_bytes(data)

    def find(nodes, text, packages=None):
        matches = [n for n in nodes if n['package'] in (packages or {package})
                   and n['text'].casefold() == text.casefold()]
        assert len(matches) == 1, 'Expected one control '+text
        return matches[0]

    def tap(node):
        assert node['enabled'] == 'true' and node['clickable'] == 'true', 'Control unavailable'
        left, top, right, bottom = map(int, re.findall(r'\d+', node['bounds']))
        assert right > left and bottom > top
        checked('input', 'tap', str((left+right)//2), str((top+bottom)//2))
        time.sleep(.4)

    def click(label):
        tap(find(wait_screen(label), label))

    def permission(nodes, button):
        buttons = [n for n in nodes if n['package'] in permission_packages and
                   n['resource-id'].endswith(':id/permission_'+button+'_button')]
        assert len(buttons) == 1, 'Wrong system permission review'
        tap(buttons[0])

    def active(expected):
        deadline = time.monotonic()+8
        while True:
            service = checked('dumpsys', 'activity', 'services', package)
            keys = [s.strip() for s in checked('cmd', 'notification', 'list').splitlines()
                    if '|'+package+'|' in s]
            if not expected and 'RecorderService' not in service and not keys:
                return
            if expected and 'isForeground=true foregroundId=66 ' in service and len(keys)==1:
                assert 'channel=ucli.microphone.v1' in service and 'actions=1' in service
                assert re.fullmatch(r'0\|'+re.escape(package)+r'\|66\|null\|\d+', keys[0])
                record = checked('cmd', 'notification', 'get', "'"+keys[0]+"'")
                assert 'UCLI microphone active' in record and 'Stop to review this take' in record
                return
            if time.monotonic() > deadline:
                capture('unexpected-service')
                raise RuntimeError('Recording notification and service mismatch')
            time.sleep(.25)

    def confirm(locked=False, cancel=False):
        click('Start recording')
        nodes = wait_screen('Start recording?')
        detail = 'may continue while locked' if locked else 'stops when you lock'
        assert any(detail in n['text'] for n in nodes)
        active(False)
        tap(find(nodes, 'Cancel' if cancel else 'Record'))
        if not cancel:
            time.sleep(1.5)
            active(True)

    def sleep_and_wake(keep):
        checked('input','keyevent','KEYCODE_SLEEP')
        time.sleep(2)
        assert 'mWakefulness=Asleep' in checked('dumpsys','power')
        active(keep)
        checked('input','keyevent','KEYCODE_WAKEUP')
        checked('wm','dismiss-keyguard')
        time.sleep(.8)
        active(keep)

    def review():
        nodes = wait_screen('Review take')
        find(nodes,'Play take')
        assert find(nodes,lock_label)['checked']=='false'
        timer = next(n['text'] for n in nodes if re.fullmatch(r'\d\d:\d\d',n['text']))
        assert timer != '00:00'
        active(False)
        return nodes

    def discard(nodes):
        tap(find(nodes,'Discard take'))
        tap(find(wait_screen('Discard this take?'),'Discard'))
        idle=wait_screen('Take discarded')
        find(idle,'Microphone off')
        find(idle,'00:00')
        active(False)

    def export(nodes):
        tap(find(nodes,'Export WAV'))
        dialog=wait_screen('Save a local WAV?')
        size=int(next(re.search(r'(\d+) bytes',n['text'])[1] for n in dialog if ' bytes' in n['text']))
        tap(find(dialog,'Choose file'))
        picker=wait_screen('Downloads')
        assert any(n['package'] in pickers and n['text']=='Downloads' for n in picker)
        file=next(n['text'] for n in picker if n['package'] in pickers and
                  re.fullmatch(r'UCLI-\d{13}\.wav',n['text']))
        tap(find(picker,'Save',pickers))
        wait_screen('WAV written')
        data=binary('cat','/sdcard/Download/'+file)
        assert len(data)==size and 32044 <= size <= 9600044
        with wave.open(io.BytesIO(data),'rb') as wav:
            assert (wav.getframerate(),wav.getnchannels(),wav.getsampwidth())==(16000,1,2)
            assert wav.getnframes()*2+44==size
        importer=Path(__file__).resolve().parents[1]/'ide/extension/voice-core.js'
        subprocess.run(['node','-e', """
            const raw=require('node:fs').readFileSync(0);
            const normalized=require(process.argv[1]).normalizeWav(raw);
            require('node:assert/strict').deepEqual(normalized,raw);
        """, str(importer)], input=data,check=True,creationflags=flags)
        result.update(picker_bytes=size,windows_import=True)
        exported.update(name=file,size=size,digest=hashlib.sha256(data).hexdigest())
        discard(review())
        assert hashlib.sha256(binary('cat','/sdcard/Download/'+file)).digest()==hashlib.sha256(data).digest()

    initial=wait_screen('Microphone off')
    assert any('No Bluetooth input reported' in n['text'] for n in initial)
    capture('idle')
    tap(find(initial,'Start recording'))
    permission(wait_screen('to record audio?'),'deny')
    permission(wait_screen('to send you notifications?'),'allow')
    denied=wait_screen('Microphone access is off')
    find(denied,'Microphone off')
    assert 'android.permission.RECORD_AUDIO: granted=true' not in checked('dumpsys','package',package)
    active(False)
    capture('denied')
    assert not any('Notifications are off' in n['text'] for n in denied)
    tap(find(denied,'Open Android settings'))
    info=wait_screen('App info')
    assert any(n['package']=='com.android.settings' and 'UCLI Recorder Dev' in n['text'] for n in info)
    checked('input','keyevent','KEYCODE_BACK')
    denied=wait_screen('Microphone access is off')
    active(False)
    result['settings_return']=True
    tap(find(denied,'Start recording'))
    permission(wait_screen('to record audio?'),'allow_foreground_only')
    ready=wait_screen('Tap Start recording to confirm')
    find(ready,'Microphone off')
    active(False)
    tap(find(ready,lock_label))
    confirm(locked=True,cancel=True)
    assert find(wait_screen('Microphone off'),lock_label)['checked']=='false'
    active(False)
    result.update(denied_idle=True,granted_idle=True,cancel_resets_lock=True)
    print('PASS Android denied, allowed and cancelled without starting capture',flush=True)

    confirm()
    capture('foreground')
    sleep_and_wake(False)
    nodes=review()
    capture('review')
    export(nodes)
    result.update(default_lock_stop=True,discard_preserves_export=True)
    print('PASS Stop on lock, review, system WAV export, Windows import and discard',flush=True)

    click(lock_label)
    confirm(locked=True)
    for _ in range(3):
        sleep_and_wake(True)
    result['wake_cycles']=3
    capture('unlocked')
    checked('input','keyevent','KEYCODE_HOME')
    time.sleep(1)
    active(False)
    assert 'Status: ok' in checked('am','start','-W','-n',component)
    nodes=review()
    discard(nodes)
    result.update(continued_while_asleep=True,home_interrupt=True,notice=True)
    print('PASS Single-take lock consent, notification, foreground exit and review',flush=True)
    return result
