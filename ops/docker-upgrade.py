"""Single-writer upgrades for a local Ducky Twister Compose project."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid
from urllib.request import ProxyHandler, build_opener

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('migration', Path(__file__).with_name('docker-migrate.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
require = m.require
VERSION = r'(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)'
DIGEST = r'sha256:[0-9a-f]{64}'
REMOTE = rf'(ghcr\.io/[a-z0-9][a-z0-9._-]*(?:/[a-z0-9][a-z0-9._-]*)+)(?::({VERSION})|@({DIGEST}))'
KEYS = ('DUCKYTWISTER_IMAGE', 'DUCKYTWISTER_DATA_VOLUME')


def docker(*args):
    # Compose errors can interpolate env contents. Print neither stderr nor config.
    proc = subprocess.run(['docker', *args], stdin=subprocess.DEVNULL, capture_output=True)
    require(proc.returncode == 0, 'Docker ' + args[0] + ' 操作失败，检查本地权限、登录、配置与磁盘。')
    return proc.stdout.decode('utf-8').strip()


def inspect(kind, ref, template):
    return docker(kind, 'inspect', '--format', template, ref)


def image_id(ref):
    return inspect('image', ref, '{{.Id}}')


def resolve(ref, offline):
    if offline:
        require(re.fullmatch(r'duckytwister-chat:[a-zA-Z0-9_.-]{1,100}', ref), '离线镜像须为 duckytwister-chat:<本地标签>')
        return ref, None
    match = re.fullmatch(REMOTE, ref)
    require(match, '请指定 ghcr.io/组织/仓库:数字版本 或 @sha256:完整摘要')
    repo, version, requested = match.groups()
    output = docker('pull', ref)
    found = re.findall(rf'^Digest: ({DIGEST})\s*$', output, re.M)
    require(len(found) == 1 and (not requested or found[0] == requested), '拉取摘要不能确认')
    pinned = repo + '@' + found[0]
    require(image_id(pinned) == image_id(ref), '镜像标签在拉取过程中变化，请改用摘要')
    return pinned, version


def version_of(image):
    code = """const b=require('../dist/build.json'), v=require('./package.json').version
