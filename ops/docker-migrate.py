"""Transfer a Ducky Twister Compose image and a consistent chatdata snapshot."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import uuid
from zipfile import ZipFile, BadZipFile, ZIP_STORED

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'server/package.json').read_text(encoding='utf-8'))['version']
IMAGE = 'duckytwister-chat:' + VERSION
DATA = '/var/lib/duckytwister'
DB = 'duckytwister.sqlite'
TAR = 'image.tar'
META = 'manifest.json'
FORMAT = 'duckytwister-compose-v1'
ACK = '--ack-sensitive-private-location'

# Stream bytes through Docker, never bind-mount a host directory or inherit the chat environment.
HELPER = """
import { createReadStream, createWriteStream } from 'node:fs'
import { readdir, lstat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { backupDatabase } from '/srv/duckytwister/ops/recovery.mjs'
import { createRequire } from 'node:module'
const require = createRequire('/srv/duckytwister/server/package.json')
const [mode, version] = process.argv.slice(1)
const build = require('../dist/build.json')
if (require('./package.json').version !== version || build.version !== version ||
    build.channel !== 'server' || build.origin !== '') throw Error('Unexpected image version or channel')
const dir = '/var/lib/duckytwister'
const db = dir + '/duckytwister.sqlite'
const snapshot = '/tmp/snapshot.sqlite'
const copy = (databasePath, outputPath) => backupDatabase({ databasePath, outputPath, confirmPrivateLocation: true })
if (mode === 'export') {
  for (const name of await readdir(dir)) {
    if (!['duckytwister.sqlite', 'duckytwister.sqlite-wal', 'duckytwister.sqlite-shm'].includes(name) ||
        !(await lstat(dir + '/' + name)).isFile()) throw Error('Unexpected volume content')
  }
  await copy(db, snapshot)
  await pipeline(createReadStream(snapshot), process.stdout)
} else if (mode === 'import') {
  if ((await readdir(dir)).length) throw Error('Volume must be empty')
  await pipeline(process.stdin, createWriteStream(snapshot, { flags: 'wx', mode: 0o600 }))
  await copy(snapshot, db)
}
"""


def require(condition, message):
    if not condition:
        raise ValueError(message)


def docker(*args, stdin=None, stdout=subprocess.PIPE):
    result = subprocess.run(['docker', *args], check=True, stdin=stdin or subprocess.DEVNULL, stdout=stdout)
    return result.stdout.decode('utf-8').strip() if stdout == subprocess.PIPE else None


def helper(mode, volume, image_id, stream):
    docker('run', '--rm', '--pull=never', '--network=none', '--no-healthcheck', '--user=node',
           '--cap-drop=ALL', '--security-opt=no-new-privileges', '-i',
           '--mount', f'type=volume,src={volume},dst={DATA}', '--entrypoint=node', image_id,
           '--input-type=module', '-e', HELPER, mode, VERSION,
           stdin=stream if mode == 'import' else None, stdout=stream if mode == 'export' else subprocess.PIPE)


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def check_db(path):
    require(sqlite3.sqlite_version_info >= (3, 37), 'Python 需要 SQLite 3.37 或更高版本')
    db = sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        db.execute('PRAGMA trusted_schema=OFF')
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        require({'users', 'messages', 'images', 'rooms', 'sessions', 'verified_emails'} <= tables, '数据库结构不符')
        require(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)] and
                db.execute('PRAGMA foreign_key_check').fetchone() is None, 'SQLite 完整性或外键校验失败')
    finally:
        db.close()


def private_path(raw, exporting):
    path = Path(raw)
    require(path.is_absolute() and path.suffix.lower() == '.zip' and '..' not in path.parts and
            not path.is_symlink() and ':' not in path.name, '请指定私有目录下的绝对 ZIP 路径，禁止链接和路径跳转')
    parent = path.parent.resolve(strict=True)
    require(parent.is_dir() and not parent.is_relative_to(ROOT) and not path.is_relative_to(ROOT),
            '迁移包必须位于项目和发行目录之外')
    path = parent / path.name
    if exporting:
        require(not os.path.lexists(path), '目标已存在，拒绝覆盖')
    else:
        require(path.is_file() and not path.is_symlink(), '需要普通 ZIP 文件')
    return path


def containers(project, *filters):
    return docker('ps', '-aq', '--no-trunc', '--filter', 'label=com.docker.compose.project=' + project, *filters).splitlines()


def export_bundle(path, project, work):
    ids = containers(project, '--filter', 'label=com.docker.compose.service=chat')
    require(len(ids) == 1, '源项目必须有一个 chat 容器，可运行或已停止')
    volume = project + '_chatdata'
    mounts = json.loads(docker('inspect', '--format', '{{json .Mounts}}', ids[0]))
    require(any(m['Destination'] == DATA and m['Type'] == 'volume' and m['Name'] == volume for m in mounts),
            'chat 未挂载预期的 Compose chatdata 卷')
    image_id = docker('inspect', '--format', '{{.Image}}', ids[0])
    require(docker('image', 'inspect', '--format', '{{.Id}}', IMAGE) == image_id, '运行镜像和当前版本标签不一致')
    with (work / DB).open('xb') as stream:
        helper('export', volume, image_id, stream)
    check_db(work / DB)
    docker('image', 'save', '--output', str(work / TAR), IMAGE)
    require(docker('image', 'inspect', '--format', '{{.Id}}', IMAGE) == image_id, '导出期间镜像已变更')
    manifest = {'format': FORMAT, 'version': VERSION, 'image': IMAGE, 'imageId': image_id,
                'sha256': {name: digest(work / name) for name in (DB, TAR)}}
    # Exclusive creation also protects against a file appearing after the initial check.
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_BINARY', 0), 0o600), 'wb') as output:
        with ZipFile(output, 'w', ZIP_STORED) as archive:
            archive.writestr(META, json.dumps(manifest, sort_keys=True))
            for name in (DB, TAR):
                archive.write(work / name, name)
    print('导出完成。迁移包包含敏感数据，请通过可信渠道单独传递以下 SHA256。')
    print(digest(path))


def verify_bundle(path, expected, work):
    require(re.fullmatch('[a-fA-F0-9]{64}', expected) and digest(path) == expected.lower(), '迁移包 SHA256 不匹配')
    with ZipFile(path) as archive:
        require(sorted(archive.namelist()) == sorted([META, DB, TAR]) and
                all(entry.compress_type == ZIP_STORED for entry in archive.infolist()) and
                archive.getinfo(META).file_size <= 4096, '迁移包成员或格式错误')
        manifest = json.loads(archive.read(META))
        require(manifest['format'] == FORMAT and manifest['version'] == VERSION and manifest['image'] == IMAGE and
                re.fullmatch('sha256:[a-f0-9]{64}', manifest['imageId']), '迁移包格式或应用版本不匹配')
        for name in (DB, TAR):
            target = work / name
            with archive.open(name) as src, target.open('xb') as dest:
                shutil.copyfileobj(src, dest, 1024 * 1024)
            require(digest(target) == manifest['sha256'][name], '迁移包内部文件校验失败')
    check_db(work / DB)
    print('迁移包、版本、SQLite 完整性及外键检查通过。')
    return manifest['imageId']


def import_bundle(project, work, image_id):
    volume = project + '_chatdata'
    require(not containers(project), '目标 Compose 项目已有容器，请使用全新项目名')
    require(volume not in docker('volume', 'ls', '-q').splitlines(), '目标卷已存在，拒绝覆盖')
    existing = docker('image', 'ls', '--no-trunc', '--quiet', IMAGE)
    require(not existing or existing == image_id, '同名镜像已存在且内容不同，请先隔离旧版本')
    if not existing:
        docker('image', 'load', '--input', str(work / TAR))
    require(docker('image', 'inspect', '--format', '{{.Id}}', IMAGE) == image_id, '载入镜像 ID 不一致')
    # Docker may return an already existing volume on a concurrent create. Verify our unique label.
    label = 'duckytwister.migration'
    migration_id = uuid.uuid4().hex
    docker('volume', 'create', '--label', 'com.docker.compose.project=' + project,
           '--label', 'com.docker.compose.volume=chatdata', '--label', label + '=' + migration_id, volume)
    labels = json.loads(docker('volume', 'inspect', '--format', '{{json .Labels}}', volume))
    require(labels and labels.get(label) == migration_id, '无法确认新卷归属，拒绝写入')
    with (work / DB).open('rb') as stream:
        helper('import', volume, image_id, stream)
    print('已恢复并校验新卷', volume, '。尚未启动服务，请核对目标机的专用配置。')


def seed_volume(project, raw, expected):
    """First move from a native service: accept only a standalone verified backup."""
    source = Path(raw)
    require(source.is_absolute() and source.suffix.lower() == '.sqlite' and source.is_file()
            and not source.is_symlink() and not source.resolve().is_relative_to(ROOT),
            '请使用项目外的独立 SQLite 快照绝对路径')
    require(not any(os.path.lexists(str(source) + suffix) for suffix in ('-shm', '-wal', '-journal')),
            '快照存在活动日志，请用在线备份工具制作独立副本')
    require(re.fullmatch('[a-fA-F0-9]{64}', expected), '需要源快照的 SHA256')
    with tempfile.TemporaryDirectory(dir=source.parent, prefix='.ducky-seed-') as folder:
        work = Path(folder)
        shutil.copyfile(source, work / DB)
        require(digest(work / DB) == expected.lower(), '快照 SHA256 不一致')
        check_db(work / DB)
        image_id = docker('image', 'inspect', '--format', '{{.Id}}', IMAGE)
        import_bundle(project, work, image_id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    for action in ('export', 'check', 'import', 'seed'):
        sub = commands.add_parser(action)
        sub.add_argument('--file', required=True, help='Private absolute path outside the project (.sqlite for seed, .zip otherwise)')
        if action != 'export':
            sub.add_argument('--sha256', required=True, help='Trusted digest supplied by the exporter')
        if action != 'check':
            sub.add_argument('--project', required=True, help='Compose project name (new project for import)')
            sub.add_argument(ACK, required=True, action='store_true')
    args = parser.parse_args()
    if args.action != 'check':
        require(re.fullmatch('[a-z0-9][a-z0-9_-]{0,100}', args.project), 'Compose 项目名不合法')
    if args.action == 'seed':
        return seed_volume(args.project, args.file, args.sha256)
    path = private_path(args.file, args.action == 'export')
    with tempfile.TemporaryDirectory(dir=path.parent, prefix='.ducky-move-') as folder:
        work = Path(folder)
        if args.action == 'export':
            export_bundle(path, args.project, work)
        else:
            image_id = verify_bundle(path, args.sha256, work)
            if args.action == 'import':
                import_bundle(args.project, work, image_id)


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f'Docker 命令失败（退出码 {error.returncode}），请检查上方提示。若已创建新卷，请保留现场并更换项目名重试。')
    except (OSError, ValueError, TypeError, KeyError, sqlite3.Error, BadZipFile) as error:
        sys.exit(f'迁移已停止，禁止使用未完成的包或卷。{error}')
