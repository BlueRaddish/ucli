"""Install the dev package only on a newly created headless Android test device."""
import argparse, json, os, re, socket, subprocess, tempfile, time, uuid
from pathlib import Path
from xml.etree import ElementTree

sdk=Path(os.environ.get('ANDROID_HOME') or os.environ['ANDROID_SDK_ROOT'])
out=Path(__file__).resolve().parents[1]/'.build/companion'
adb=sdk/'platform-tools/adb.exe'
emulator=sdk/'emulator/emulator.exe'
creator=sdk/'cmdline-tools/latest/bin/avdmanager.bat'
flags=getattr(subprocess,'CREATE_NO_WINDOW',0)

def port_pair():
    for n in range(5660,5610,-2):
        with socket.socket() as a,socket.socket() as b:
            try:
                a.bind(('127.0.0.1',n))
                b.bind(('127.0.0.1',n+1))
            except OSError:continue
            return n
    raise RuntimeError('No available emulator port pair')

def check_pair(proof, device, run, shell, wait_screen, verify, screen, wav):
    """Exercise the APK and the production worker without using any existing profile."""
    storage = proof / 'worker'
    storage.mkdir()
    instance, lease = 'project-' + uuid.uuid4().hex[:24], str(uuid.uuid4())

    def read(file):
        end = time.monotonic() + 10
        while not file.is_file():
            if time.monotonic() > end:
                raise RuntimeError('Worker unavailable')
            time.sleep(.1)
        return json.loads(file.read_text(encoding='utf8'))

    def admin(action, **args):
        token = str(uuid.uuid4())
        tmp = storage / (token + '.tmp')
        tmp.write_text(json.dumps(dict(token=token, id=instance, lease=lease, command=dict(action=action, **args),
                                       deadline=int(time.time()*1000)+8000)), encoding='utf8')
        tmp.replace(tmp.with_suffix('.request'))
        reply = tmp.with_suffix('.reply')
        result = read(reply)
        reply.unlink()
        if 'error' in result:
            raise RuntimeError('Worker rejected ' + action)
        return result['value']

    def tap(node):
        x1,y1,x2,y2 = map(int, re.findall(r'\d+',node['bounds']))
        shell('input','tap',str((x1+x2)//2),str((y1+y2)//2))

    def fill(node, text):
        assert re.fullmatch('[a-zA-Z0-9]+',text)
        tap(node)
        time.sleep(.6)
        run(*device, 'shell', input=('input text '+text+'\n').encode())
        time.sleep(.5)
        if 'mInputShown=true' in run(*device,'shell','dumpsys','input_method',check=False):
            shell('input','keyevent','KEYCODE_BACK')
        time.sleep(.5)

    def fields(nodes):
        return [node for node in nodes if node['class']=='android.widget.EditText']

    def click(label):
        nodes = wait_screen(label)
        tap(next(n for n in nodes if n['text']==label))

    def check_wav(device_id):
        import hashlib
        import wave
        if not verify():
            raise RuntimeError('Device identity changed')
        source = proof / 'UCLI-Sample.wav'
        with wave.open(str(source), 'wb') as audio:
            audio.setparams((1, 2, 16000, 0, 'NONE', ''))
            audio.writeframes(b'\x10\x00\xf0\xff' * 2000)
        target = '/sdcard/Download/' + source.name
        run(*device, 'push', source, target)
        shell('am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file://' + target)
        offer = admin('offerTake', deviceId=device_id)
        click('Sync now')
        click('Choose exported WAV')
        # New disposable profiles start in Recent or Downloads. Target only
        # the generated file inside DocumentsUI. Never inspect an existing AVD.
        opened = False
        for attempt in range(8):
            nodes = [n for n in screen() if n['package'].endswith('.documentsui')]
            selected = next((n for n in nodes if n['text'] in [source.name, source.stem]), None)
            if selected:
                tap(selected)
                break
            if not opened and attempt >= 1:
                menu = next((n for n in nodes if n['content-desc'] in [
                    'Show roots', 'Show navigation drawer', 'Open navigation drawer']), None)
                if menu:
                    tap(menu)
                    opened = True
                    continue
            if opened:
                folder = next((n for n in nodes if n['text'] == 'Downloads'), None)
                if folder:
                    tap(folder)
            time.sleep(.5)
        else:
            print('Picker controls', [n.get('content-desc') or n.get('text') for n in nodes][:20])
            raise RuntimeError('Fixture unavailable in disposable document picker')
        nodes = wait_screen('0.25 seconds')
        assert any(str(source.stat().st_size)+' bytes' in n['text'] for n in nodes)
        assert admin('status')['take']['state'] == 'open'
        click('Send once')
        wait_screen('Recording received')
        receipt = admin('status')['take']
        assert receipt['id'] == offer['id'] and receipt['deviceId'] == device_id and receipt['state'] == 'ready'
        assert receipt['bytes'] == source.stat().st_size
        assert receipt['digest'] == hashlib.sha256(source.read_bytes()).hexdigest()
        admin('cancelTake', id=offer['id'])
        print('PASS Android document picker, WAV review and exact synthetic receipt', flush=True)

    script="""const w=require('./ide/extension/devices-worker');
        const [dir,id,lease]=process.argv.slice(1);
        w.configure(dir,id,'Atlas notes').then(()=>w.run(dir,id,lease));"""
    service = subprocess.Popen(['node','-e',script,storage,instance,lease], cwd=out.parents[1], creationflags=flags)
    forward = None
    try:
        port = str(read(storage/'worker.json')['port'])
        if not verify():
            raise RuntimeError('Device identity changed')
        run(*device,'reverse','--no-rebind','tcp:'+port,'tcp:'+port)
        forward = 'tcp:'+port
        fill(fields(wait_screen('Local port'))[0],port)
        click('Connect')
        nodes = wait_screen('Request access')
        print('Dashboard loaded',flush=True)
        fill(fields(nodes)[0],'Atlas')
        invite = admin('invite')
        fill(fields(wait_screen('Request access'))[1],invite['pin'])
        click('Request access')
        nodes = wait_screen('Match these characters')
        pending = admin('status')['waiting']
        assert any(n['text']==pending['check'] for n in nodes)
        admin('approve',id=pending['id'])
        wait_screen('Atlas notes')
        print('Pairing approved',flush=True)
        admin('publish',title='Review keyboard behavior',body='Ready for review')
        click('Sync now')
        wait_screen('Review keyboard behavior')
        click('Mark read')
        wait_screen('0 unread')
        if wav:check_wav(pending['id'])
        admin('revoke',id=pending['id'])
        assert not admin('status')['devices']
        # A scheduled refresh can already have removed the dashboard. Wait for
        # the actual revocation result instead of clicking a disappearing button.
        nodes = wait_screen('Request access')
        assert any('Disconnected' in n['text'] for n in nodes)
        assert not any('Sync now' in n['text'] for n in nodes)
        assert not any('Review keyboard' in n['text'] for n in nodes)
        print('Sync, read and revocation passed',flush=True)
    finally:
        try:
            if forward and verify():
                run(*device,'reverse','--remove',forward,check=False)
            if service.poll() is None:
                admin('stop')
                service.wait(timeout=8)
        finally:
            if service.poll() is None:
                service.kill()
                service.wait()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    variant=parser.add_mutually_exclusive_group()
    variant.add_argument('--paired', action='store_true')
    variant.add_argument('--recorder', action='store_true', help='Idle launch only, no microphone or permission grants')
    parser.add_argument('--wav', action='store_true', help='With --paired, send one synthetic WAV from the disposable document picker')
    args=parser.parse_args()
    if args.wav and not args.paired:parser.error('--wav requires --paired')
    paired,recorder=args.paired,args.recorder
    suffix='recorder' if recorder else 'paired' if paired else ''
    apk=out/('ucli-companion'+('-'+suffix if suffix else '')+'-dev.apk')
    package='dev.blueraddish.ucli.companion'+('.'+suffix if suffix else '')+'.dev'
    activity='RecorderActivity' if recorder else 'DevicesActivity' if paired else 'HandoffActivity'
    component=package+'/dev.blueraddish.ucli.companion.'+activity
    if not __debug__:raise RuntimeError('Test requires Python assertions')

    if not apk.is_file():raise RuntimeError('Build the development APK first')
    name='UCLI'+uuid.uuid4().hex[:12]
    proof=out/name
    proof.mkdir()
    port=port_pair()
    serial='emulator-'+str(port)
    device=[adb,'-s',serial]
    def run(*args,check=True,timeout=40,**kwargs):
        return subprocess.run(list(map(str,args)),creationflags=flags,capture_output=True,
                              check=check,timeout=timeout,**kwargs).stdout.decode('utf8','replace').strip()
    def shell(*args):
        return run(*device,'shell',*args)
    def verify():
        answer=run(*device,'emu','avd','name',check=False,timeout=10)
        return answer.splitlines()[:1]==[name]
    def screen():
        data=shell('uiautomator','dump','/sdcard/ui.xml')
        if 'dumped' not in data:raise RuntimeError('Screen unavailable')
        xml=shell('cat','/sdcard/ui.xml')
        root=ElementTree.fromstring(xml)
        return [node.attrib for node in root.iter('node')]
    def wait_screen(label):
        for _ in range(8):
            try:
                nodes=screen()
                if any(label.lower() in n.get('text','').lower() for n in nodes):return nodes
            except (RuntimeError,ElementTree.ParseError,subprocess.CalledProcessError):pass
            time.sleep(1)
        if 'nodes' in locals():
            safe = ['Request access','Close session','Awaiting approval','Pairing failed','Connect','Device name','Atlas','Atlas notes','Sync now','Review keyboard behavior','Disconnected','Mark read','0 unread','1 unread','10-digit pairing code','Choose exported WAV','Review this recording','Send once','Choose a WAV','unconfirmed','Recording received']
            print('Current controls', [key for key in safe if any(key in n.get('text','') for n in nodes)])
        if recorder and verify():
            (proof/'idle-diagnostic.txt').write_text(shell('dumpsys','activity','top')[:30000],encoding='utf8')
        raise RuntimeError('Missing expected control '+label)
    with tempfile.TemporaryDirectory(dir=out) as home:
        env=os.environ.copy()
        env.update(ANDROID_AVD_HOME=home,ANDROID_USER_HOME=home,ANDROID_EMULATOR_HOME=home,
                   ANDROID_SDK_ROOT=str(sdk),ANDROID_HOME=str(sdk))
        env.pop('ANDROID_SDK_HOME',None)
        run(creator,'create','avd','-n',name,'-k','system-images;android-35;google_apis;x86_64',
            '--path',str(Path(home)/(name+'.avd')),input=b'no\n',env=env,timeout=80)
        config=Path(home)/(name+'.avd')/'config.ini'
        if not config.is_file():raise RuntimeError('Device outside disposable profile')
        with config.open('a') as f:f.write('\nhw.keyboard=yes\nhw.audioInput=no\nhw.audioOutput=no\n')
        with (proof/'emulator.log').open('w') as log:
            proc=subprocess.Popen([emulator,'-avd',name,'-port',str(port),'-no-window','-no-audio',
                '-no-snapshot','-no-metrics','-no-sim','-no-boot-anim','-no-passive-gps','-no-location-ui',
                '-camera-back','none','-camera-front','none','-gpu','swiftshader_indirect','-memory','2048',
                '-cores','2','-dns-server','127.0.0.1'],stdout=log,stderr=log,env=env,creationflags=flags)
            try:
                print('Booting',name,flush=True)
                end=time.monotonic()+200
                while time.monotonic()<end:
                    if proc.poll() is not None:raise RuntimeError('Emulator exited, see '+str(proof))
                    if run(*device,'get-state',check=False)=='device' and verify() and shell('getprop','sys.boot_completed')=='1':break
                    time.sleep(2)
                else:raise RuntimeError('Disposable emulator did not finish booting')
                assert verify()
                shell('svc','wifi','disable')
                shell('settings','put','secure','show_ime_with_hard_keyboard','0')
                shell('input','keyevent','KEYCODE_WAKEUP')
                shell('wm','dismiss-keyguard')
                print('Installing synthetic device package',flush=True)
                assert 'Success' in run(*device,'install',apk,timeout=100)
                for attempt in range(2):
                    assert verify()
                    assert 'Status: ok' in shell('am','start','-W','-n',component)
                    label='Microphone off' if recorder else 'Open handoff file'
                    nodes=wait_screen(label)
                    assert any(n.get('package')==package for n in nodes)
                    assert sum(label.lower() in n['text'].lower() for n in nodes)==1
                    if recorder:
                        assert 'android.permission.RECORD_AUDIO: granted=true' not in shell('dumpsys','package',package)
                        assert 'RecorderService' not in shell('dumpsys','activity','services',package)
                    if paired and attempt==0:check_pair(Path(home),device,run,shell,wait_screen,verify,screen,args.wav)
                    shell('am','force-stop',package)
                (proof/'receipt.json').write_text(json.dumps({'sdk':shell('getprop','ro.build.version.sdk'),
                    'package':package,'paired_sync_and_revoke':paired,'install':True,'cold_launches':2,'open_control':not recorder,'recorder_idle':recorder,'wav_transfer':args.wav,
                    'apk_sha256':__import__('hashlib').sha256(apk.read_bytes()).hexdigest()},indent=2))
                print('PASS device install and two cold launches',proof,flush=True)
            finally:
                if proc.poll() is None:
                    if verify():run(*device,'emu','kill',check=False,timeout=15)
                    try:proc.wait(timeout=40)
                    except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=15)

if __name__=='__main__':main()