if(b.version!==v || b.channel!=='server' || b.origin!=='')process.exit(1)
console.log(v)"""
    version = docker('run', '--rm', '--pull=never', '--network=none', '--no-healthcheck',
                     '--cap-drop=ALL', '--read-only', '--security-opt=no-new-privileges',
                     '--user=node', '--entrypoint=node', image, '-e', code)
    require(re.fullmatch(VERSION, version), '镜像版本无效')
    return version


def write_env(path, raw):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(raw)
        file.flush()
        os.fsync(file.fileno())
    os.replace(file.name, path)


def update_env(raw, image, volume):
    # Preserve unrelated settings byte-for-byte, including multi-line SMTP values.
    text = raw.decode('utf-8-sig')
    for key, value in zip(KEYS, (image, volume)):
        pattern = rf'(?m)^(?:export[ \t]+)?{key}[ \t]*=[ \t]*[a-zA-Z0-9_./:@-]*[ \t]*\r?$'
        text, count = re.subn(pattern, f'{key}={value}', text)
        require(count <= 1 and len(re.findall(rf'(?m)^\s*(?:export\s+)?{key}\s*=', text)) == count,
                '镜像和卷变量应各写一行，不要加引号、空格或注释')
        if not count:
            text += ('' if text.endswith('\n') else '\n') + f'{key}={value}\n'
    return text.encode('utf-8')


def mounted(container):
    mounts = json.loads(inspect('container', container, '{{json .Mounts}}'))
    return next((item['Name'] for item in mounts if item['Destination'] == m.DATA and
                 item['Type'] == 'volume' and item['RW']), None)


def writers(volume):
    return docker('ps', '-q', '--no-trunc', '--filter', 'volume=' + volume).splitlines()


def ready(container, port, timeout):
    http = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + timeout
    successes = 0
    while time.monotonic() < deadline:
        require(inspect('container', container, '{{.State.Running}} {{.RestartCount}}') == 'true 0',
                '容器未运行或发生重启')
        try:
            with http.open(f'http://127.0.0.1:{port}/api/ready', timeout=2) as response:
                if response.status == 200 and json.loads(response.read(65536)).get('ok') is True:
                    successes += 1
                    if successes == 2:
                        return
                else:
                    successes = 0
        except (OSError, ValueError):
            successes = 0
        time.sleep(1)
    raise ValueError('服务就绪检查超时')


def upgrade(args, ref, target_id, target_version, source_id, backup):
    env = args.env_file
    project = args.project
    original = env.read_bytes()
    base = ['compose', '-p', project, '--env-file', str(env), '-f', str(m.ROOT / 'compose.yaml')]
    for extra in args.overlay:
        base += ['-f', str(m.ROOT / ('compose.' + extra + '.yaml'))]

    def compose(*options):
        return docker(*base, *options)

    def actual():
        ids = m.containers(project, '--filter', 'label=com.docker.compose.service=chat')
        require(len(ids) == 1, '项目必须恰有一个 chat 容器')
        return ids[0]

    def start(image, volume):
        require(not writers(volume), '目标卷已有其他容器运行')
        compose('up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'chat')
        cid = actual()
        require(inspect('container', cid, '{{.Image}}') == image and mounted(cid) == volume and
                writers(volume) == [cid], '镜像、挂载或单写者验证失败')
        ready(cid, port, args.timeout)

    old = actual()
    config = json.loads(compose('config', '--format', 'json'))
    service = config['services']['chat']
    volume = config['volumes']['chatdata']['name']
    require(re.fullmatch(re.escape(project) + r'_chatdata(?:_[0-9a-f]{32})?', volume) and
            mounted(old) == volume and writers(volume) == [old], '源卷或写入者不符')
    running = set(docker('ps', '-q', '--no-trunc', '--filter',
                         'label=com.docker.compose.project=' + project).splitlines())
    require(old in running, '聊天容器未运行')
    for other in running - {old}:
        name = inspect('container', other, '{{index .Config.Labels "com.docker.compose.service"}}')
        mounts = json.loads(inspect('container', other, '{{json .Mounts}}'))
        require(args.keep_independent and name in config['services'] and
                name in ('tibo', 'tibo-egress', 'x-relay') and
                not any(entry.get('Name') == volume for entry in mounts),
                '请先停止同项目的其他服务，或确认独立服务不挂载聊天卷')
    old_env = dict(entry.split('=', 1) for entry in json.loads(inspect('container', old, '{{json .Config.Env}}')))
    expected = service['environment']
    require(all(old_env.get(key) == value for key, value in expected.items()) and
            all((key in old_env) == (key in expected) for key in ['X_RELAY_TOKEN_FILE', 'TIBO_TOKEN_FILE']),
            '运行配置不一致，请核对私有环境文件及 overlay')
    port = int(service['ports'][0]['published'])
    require(docker('port', old, '47831/tcp') == f'127.0.0.1:{port}', '本地端口不匹配')
    require(inspect('container', old, '{{.Image}}') == source_id == image_id(service['image']),
            '源镜像或配置已变化，先恢复旧标签')
    old_version = version_of(source_id)
    require(tuple(map(int, target_version.split('.'))) >= tuple(map(int, old_version.split('.'))),
            '禁止原地降级')
    ready(old, port, args.timeout)
    if target_id == source_id and ref == service['image']:
        print('已在运行指定镜像，未停服。')
        return
    run_id = uuid.uuid4().hex
    new_volume = project + '_chatdata_' + run_id
    new_env = update_env(original, ref, new_volume)
    backup.mkdir(mode=0o700)
    print('私有备份目录', backup, flush=True)
    old_tag = 'duckytwister-chat:rollback-' + run_id
    docker('image', 'tag', source_id, old_tag)
    (backup / 'previous.env').write_bytes(update_env(original, old_tag, volume))
    manifest = dict(project=project, previous=source_id, rollbackTag=old_tag, previousVolume=volume,
                    target=ref, image=target_id, volume=new_volume, overlays=args.overlay)
    (backup / 'plan.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    path = backup / m.DB
    changed = False
    require(env.read_bytes() == original and actual() == old and writers(volume) == [old], '部署已被更改')
    try:
        docker('stop', '-t', '60', old)
        require(not writers(volume), '源卷仍有写入者')
        with path.open('xb') as stream:
            m.helper('export', volume, source_id, stream, version=old_version)
            os.fsync(stream.fileno())
        m.check_db(path, legacy_seed=True)
        checksum = m.digest(path)
        (backup / 'SHA256SUMS').write_text(checksum + '  ' + m.DB + '\n', encoding='ascii')
        docker('volume', 'create', '--label', 'com.docker.compose.project=' + project,
               '--label', 'com.docker.compose.volume=chatdata', '--label', 'ducky.upgrade=' + run_id, new_volume)
        require(inspect('volume', new_volume, '{{index .Labels "ducky.upgrade"}}') == run_id and not writers(new_volume),
                '新卷归属异常')
        with path.open('rb') as stream:
            m.helper('import', new_volume, source_id, stream, version=old_version)
        require(m.digest(path) == checksum and env.read_bytes() == original and image_id(ref) == target_id
                and not writers(volume), '快照、镜像或部署已变更')
        changed = True
        write_env(env, new_env)
        start(target_id, new_volume)
        require(not writers(volume), '旧卷重新出现写入者')
        print('升级成功，已校验 /api/ready、镜像和独占卷。', ref, new_volume)
    except BaseException:
        print('升级失败，正在恢复原服务。', file=sys.stderr)
        try:
            if changed:
                compose('stop', '-t', '60', 'chat')
                require(not writers(new_volume), '新实例未停止，拒绝恢复旧实例')
                require(env.read_bytes() in [original, new_env], '环境文件被并发修改')
                write_env(env, original)
                require(image_id(service['image']) == source_id, '原标签发生变化')
                start(source_id, volume)
            else:
                require(writers(volume) in ([], [old]), '其他实例正在使用源卷')
                docker('start', old)
                ready(old, port, args.timeout)
            print('已恢复旧镜像和原卷，就绪检查通过。', file=sys.stderr)
        except BaseException as error:
            raise RuntimeError('回滚未确认，保持入口停写，按备份目录中的 plan.json 与 previous.env 恢复') from error
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image', help='完整 GHCR 版本或摘要引用')
    parser.add_argument('--offline', action='store_true', help='使用本机已加载的版本标签，不拉取')
    parser.add_argument('--project', required=True)
    parser.add_argument('--env-file', type=Path, required=True)
    parser.add_argument('--backup-dir', type=Path, required=True)
    parser.add_argument('--overlay', action='append', default=[], choices=['tibo', 'model', 'tibo-egress', 'x'])
    parser.add_argument('--keep-independent', action='store_true',
                        help='保留指定 overlay 中不挂载聊天卷的独立服务，仅重建 chat')
    parser.add_argument('--timeout', type=int, default=45)
    parser.add_argument('--maintenance', action='store_true', required=True, help='确认反代已停流且其他写入已停止')
    args = parser.parse_args()
    require(re.fullmatch('[a-z0-9][a-z0-9_-]{0,62}', args.project) and 5 <= args.timeout <= 600, '项目名或超时无效')
    require(not any(k in os.environ for k in KEYS), '请先清除 shell 中的镜像或卷覆盖')
    endpoint = os.environ.get('DOCKER_HOST') or docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
    require(endpoint.startswith(('unix://', 'npipe://')), '请在 Docker 宿主机本地执行')
    require(args.env_file.is_file() and not args.env_file.is_symlink(), '需要私有配置普通文件')
    args.env_file = args.env_file.resolve()
    parent = args.backup_dir.resolve(strict=True)
    require(parent.is_dir() and not parent.is_relative_to(m.ROOT), '请在仓库外预建私有备份目录')
    if os.name != 'nt':
        require(not (parent.stat().st_mode & 0o077 or args.env_file.stat().st_mode & 0o077),
                '私有备份目录和环境文件应分别设为 0700 和 0600')
    os.umask(0o077)
    ref, version = resolve(args.image, args.offline)
    target_id = image_id(ref)
    target_version = version_of(target_id)
    require(not version or version == target_version, '数字标签与镜像版本不符')
    ids = m.containers(args.project, '--filter', 'label=com.docker.compose.service=chat')
    require(len(ids) == 1, '请指定已有且唯一的 chat 服务')
    source_id = inspect('container', ids[0], '{{.Image}}')
    lock = docker('create', '--network=none', '--pull=never', '--name', 'ducky-upgrade-' + args.project,
                  '--entrypoint=node', source_id, '--version')
    try:
        upgrade(args, ref, target_id, target_version, source_id,
                parent / (args.project + '-' + time.strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:8]))
    finally:
        docker('rm', lock)


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        sys.exit(str(error) if isinstance(error, (ValueError, RuntimeError)) else '升级中止，请检查 Docker 和私有备份目录。')
