"""Install the dev package only on a newly created headless Android test device."""
import argparse, hashlib, json, os, re, socket, subprocess, tempfile, time, uuid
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

def checked_apk(apk, package, code, run, recorder=False):
    """Check package, requested permissions and the signing certificate before boot."""
    if not apk.is_file():
        raise RuntimeError('Missing development APK: ' + str(apk))
    tools = sdk/'build-tools/36.0.0'
    badging = run(tools/'aapt2.exe', 'dump', 'badging', apk)
    assert f"package: name='{package}' versionCode='{code}' " in badging, 'Wrong APK identity or version'
    expected = {'android.permission.INTERNET'}
    if recorder:
        expected = {'android.permission.'+item for item in (
            'RECORD_AUDIO','FOREGROUND_SERVICE','POST_NOTIFICATIONS','FOREGROUND_SERVICE_MICROPHONE')}
    elif code == 2:
        expected.add('android.permission.POST_NOTIFICATIONS')
    assert set(re.findall(r"^uses-permission\S*: name='([^']+)'", badging, re.M)) == expected, 'Unexpected APK permissions'
    certs = run('java', '-jar', tools/'lib/apksigner.jar', 'verify', '--print-certs', apk)
    fingerprints = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})\s*$', certs, re.M)
    assert len(fingerprints) == 1, 'Expected one verified APK signer'
    return fingerprints[0]

def installed(shell, package, version):
    data = shell('dumpsys', 'package', package)
    assert re.search(r'\bversionCode='+str(version)+r'\b', data), 'Installed version mismatch'
    result = shell('cmd', 'package', 'list', 'packages', '-U', '--user', '0', package)
    uid = re.search(r'^package:'+re.escape(package)+r'\s+uid:(\d+)\s*$', result, re.M)
    assert uid, 'Missing app UID'
    return uid.group(1)

def notification_stamp(record):
    """Only accept the public count. Return Android's timestamp, never save the raw dump."""
    assert 'ucli.devices.count.v1' in record, 'Unexpected Android notification channel'
    assert re.search(r'^\s*android\.title=\w+ \(UCLI Devices\)\s*$', record, re.M), 'Unexpected alert title'
    assert re.search(r'^\s*android\.text=\w+ \(1 new update\.\)\s*$', record, re.M), 'Expected exactly one new update'
    assert not any(value in record for value in ['Atlas', 'Synthetic', 'private fixture', 'Review keyboard']), 'Inbox text leaked'
    for field in ['mSound','mVibration']:
        assert re.search(r'^\s*'+field+r'=\s*null\s*$', record, re.M), 'Expected silent '+field
    timestamp = re.search(r'\bmUpdateTimeMs=(\d+)\b', record)
    assert timestamp and int(timestamp[1])>0, 'Missing Android notification timestamp'
    return int(timestamp[1])

