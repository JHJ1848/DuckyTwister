"""Run the two unsigned Windows installers only in their isolated /TEST modes.
Never launch the installed product entry point. A separate WebView2 host loads the assemblies.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib, os, subprocess, time

ROOT = Path(__file__).resolve().parents[1]
PREVIOUS, TARGET = 108, 109
EXE = 'DuckyTwister-Windows-x64.exe'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def package(number):
    directory = ROOT / 'artifacts' / f'transition-{number}'
    hashes = dict(line.split('  ', 1)[::-1] for line in (directory / 'SHA256SUMS.txt').read_text().splitlines())
    installer = directory / EXE
    assert installer.is_file() and digest(installer) == hashes[EXE]
    return installer


def run(work):
    previous, candidate = package(PREVIOUS), package(TARGET)
    subprocess.run(['node', 'tests/native109-source.mjs', work], cwd=ROOT, check=True, timeout=30)
    target = work / EXE
    assert digest(target) == digest(candidate)
    apk = 'DuckyTwister-Android.apk'
    assert digest(work / apk) == digest(candidate.parent / apk)
    install = work / '自定义目录 A'
    second = work / '自定义目录 B'
    temp = work / 'temp'
    temp.mkdir()
    env = dict(os.environ, TEMP=str(temp), TMP=str(temp), DUCKYTWISTER_TEST_NO_NOTIFICATIONS='1',
               WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--proxy-server=http://127.0.0.1:1 --host-resolver-rules="MAP * ~NOTFOUND" --disable-background-networking --disable-sync --disable-quic')

    def setup(exe, path, upgrade=False, code=0, fault=''):
        assert path.resolve().parent == work and path in (install, second)
        command = '/TESTUPGRADE=' if upgrade else '/TEST='
        status = subprocess.run(f'"{exe}" /S {command}"{path}"', executable=exe, cwd=work, timeout=25,
                                env=dict(env, DUCKYTWISTER_TEST_ONLY=str(path), DUCKYTWISTER_TEST_ABORT=fault),
                                creationflags=subprocess.CREATE_NO_WINDOW).returncode
        assert status == code, (command, exe.parent.name, fault, status, code)
        assert (path / '.duckytwister-test-install').read_text() == '1'

    setup(previous, install)
    setup(previous, second)
    product = install / 'DuckyTwister.exe'
    receipt = install / '.duckytwister-files'
    identity = receipt.read_text().splitlines()[0]
    assert identity != (second / receipt.name).read_text().splitlines()[0]
    original = digest(product)
    assert digest(second / product.name) == original
    compiler = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    subprocess.run([compiler, '/nologo', '/codepage:65001', '/target:exe', '/platform:x64', '/out:Probe.exe',
                    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
                    '/r:Microsoft.Web.WebView2.Core.dll', '/r:Microsoft.Web.WebView2.WinForms.dll',
                    str(ROOT / 'tests/Native109.cs')], check=True, cwd=install)

    def host(version, action):
        return subprocess.Popen([install / 'Probe.exe', str(version), action], cwd=install, env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                creationflags=subprocess.CREATE_NO_WINDOW, text=True, encoding='utf-8', errors='replace')

    def finish(p):
        output = p.communicate(timeout=30)[0]
        print(output.strip(), flush=True)
        assert p.returncode == 0

    probe = host(PREVIOUS, 'seed')
    try:
        for _ in range(300):
            if (work / 'active').is_file() or probe.poll() is not None:
                break
            time.sleep(.05)
        if (work / 'active').is_file():
            setup(target, install, True, 32)
            assert digest(product) == original
            setup(target, second, True)
            assert digest(second / product.name) != original
            print('A running blocks only A; B upgrade succeeded')
    finally:
        (work / 'finish').write_text('done')
        finish(probe)
    assert (work / 'active').is_file()
    setup(target, install, True, 30, 'io')
    assert digest(product) == original
    finish(host(PREVIOUS, 'rollback'))
    print('injected I/O failure rolled back')
    setup(target, install, True)
    assert digest(product) == digest(second / product.name)
    assert identity == receipt.read_text().splitlines()[0]
    finish(host(TARGET, 'restart'))
    print('same installation identity, profile and custom directory after restart')


if __name__ == '__main__':
    with TemporaryDirectory(dir=ROOT / 'output', prefix='upgrade109-') as path:
        try:
            run(Path(path))
        finally:
            time.sleep(2)
