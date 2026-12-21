"""Prepare personal Windows shortcuts for the UCLI verification checklist.

Run 'python tools/ide_setup.py prepare' from a trusted checkout. Preparation
only inspects signed executable metadata and creates shortcuts in .build.
Only an interactive user can start the native login flow.
"""
from pathlib import Path
import os
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
FOLDER = ROOT / '.build' / 'ide' / 'setup'
PROFILES = {'codex-a': '01 Codex', 'claude-a': '02 Claude Code',
            'codex-b': '03 Codex second account', 'claude-b': '04 Claude second account'}


def powershell(script, **values):
    shell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    env = {k: v for k, v in os.environ.items() if k.upper() in
           ('SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'PROGRAMDATA', 'PROGRAMFILES', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PATH')}
    subprocess.run([shell, '-NoProfile', '-NonInteractive', '-Command',
                    "$ErrorActionPreference='Stop'\n" + script], check=True,
                   creationflags=subprocess.CREATE_NO_WINDOW, timeout=30, env={**env, **values})


def client(slot):
    if slot not in PROFILES:
        raise ValueError('Unknown test profile.')
    if slot.startswith('codex-'):
        base = Path(os.environ['APPDATA']) / 'npm/node_modules/@openai/codex'
        files = list(base.glob('node_modules/@openai/codex-win32-*/vendor/*/bin/codex.exe'))
        publisher, variable, args = 'OpenAI OpCo, LLC', 'CODEX_HOME', ['login']
    else:
        files = [Path(os.environ['USERPROFILE']) / '.local/bin/claude.exe']
        publisher, variable, args = 'Anthropic, PBC', 'CLAUDE_CONFIG_DIR', ['auth', 'login', '--claudeai']
    if len(files) != 1 or not files[0].is_file():
        raise ValueError('Expected one installed native executable. See the provider setup guide.')
    exe = files[0].resolve(strict=True)
    if exe.name != files[0].name or not exe.drive or exe.drive.startswith('\\'):
        raise ValueError('Expected a local native executable.')
    powershell("""
$s = Get-AuthenticodeSignature -LiteralPath $env:UCLI_APP
if ($s.Status -ne 'Valid' -or
    $s.SignerCertificate.GetNameInfo('SimpleName', $false) -cne $env:UCLI_PUBLISHER) {
    throw 'Unexpected publisher or invalid signature. The app was not started.'
}
""", UCLI_APP=str(exe), UCLI_PUBLISHER=publisher)
    return exe, variable, args


def profile(slot):
    if slot not in PROFILES:
        raise ValueError('Unknown test profile.')
    folder = Path(os.environ['USERPROFILE']).resolve(strict=True) / 'UCLI Test Profiles' / slot
    if not folder.drive or folder.drive.startswith('\\') or folder.resolve() != folder:
        raise ValueError('Use a local test profile without folder links.')
    return folder


def login(slot):
    if not sys.stdin.isatty():
        raise ValueError('Open this shortcut in an interactive Windows console.')
    target = profile(slot)
    app, variable, args = client(slot)
    print(f'UCLI   /   {PROFILES[slot]}\n\nApplication   {app}\nTest profile  {target}\n')
    print('The native app can open your browser and save its login in this profile.')
    print('Use a separate test account. Check the account shown by the browser.')
    print('Existing test credentials here may be replaced. No model request is made.')
    if input('\nType YES to begin sign-in, or press Enter to cancel. ').strip() != 'YES':
        print('Cancelled.')
        return
    target.mkdir(parents=True, exist_ok=True)
    if profile(slot) != target or client(slot) != (app, variable, args):
        raise ValueError('Setup changed. Reopen the shortcut.')
    safe = ('PATH', 'USERPROFILE', 'SYSTEMDRIVE', 'PROGRAMFILES', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'HOMEDRIVE',
            'HOMEPATH', 'PROGRAMDATA', 'LOCALAPPDATA', 'APPDATA', 'LANG', 'COMSPEC')
    env = {k: v for k, v in os.environ.items() if k.upper() in safe}
    env.update({variable: str(target), 'DISABLE_AUTOUPDATER': '1',
                'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1'})
    result = subprocess.run([app, *args], env=env, cwd=target, shell=False)
    if result.returncode:
        raise ValueError('Sign-in did not finish. Check the native client and try again.')
    print('\nThe client exited successfully. Check the account in UCLI before sending.')
    print(f'Choose this application and profile in Agent > Provider\n{app}\n{target}')


def prepare():
    FOLDER.mkdir(parents=True, exist_ok=True)
    if FOLDER.resolve() != FOLDER:
        raise ValueError('Unexpected setup folder link.')
    project = FOLDER / 'Test project'
    project.mkdir(exist_ok=True)
    if project.resolve() != project:
        raise ValueError('Unexpected project folder link.')
    links = {}
    if (FOLDER.parent / 'vscodium/VSCodium.exe').is_file():
        links['00 UCLI Preview'] = f'-I "{ROOT / "tools/ide.py"}" preview --folder "{project}"'
    for slot, label in PROFILES.items():
        try:
            client(slot)
            profile(slot)
        except (ValueError, OSError, subprocess.SubprocessError):
            print('Skipped', label, 'because its installation could not be verified.')
            continue
        links[label] = f'-I "{Path(__file__).resolve()}" login {slot}'
    if not links:
        raise ValueError('No supported local installations were found.')
    for label, args in links.items():
        link = FOLDER / (label + '.lnk')
        if link.is_symlink() or (link.exists() and (not link.is_file() or link.stat().st_nlink != 1)):
            raise ValueError('Unexpected shortcut path.')
        powershell("""
$w = New-Object -ComObject WScript.Shell
$l = $w.CreateShortcut($env:UCLI_LINK)
$l.TargetPath = $env:UCLI_PYTHON
$l.Arguments = $env:UCLI_ARGS
$l.WorkingDirectory = $env:UCLI_WORK
$l.Description = $env:UCLI_DESCRIPTION
$l.WindowStyle = 1
$l.Save()
$v = $w.CreateShortcut($env:UCLI_LINK)
if ($v.TargetPath -ne $env:UCLI_PYTHON -or $v.Arguments -cne $env:UCLI_ARGS) { throw 'Check shortcut' }
""", UCLI_LINK=str(link), UCLI_PYTHON=sys.executable, UCLI_WORK=str(ROOT),
                   UCLI_DESCRIPTION=label, UCLI_ARGS=args)
        print('Prepared', label)


if __name__ == '__main__':
    code = 0
    try:
        if os.name != 'nt':
            raise ValueError('These shortcuts require Windows.')
        if sys.argv[1:] == ['prepare']:
            prepare()
        elif len(sys.argv) == 3 and sys.argv[1] == 'login':
            login(sys.argv[2])
        else:
            raise ValueError('Run python tools/ide_setup.py prepare')
    except (OSError, ValueError, subprocess.SubprocessError, EOFError) as error:
        code = 1
        print('Setup stopped.', error)
    if sys.argv[1:2] == ['login'] and sys.stdin.isatty():
        input('\nPress Enter to close. ')
    sys.exit(code)
