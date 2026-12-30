"""Local, disposable upgrade rehearsal. No pulls, public ports, or real env files."""
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
run_id = uuid.uuid4().hex[:12]
project = 'dt-drill-' + run_id
origin = 'duckytwister-chat:' + json.loads((ROOT / 'server/package.json').read_text())['version']
good = 'duckytwister-chat:good-' + run_id
bad = 'duckytwister-chat:bad-' + run_id


def docker(*args):
    return subprocess.check_output(['docker', *args], encoding='utf-8').strip()


def drill(folder):
    root = folder / 'app'
    (root / 'ops').mkdir(parents=True)
    (root / 'server').mkdir()
    (root / 'updates').mkdir()
    for entry in ['ops/docker-upgrade.py', 'ops/docker-migrate.py', 'server/package.json', 'compose.yaml']:
        shutil.copyfile(ROOT / entry, root / entry)
    shutil.copyfile(ROOT / 'ops/empty-updates.json', root / 'updates/latest.json')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    env = folder / 'fixture.env'
    env.write_text(f'DEPLOYMENT_MODE=test\nMAIL_MODE=disabled\nREGISTRATION=closed\nDUCKYTWISTER_PORT={port}\n')
    env.chmod(0o600)
    compose = ['compose', '-p', project, '-f', str(root / 'compose.yaml'), '--env-file', str(env)]
    cmd = [sys.executable, '-X', 'utf8', str(root / 'ops/docker-upgrade.py'), '--offline', '--project', project,
           '--env-file', str(env), '--backup-dir', str(folder), '--maintenance', '--timeout', '12']

    def state():
        cid = docker(*compose, 'ps', '-q', 'chat')
        return docker('inspect', '--format', '{{.Image}}', cid), next(item['Name'] for item in json.loads(
            docker('inspect', '--format', '{{json .Mounts}}', cid)) if item['Destination'] == '/var/lib/duckytwister')

    try:
        candidate = os.environ.get('DUCKY_TEST_CANDIDATE', origin)
        assert candidate.startswith('duckytwister-chat:')
        docker('tag', candidate, good)
        seed = docker('create', '--pull=never', '--network=none', candidate)
        try:
            docker('commit', '--change', 'CMD ["node","-e","process.exit(42)"]', seed, bad)
        finally:
            docker('rm', seed)
        docker(*compose, 'up', '-d', '--no-build', '--pull', 'never', 'chat')
        previous = state()
        subprocess.run([*cmd, good], check=True)
        active = state()
        assert active[0] == docker('image', 'inspect', '--format', '{{.Id}}', candidate) and active[1] != previous[1]
        print('Transition', previous[0][:19], '->', active[0][:19])
        saved = env.read_bytes()
        fail = subprocess.run([*cmd, bad], capture_output=True, encoding='utf-8')
        print(fail.stdout, fail.stderr)
        assert fail.returncode and '已恢复旧镜像和原卷' in fail.stderr and state() == active and saved == env.read_bytes()
        assert len(list(folder.glob('*/SHA256SUMS'))) == 2
        assert docker('ps', '-q', '--filter', 'volume=' + previous[1]) == ''
        print('PASS: snapshot, volume rotation, failed startup, rollback, env and readiness')
    finally:
        docker(*compose, 'down', '--remove-orphans')
        for name in docker('volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=' + project).splitlines():
            if name.startswith(project + '_chatdata'):
                docker('volume', 'rm', name)
        for plan in folder.glob('*/plan.json'):
            docker('image', 'rm', json.loads(plan.read_text())['rollbackTag'])
        for tag in [good, bad]:
            if docker('image', 'ls', '-q', tag):
                docker('image', 'rm', tag)


if __name__ == '__main__':
    import os
    assert not any(key in os.environ for key in ['DOCKER_HOST', 'DUCKYTWISTER_IMAGE', 'DUCKYTWISTER_DATA_VOLUME'])
    assert docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}').startswith(('unix://', 'npipe://'))
    with tempfile.TemporaryDirectory(prefix=project) as tmp:
        drill(Path(tmp))
