"""Offline host checks for a freshly built --recorder --debug package. No device, ADB or audio input."""
import hashlib
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

from build_android import ROOT, OUT, EXE, TOOLS, run


def main():
    if not __debug__:
        raise RuntimeError('Run Python without -O to enable all assertions')
    apk = OUT / 'ucli-companion-recorder-dev.apk'
    run('java', '-jar', TOOLS / 'lib' / 'apksigner.jar', 'verify', '--verbose', apk)

    def dump(kind):
        return subprocess.run([TOOLS / ('aapt2' + EXE), 'dump', kind, apk], check=True,
                              text=True, capture_output=True, encoding='utf8',
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)).stdout

    permissions = dump('permissions')
    prefix = 'dev.blueraddish.ucli.companion'
    assert 'package: ' + prefix + '.recorder.dev' in permissions
    assert set(re.findall(r"uses-permission[^:]*: name='([^']+)'", permissions)) == {
        'android.permission.' + name for name in [
            'RECORD_AUDIO', 'FOREGROUND_SERVICE', 'POST_NOTIFICATIONS', 'FOREGROUND_SERVICE_MICROPHONE'
        ]
    }
    assert "launchable-activity: name='" + prefix + ".RecorderActivity'" in dump('badging')
    with zipfile.ZipFile(apk) as archive:
        assert not any(name.startswith('assets/') for name in archive.namelist())
    print('PASS isolated recorder package, launcher and permissions', hashlib.sha256(apk.read_bytes()).hexdigest())
    with tempfile.TemporaryDirectory(dir=OUT) as work:
        run('javac', '-d', work, ROOT / 'android/recorder/Take.java', ROOT / 'TakeCheck.java')
        run('java', '-ea', '-cp', work, prefix + '.TakeCheck', work)
        run('node', '-e', """
            const fs=require('node:fs'),assert=require('node:assert/strict');
            const {normalizeWav}=require(process.argv[1]);
            for(const [name,count] of [['short',5],['full',4800000]]) {
                const data=fs.readFileSync(process.argv[2]+'/'+name+'.wav');
                assert.equal(data.length,44+count*2);
                const normalized=normalizeWav(data);
                assert.ok(data.equals(normalized));
                const values=[-32768,-1,0,1,32767];
                for(let i=0;i<count;i++)assert.equal(normalized.readInt16LE(44+i*2),values[i%5]);
                assert.throws(()=>normalizeWav(data.subarray(0,-1)));
            }
            console.log('PASS Windows Import WAV, 5 and 4,800,000 signed samples and truncated files');
        """, ROOT.parent / 'ide/extension/voice-core.js', Path(work))


if __name__ == '__main__':
    main()
