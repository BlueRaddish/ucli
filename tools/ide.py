"""Build, prepare and open the UCLI IDE development distribution (stdlib only)."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / '.build' / 'ide'
VERSION = '1.143.17232'
ASSET = f'VSCodium-win32-x64-{VERSION}.zip'
SHA256 = 'a1090868af8ac0ac04c22d79fdd02246fa115a78daf38a741d8db06df1753c1d'
URL = f'https://github.com/VSCodium/vscodium/releases/download/{VERSION}/{ASSET}'
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
EXTENSION_VERSION = json.loads((ROOT/'ide/extension/package.json').read_text())['version']


def run(command, **options):
    capture = not any(key in options for key in ('capture_output', 'stdout', 'stderr'))
    if capture:
        options['capture_output'] = True
    result = subprocess.run([str(x) for x in command], cwd=ROOT,
                            creationflags=FLAGS, **options)
    if capture:
        if result.stdout:
            sys.stdout.buffer.write(result.stdout)
        if result.stderr:
            sys.stderr.buffer.write(result.stderr)
    if result.returncode:
        raise RuntimeError(f'Command failed with exit {result.returncode}: {command[0]}')
    return result


def prepare():
    if os.name != 'nt':
        raise RuntimeError('This first portable distribution is verified on Windows x64 only.')
    runtime = BUILD / 'vscodium'
    if (runtime / 'VSCodium.exe').is_file():
        receipt = json.loads((runtime / 'ucli-upstream.json').read_text())
        if receipt.get('archive_sha256') != SHA256:
            raise RuntimeError('Existing editor runtime has a different source identity.')
        return runtime
    BUILD.mkdir(parents=True, exist_ok=True)
    archive = BUILD / ASSET
    if not archive.is_file():
        print(f'Downloading official VSCodium {VERSION} ...', flush=True)
        temporary = archive.with_suffix('.download')
        request = urllib.request.Request(URL, headers={'User-Agent': 'UCLI-IDE-development'})
        with urllib.request.urlopen(request, timeout=90) as source, temporary.open('wb') as target:
            shutil.copyfileobj(source, target, length=1024 * 1024)
        temporary.replace(archive)
    with archive.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if digest != SHA256:
        raise RuntimeError('Official editor archive failed SHA-256 verification; nothing extracted.')
    runtime.mkdir(exist_ok=True)
    with zipfile.ZipFile(archive) as bundle:
        for member in bundle.infolist():
            path = (runtime / member.filename).resolve()
            if not path.is_relative_to(runtime.resolve()):
                raise RuntimeError('Archive member escaped the editor directory.')
        bundle.extractall(runtime)
    (runtime / 'ucli-upstream.json').write_text(json.dumps({
        'project': 'VSCodium', 'version': VERSION, 'source': URL,
        'archive_sha256': digest, 'license': 'MIT; bundled third-party notices retained'
    }, indent=2) + '\n')
    # The verified extracted runtime is retained; the large download is disposable.
    archive.unlink()
    print(f'Editor verified and extracted: {runtime}', flush=True)
    return runtime


def build():
    node = shutil.which('node')
    if not node:
        raise RuntimeError('Node.js is required to check the editor extension.')
    for source in (ROOT/'ide/extension').rglob('*.js'):
        run([node, '--check', source])
    json.loads((ROOT/'ide/extension/package.json').read_text())
    extension = BUILD / 'extension-build'
    shutil.copytree(ROOT / 'ide/extension', extension, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns('tests'))
    (extension / 'docs').mkdir(exist_ok=True)
    shutil.copyfile(ROOT / 'docs/ide-roadmap.md', extension / 'docs/ide-roadmap.md')
    for name in ('cmux-feature-candidates.md','ide-verification.md','ide-models.md','ide-assistant.md','ide-workflows.md','ide-preview.md','ide-voice.md','ide-devices.md','ide-remote.md','ide-memory.md','ide-native.md','ide-panes.md'):
        shutil.copyfile(ROOT / 'docs' / name, extension / 'docs' / name)
    for name in ('LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md'):
        shutil.copyfile(ROOT / name, extension / name)
    shutil.copytree(ROOT / 'LICENSES', extension / 'LICENSES', dirs_exist_ok=True)
    package=BUILD/f'ucli-ide-{EXTENSION_VERSION}.vsix'
    with zipfile.ZipFile(package,'w',compression=zipfile.ZIP_DEFLATED) as bundle:
        bundle.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="vsixmanifest" ContentType="text/xml"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="css" ContentType="text/css"/><Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="md" ContentType="text/markdown"/><Default Extension="txt" ContentType="text/plain"/></Types>')
        bundle.writestr('extension.vsixmanifest',f'''<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="ucli-ide" Version="{EXTENSION_VERSION}" Publisher="blueraddish"/><DisplayName>UCLI IDE</DisplayName><Description xml:space="preserve">Code, CLI, agent and web workspace</Description><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.100.0"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>''')
        for source in extension.rglob('*'):
            if source.is_file():bundle.write(source,'extension/'+source.relative_to(extension).as_posix())
    print(f'UCLI editor extension checked and built: {extension}', flush=True)


def install():
    package=BUILD/f'ucli-ide-{EXTENSION_VERSION}.vsix'
    if not package.is_file():raise RuntimeError('Build the extension before installing it.')
    command=[BUILD/'vscodium/bin/codium.cmd','--user-data-dir',BUILD/'user-data',
             '--extensions-dir',BUILD/'extensions']
    run(command+['--install-extension',package,'--force'])
    installed=run(command+['--list-extensions','--show-versions'],capture_output=True,text=True).stdout
    if f'blueraddish.ucli-ide@{EXTENSION_VERSION}' not in installed:
        raise RuntimeError('The editor did not report the expected installed extension version.')
    (BUILD/'installed.json').write_text(json.dumps({'version':EXTENSION_VERSION,
        'vsix_sha256':hashlib.sha256(package.read_bytes()).hexdigest(),'verified':True},indent=2)+'\n')
    print(f'UCLI IDE {EXTENSION_VERSION} installed; existing windows can keep their current extension until reload.')


def launch(folder, roadmap, preview=False):
    runtime = BUILD / 'vscodium/VSCodium.exe'
    if not runtime.is_file():
        raise RuntimeError('Run python tools/ide.py setup first.')
    profile = BUILD / ('preview-data' if preview else 'user-data')
    user = profile / 'User'
    user.mkdir(parents=True, exist_ok=True)
    settings = user / 'settings.json'
    if not settings.exists():
        settings.write_text(json.dumps({
            'workbench.startupEditor': 'none', 'update.mode': 'none',
            'telemetry.telemetryLevel': 'off', 'window.title': '${activeEditorShort}${separator}${rootName}${separator}UCLI IDE',
            'workbench.colorTheme': 'Default Dark Modern', 'editor.minimap.enabled': False,
            'workbench.activityBar.location': 'default', 'extensions.autoUpdate': False,
            'workbench.secondarySideBar.defaultVisibility': 'hidden'
        }, indent=2) + '\n')
    environment = os.environ.copy()
    if roadmap:
        environment['UCLI_IDE_OPEN_ROADMAP'] = '1'
    extensions = BUILD / ('preview-extensions' if preview else 'extensions')
    command = [str(runtime), '--user-data-dir', str(profile), '--extensions-dir', str(extensions),
               '--new-window', '--skip-welcome', '--skip-release-notes', str(Path(folder).resolve())]
    if preview:
        command.insert(1, '--extensionDevelopmentPath=' + str(BUILD/'extension-build'))
    subprocess.Popen(command, env=environment, creationflags=FLAGS, cwd=ROOT)
    print('Opened UCLI IDE with its own editor profile; existing editors are preserved.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['setup', 'build', 'install', 'launch', 'preview', 'check'])
    parser.add_argument('--folder', default=str(ROOT))
    parser.add_argument('--roadmap', action='store_true')
    args = parser.parse_args()
    if args.action == 'setup':
        prepare()
        build()
        install()
    elif args.action == 'build':
        build()
    elif args.action == 'install':
        install()
    elif args.action == 'preview':
        build()
        launch(args.folder, args.roadmap, preview=True)
    elif args.action == 'launch':
        launch(args.folder, args.roadmap)
    else:
        run([sys.executable, ROOT/'ide/tests/check_ide.py'])


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