def check_pair(proof, device, run, shell, wait_screen, verify, screen, wav, alerts, package, exported=None):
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
        if exported:
            # Use the exact copy saved by Recorder's Android document picker.
            source=Path(exported['name'])
            assert re.fullmatch(r'UCLI-\d{13}\.wav',source.name)
            size,digest=exported['size'],exported['digest']
            target='/sdcard/Download/'+source.name
        else:
            source = proof / 'UCLI-Sample.wav'
            with wave.open(str(source), 'wb') as audio:
                audio.setparams((1, 2, 16000, 0, 'NONE', ''))
                audio.writeframes(b'\x10\x00\xf0\xff' * 2000)
            size,digest=source.stat().st_size,hashlib.sha256(source.read_bytes()).hexdigest()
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
        duration=run('node','-p','('+str(size-44)+'/32000).toFixed(2)')
        if not exported:
            assert duration=='0.25'
        nodes = wait_screen(duration+' seconds')
        assert any(str(size)+' bytes' in n['text'] and '16 kHz mono' in n['text'] for n in nodes)
        assert admin('status')['take']['state'] == 'open'
        click('Send once')
        wait_screen('Recording received')
        receipt = admin('status')['take']
        assert receipt['id'] == offer['id'] and receipt['deviceId'] == device_id and receipt['state'] == 'ready'
        assert receipt['bytes'] == size and receipt['digest'] == digest
        if exported:
            transfer=admin('collectTake',id=offer['id'],deviceId=device_id,digest=digest)
            # Pass the transient pipe receipt via stdin. No recording or pipe details in the log.
            verified=run('node','-e',"""
                const {receiveTake}=require('./ide/extension/devices-worker');
                const {normalizeWav}=require('./ide/extension/voice-core');
                const {transfer,take}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
                receiveTake(transfer,take).then(wav=>{
                    const verified=normalizeWav(wav);
                    require('node:assert/strict').deepEqual(verified,wav);
                    console.log('verified '+verified.length);
                }).catch(()=>{process.exitCode=1;});
            """,cwd=out.parents[1],input=json.dumps(dict(transfer=transfer,take=receipt)).encode())
            assert verified=='verified '+str(size)
            assert not admin('status').get('take')
            print('PASS Recorder export reached the Windows Voice importer through the approved device session',flush=True)
        else:
            admin('cancelTake', id=offer['id'])
        print('PASS Android document picker, WAV review and exact synthetic receipt', flush=True)

    def notification(present):
        # Android 15's notification shell reports only active keys. Read a
        # single validated key belonging to our sandboxed development package.
        end = time.monotonic()+10
        while True:
            if not verify():
                raise RuntimeError('Disposable emulator identity changed')
            listing = shell('cmd','notification','list')
            assert 'Unknown command' not in listing and 'Exception' not in listing
            keys = [line.strip() for line in listing.splitlines() if '|'+package+'|' in line]
            assert len(keys)<=1, 'Multiple paired alerts are active'
            if bool(keys)==present:
                if not keys:
                    return None
                key = keys[0]
                assert re.fullmatch(r'0\|'+re.escape(package)+r'\|83\|null\|\d+', key), 'Unexpected paired notification ID'
                return notification_stamp(shell('cmd','notification','get',"'"+key+"'"))
            if time.monotonic()>=end:
                raise RuntimeError('Android did not '+('post' if present else 'clear')+' the paired alert')
            time.sleep(.25)

    def alert_permission():
        data = shell('dumpsys','package',package)
        permission = 'android.permission.POST_NOTIFICATIONS'
        assert permission in data, 'Package did not request notification access'
        return permission+': granted=true' in data

    def grant_alerts():
        # Never use a blanket permission grant. Only the notification dialog
        # for this APK, after the explicit dashboard action, is eligible.
        assert verify() and not alert_permission()
        notification(False)
        click('Enable alerts')
        for _ in range(8):
            try:
                nodes = [n for n in screen() if n['package'] in (
                    'com.google.android.permissioncontroller','com.android.permissioncontroller')]
            except (RuntimeError,ElementTree.ParseError,subprocess.CalledProcessError):
                nodes = []
            allow = [n for n in nodes if n.get('resource-id','').endswith(':id/permission_allow_button')]
            prompt = ' '.join(n['text'] for n in nodes).lower()
            if len(allow)==1 and 'ucli devices' in prompt and 'notification' in prompt:
                assert verify()
                tap(allow[0])
                break
            time.sleep(.3)
        else:
            raise RuntimeError('Missing explicit Android notification permission dialog')
        wait_screen('Alerts enabled while this page is open')
        assert alert_permission()
        notification(False)

    def check_alerts(device_id):
        nonlocal forward
        # Clear the WAV picker panel after its successful independent test.
        if wav:
            click('Sync now')
        grant_alerts()
        print('PASS explicit Android notification permission',flush=True)

        def row(entry):
            return next(e for e in admin('status')['entries'] if e['id']==entry['id'])

        def contact():
            return next(d['last'] for d in admin('status')['devices'] if d['id']==device_id)

        def sync():
            before = contact()
            click('Sync now')
            end = time.monotonic()+14
            while contact()<=before:
                if time.monotonic()>end:
                    raise RuntimeError('Expected a new sync on the same paired tab')
                time.sleep(.2)

        # Keep the worker and grant alive. The private emulator forward is
        # removed and restored so recovery must use the original in-memory tab.
        now = time.time()
        def clock(offset):
            return time.strftime('%H:%M',time.localtime(now+offset))
        admin('quiet',value={'start':clock(-1800),'end':clock(1800)})
        assert verify() and forward
        address = forward
        run(*device,'reverse','--remove',address)
        forward = None
        click('Sync now')
        wait_screen('Offline')
        quiet = admin('publish',title='Synthetic quiet update',body='private fixture A')
        assert 'alertAt' not in row(quiet)
        notification(False)
        assert verify()
        run(*device,'reverse','--no-rebind',address,address)
        forward = address
        sync()
        wait_screen('Quiet hours')
        wait_screen('1 unread')
        assert 'alertAt' not in row(quiet)
        notification(False)
        print('PASS offline recovery on original grant and quiet-hour suppression',flush=True)

        admin('quiet',value=None)
        sync()
        stamp = notification(True)
        claimed = row(quiet)['alertAt']
        sync()
        wait_screen('1 unread')
        assert notification(True)==stamp, 'Notification reposted on repeated sync'
        assert row(quiet)['alertAt']==claimed
        print('PASS one silent count-only alert and stable Android update time after sync',flush=True)

        click('Mute alerts')
        wait_screen('Alerts muted')
        notification(False)
        muted = admin('publish',title='Synthetic muted update',body='private fixture B')
        sync()
        wait_screen('2 unread')
        assert 'alertAt' not in row(muted)
        notification(False)
        click('Enable alerts')
        wait_screen('Alerts enabled while this page is open')
        fresh = admin('publish',title='Synthetic fresh update',body='private fixture C')
        sync()
        assert notification(True)>stamp
        assert 'alertAt' in row(fresh) and 'alertAt' not in row(muted)
        print('PASS mute cleared the alert and re-enabling skipped the muted backlog',flush=True)
        return {'explicit_grant':True,'quiet_hold':True,'offline_recovery':True,
                'silent_count_only':True,'stable_after_sync':True,'muted_backlog_suppressed':True}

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
        result=check_alerts(pending['id']) if alerts else None
        admin('revoke',id=pending['id'])
        assert not admin('status')['devices']
        # A scheduled refresh can already have removed the dashboard. Wait for
        # the actual revocation result instead of clicking a disappearing button.
        nodes = wait_screen('Request access')
        assert any('Disconnected' in n['text'] for n in nodes)
        assert not any('Sync now' in n['text'] for n in nodes)
        assert not any('Review keyboard' in n['text'] for n in nodes)
        if alerts:
            notification(False)
            result['revoke_cleared']=True
            print('PASS revocation cleared the active OS alert',flush=True)
        print('Sync, read and revocation passed',flush=True)
        return result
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
    variant.add_argument('--recorder', action='store_true', help='Check two idle launches of the offline recorder')
    parser.add_argument('--send-take',action='store_true',help='With --recorder --virtual-take, pair the separate Devices APK and share the exported file once')
    parser.add_argument('--virtual-take',action='store_true',help='With --recorder, test permission denial and virtual audio only on the new audio-disabled AVD')
    parser.add_argument('--alerts', action='store_true', help='With --paired, verify count-only Android notifications and offline recovery')
    parser.add_argument('--upgrade-from', type=Path, help='With --paired or --recorder, replace the original signed v1 dev APK in place')
    parser.add_argument('--wav', action='store_true', help='With --paired, send one synthetic WAV from the disposable document picker')
    args=parser.parse_args()
    if (args.wav or args.alerts) and not args.paired:
        parser.error('--wav and --alerts require --paired')
    if args.send_take and not args.virtual_take:
        parser.error('--send-take requires --virtual-take')
    if args.virtual_take and not args.recorder:
        parser.error('--virtual-take requires --recorder')
    if args.upgrade_from and not (args.paired or args.recorder):
        parser.error('--upgrade-from requires --paired or --recorder')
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
            safe = ['Request access','Close session','Awaiting approval','Pairing failed','Connect','Device name','Atlas','Atlas notes','Sync now','Review keyboard behavior','Disconnected','Mark read','0 unread','1 unread','10-digit pairing code','Choose exported WAV','Review this recording','Send once','Choose a WAV','unconfirmed','Recording received','Enable alerts','Mute alerts','Offline','Quiet hours','System notifications unavailable']
            print('Current controls', [key for key in safe if any(key in n.get('text','') for n in nodes)])
        if recorder and verify():
            (proof/'idle-diagnostic.txt').write_text(shell('dumpsys','activity','top')[:30000],encoding='utf8')
        raise RuntimeError('Missing expected control '+label)
    upgrade = alert_checks = take_checks = None
    if args.upgrade_from or args.alerts or args.virtual_take:
        signer = checked_apk(apk, package, 2, run, recorder)
        if args.upgrade_from:
            original = args.upgrade_from.resolve(strict=True)
            if checked_apk(original, package, 1, run, recorder) != signer:
                raise RuntimeError('APK signing certificate changed')
            upgrade = {'from_version':1, 'to_version':2, 'signer_sha256':signer,
                       'from_sha256':hashlib.sha256(original.read_bytes()).hexdigest()}
    if args.send_take:
        receiver=out/'ucli-companion-paired-dev.apk'
        paired_id='dev.blueraddish.ucli.companion.paired.dev'
        assert checked_apk(receiver,paired_id,2,run)==signer, 'Expected paired APK from same development key'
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
                assert verify()
                if upgrade:
                    assert 'Success' in run(*device,'install',original,timeout=100)
                    uid = installed(shell,package,1)
                    assert 'Status: ok' in shell('am','start','-W','-n',component)
                    assert any(n['package']==package for n in wait_screen('Microphone off' if recorder else 'Open handoff file'))
                    shell('am','force-stop',package)
                    assert verify()
                    assert 'Success' in run(*device,'install','-r',apk,timeout=100)
                    assert installed(shell,package,2)==uid, 'Upgrade changed the application UID'
                    upgrade['uid_preserved'] = True
                    print('PASS signed v1 to v2 update with original app UID',flush=True)
                else:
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
                    if args.virtual_take and attempt==1:
                        assert verify() and proc.poll() is None and '-no-audio' in proc.args
                        assert 'hw.audioInput=no' in config.read_text() and 'hw.audioOutput=no' in config.read_text()
                        assert 'android.permission.POST_NOTIFICATIONS: granted=true' not in shell('dumpsys','package',package)
                        from check_virtual_take import exercise
                        exported={}
                        take_checks=exercise(device,package,component,verify,shell,wait_screen,proof,exported)
                    if paired and attempt==0:
                        alert_checks=check_pair(Path(home),device,run,shell,wait_screen,verify,screen,args.wav,args.alerts,package)
                    shell('am','force-stop',package)
                if args.send_take:
                    assert verify() and take_checks and exported
                    assert 'Success' in run(*device,'install',receiver,timeout=100)
                    assert 'Status: ok' in shell('am','start','-W','-n',paired_id+'/dev.blueraddish.ucli.companion.DevicesActivity')
                    check_pair(Path(home),device,run,shell,wait_screen,verify,screen,True,False,paired_id,exported)
                    take_checks['paired_apk_sha256']=hashlib.sha256(receiver.read_bytes()).hexdigest()
                    take_checks['sent_and_revoked']=True
                    shell('am','force-stop',paired_id)
                (proof/'receipt.json').write_text(json.dumps({'sdk':shell('getprop','ro.build.version.sdk'),
                    'package':package,'paired_sync_and_revoke':paired or args.send_take,'install':True,'cold_launches':2,'open_control':not recorder,'recorder_idle':recorder,'wav_transfer':args.wav or args.send_take,
                    'virtual_take':take_checks,'upgrade':upgrade,'android_alerts':alert_checks,'apk_sha256':hashlib.sha256(apk.read_bytes()).hexdigest()},indent=2))
                print('PASS device install and two cold launches',proof,flush=True)
            finally:
                if proc.poll() is None:
                    if verify():run(*device,'emu','kill',check=False,timeout=15)
                    try:proc.wait(timeout=40)
                    except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=15)

if __name__=='__main__':main()
