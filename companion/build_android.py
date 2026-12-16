"""Compile the offline, paired or development recorder companion with a local JDK and Android SDK. Optional local development signature."""
from pathlib import Path
import argparse
import os
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parent / '.build' / 'companion'
SDK = Path(os.environ.get('ANDROID_HOME') or os.environ['ANDROID_SDK_ROOT'])
TOOLS = SDK / 'build-tools' / '36.0.0'
ANDROID = SDK / 'platforms' / 'android-36' / 'android.jar'
EXE = '.exe' if os.name == 'nt' else ''


def run(*args):
    result = subprocess.run(list(map(str, args)), capture_output=True, text=True,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    print(result.stdout + result.stderr, end='')
    result.check_returncode()


def build(debug=False, paired=False, recorder=False):
    if recorder and (paired or not debug):
        raise ValueError('The standalone recorder requires --recorder --debug.')
    stem = 'ucli-companion-recorder' if recorder else 'ucli-companion-paired' if paired else 'ucli-companion'
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUT) as temp:
        work = Path(temp)
        classes, assets, dex = (work / name for name in ('classes', 'assets', 'dex'))
        for folder in (classes, assets, dex):
            folder.mkdir()
        recorder_dir = ROOT / 'android' / 'recorder'
        if recorder:
            sources = [recorder_dir / name for name in ('Take.java', 'RecorderActivity.java', 'RecorderService.java')]
        else:
            (assets / 'index.html').write_bytes((ROOT / 'index.html').read_bytes())
            sources = [ROOT / 'android' / 'HandoffActivity.java']
        if paired:
            sources.append(ROOT / 'android' / 'DevicesActivity.java')
            run('node', '-e', """
                const fs=require('fs'),page=require(process.argv[1]),dir=process.argv[2];
                const adapter=fs.readFileSync(process.argv[3],'utf8');
                const mobile="(function(){'use strict';\\n"+adapter+"\\n"+page.script+"\\n})();";
                for(const [file,content] of [['devices.html',page.html],['mobile.js',mobile],['mobile.css',page.style]])
                    fs.writeFileSync(dir+'/'+file,content);
            """, ROOT.parent / 'ide/extension/devices-page.js', assets, ROOT / 'android' / 'alerts.js')
        run('javac', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath',
            str(TOOLS / 'core-lambda-stubs.jar') + os.pathsep + str(ANDROID), '-d', classes, *sources)
        jar = work / 'compiled.jar'
        with zipfile.ZipFile(jar, 'w') as bundle:
            for file in classes.rglob('*.class'):
                bundle.write(file, file.relative_to(classes))
        run('java', '-cp', TOOLS / 'lib' / 'd8.jar', 'com.android.tools.r8.D8',
            '--min-api', '26', '--lib', ANDROID, '--output', dex, jar)
        base = work / 'base.apk'
        manifest = ROOT / 'android' / 'AndroidManifest.xml'
        resources = []
        if recorder:
            manifest = recorder_dir / 'AndroidManifest.xml'
        elif paired or debug:
            package = 'dev.blueraddish.ucli.companion'
            identity = package + ('.paired' if paired else '') + ('.dev' if debug else '')
            label = ('UCLI Devices' if paired else 'UCLI Handoff') + (' Dev' if debug else '')
            xml = manifest.read_text(encoding='utf8').replace('package="' + package + '"',
                'package="' + identity + '"').replace('"UCLI Handoff"', '"' + label + '"')
            activity = 'DevicesActivity' if paired else 'HandoffActivity'
            xml = xml.replace('".HandoffActivity"', '"' + package + '.' + activity + '"')
            if paired:
                xml = xml.replace('android:versionCode="1"', 'android:versionCode="2"').replace(
                    'android:versionName="0.1"', 'android:versionName="0.2"')
                xml = xml.replace('<application ', '<uses-permission android:name="android.permission.INTERNET"/>\n'
                    '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>\n'
                    '    <application android:networkSecurityConfig="@xml/local_only" ')
                xml = xml.replace('</application>', '<activity android:name="' + package +
                    '.HandoffActivity" android:exported="false" android:windowSoftInputMode="adjustResize"/>\n    </application>')
                folder = work / 'res' / 'xml'
                folder.mkdir(parents=True)
                (folder / 'local_only.xml').write_text(
                    '<network-security-config><base-config cleartextTrafficPermitted="false"/>'
                    '<domain-config cleartextTrafficPermitted="true"><domain>127.0.0.1</domain>'
                    '</domain-config></network-security-config>', encoding='utf8')
                resources = [work / 'resources.zip']
                run(TOOLS / ('aapt2' + EXE), 'compile', '--dir', folder.parent, '-o', *resources)
            manifest = work / 'AndroidManifest.xml'
            manifest.write_text(xml, encoding='utf8')
        run(TOOLS / ('aapt2' + EXE), 'link', '-I', ANDROID, '-A', assets, '--manifest', manifest, '-o', base, *resources)
        with zipfile.ZipFile(base, 'a') as package:
            package.write(dex / 'classes.dex', 'classes.dex')
        aligned = work / 'aligned.apk'
        run(TOOLS / ('zipalign' + EXE), '-p', '4', base, aligned)
        if debug:
            # Separate local test identity. Never use for release signing.
            key = OUT / 'handoff-dev.p12'
            if not key.exists():
                run('keytool', '-genkeypair', '-alias', 'ucli-dev', '-keystore', key,
                    '-storetype', 'PKCS12', '-storepass', 'android', '-keypass', 'android',
                    '-dname', 'CN=UCLI Local Development', '-keyalg', 'RSA', '-keysize', '3072',
                    '-validity', '3650', '-noprompt')
            signer = TOOLS / 'lib' / 'apksigner.jar'
            signed = work / 'dev.apk'
            run('java', '-jar', signer, 'sign', '--ks', key, '--ks-key-alias', 'ucli-dev',
                '--ks-pass', 'pass:android', '--out', signed, aligned)
            run('java', '-jar', signer, 'verify', '--verbose', signed)
            destination = OUT / (stem + '-dev.apk')
            signed.replace(destination)
            print('Development APK:', destination)
            return
        destination = OUT / (stem + '-unsigned.apk')
        aligned.replace(destination)
        print('Unsigned APK:', destination)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--debug', action='store_true', help='Build the separate local dev package with a development key')
    variant = parser.add_mutually_exclusive_group()
    variant.add_argument('--paired', action='store_true', help='Enable the local Devices inbox in a separate APK')
    variant.add_argument('--recorder', action='store_true', help='Separate offline microphone app (requires --debug)')
    args = parser.parse_args()
    if args.recorder and not args.debug:
        parser.error('--recorder requires --debug')
    build(args.debug, args.paired, args.recorder)
