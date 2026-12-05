"""Install the dev package only on a newly created headless Android test device."""
import json, os, re, socket, subprocess, tempfile, time, uuid
from pathlib import Path
from xml.etree import ElementTree

sdk=Path(os.environ.get('ANDROID_HOME') or os.environ['ANDROID_SDK_ROOT'])
out=Path(__file__).resolve().parents[1]/'.build/companion'
apk=out/'ucli-companion-dev.apk'
adb=sdk/'platform-tools/adb.exe'
emulator=sdk/'emulator/emulator.exe'
creator=sdk/'cmdline-tools/latest/bin/avdmanager.bat'
package='dev.blueraddish.ucli.companion.dev'
component=package+'/dev.blueraddish.ucli.companion.HandoffActivity'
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

def main():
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
        with config.open('a') as f:f.write('\nhw.keyboard=no\nhw.audioInput=no\nhw.audioOutput=no\n')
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
                shell('input','keyevent','KEYCODE_WAKEUP')
                shell('wm','dismiss-keyguard')
                print('Installing synthetic device package',flush=True)
                assert 'Success' in run(*device,'install',apk,timeout=100)
                for attempt in range(2):
                    assert verify()
                    assert 'Status: ok' in shell('am','start','-W','-n',component)
                    nodes=wait_screen('Open handoff file')
                    assert any(n.get('package')==package for n in nodes)
                    assert sum('Open handoff file' in n['text'] for n in nodes)==1
                    shell('am','force-stop',package)
                (proof/'receipt.json').write_text(json.dumps({'sdk':shell('getprop','ro.build.version.sdk'),
                    'package':package,'install':True,'cold_launches':2,'open_control':True,
                    'apk_sha256':__import__('hashlib').sha256(apk.read_bytes()).hexdigest()},indent=2))
                print('PASS device install and two offline launches',proof,flush=True)
            finally:
                if proc.poll() is None:
                    if verify():run(*device,'emu','kill',check=False,timeout=15)
                    try:proc.wait(timeout=40)
                    except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=15)

if __name__=='__main__':main()
