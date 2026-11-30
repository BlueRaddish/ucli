"""Compile the offline companion with a local JDK and Android SDK. Optional local development signature."""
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


def build(debug=False):
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUT) as temp:
        work = Path(temp)
        classes, assets, dex = (work / name for name in ('classes', 'assets', 'dex'))
        for folder in (classes, assets, dex):
            folder.mkdir()
        (assets / 'index.html').write_bytes((ROOT / 'index.html').read_bytes())
        run('javac', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-bootclasspath',
            str(TOOLS / 'core-lambda-stubs.jar') + os.pathsep + str(ANDROID), '-d', classes, ROOT / 'android' / 'HandoffActivity.java')
        jar = work / 'compiled.jar'
        with zipfile.ZipFile(jar, 'w') as bundle:
            for file in classes.rglob('*.class'):
                bundle.write(file, file.relative_to(classes))
        run('java', '-cp', TOOLS / 'lib' / 'd8.jar', 'com.android.tools.r8.D8',
            '--min-api', '26', '--lib', ANDROID, '--output', dex, jar)
        base = work / 'base.apk'
        manifest = ROOT / 'android' / 'AndroidManifest.xml'
        if debug:
            xml = manifest.read_text(encoding='utf8').replace('companion" android:versionCode',
                'companion.dev" android:versionCode').replace('".HandoffActivity"',
                '"dev.blueraddish.ucli.companion.HandoffActivity"').replace('"UCLI Handoff"', '"UCLI Handoff Dev"')
            manifest = work / 'AndroidManifest.xml'
            manifest.write_text(xml, encoding='utf8')
        run(TOOLS / ('aapt2' + EXE), 'link', '-I', ANDROID, '-A', assets, '--manifest', manifest, '-o', base)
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
            destination = OUT / 'ucli-companion-dev.apk'
            signed.replace(destination)
            print('Development APK:', destination)
            return
        destination = OUT / 'ucli-companion-unsigned.apk'
        aligned.replace(destination)
        print('Unsigned APK:', destination)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--debug', action='store_true', help='Build the separate local dev package with a development key')
    build(parser.parse_args().debug)
