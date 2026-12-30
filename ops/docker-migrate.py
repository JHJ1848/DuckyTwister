"""Transfer a Ducky Twister Compose image and chatdata, optionally including ticket and X cursor snapshots."""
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
if (ROOT / 'image-tag.txt').is_file():
    ref = (ROOT / 'image-tag.txt').read_text(encoding='ascii').strip()
    if not re.fullmatch(re.escape(IMAGE) + r'-[1-9][0-9]{0,4}', ref):
        raise ValueError('离线镜像标签与版本不匹配')
    IMAGE = ref
DATA = '/var/lib/duckytwister'
DB = 'duckytwister.sqlite'
TAR = 'image.tar'
META = 'manifest.json'
FORMAT = 'duckytwister-compose-v1'
MULTI = 'duckytwister-compose-v2'
DATABASES = {'chatdata': DB, 'tickets': 'feedback.sqlite', 'xcursor': 'relay.sqlite'}
TABLES = {
    DB: {'users', 'messages', 'images', 'rooms', 'sessions', 'verified_emails'},
    'feedback.sqlite': {'control', 'tickets', 'events', 'updates', 'usage'},
    'relay.sqlite': {'cursor'},
}
SOCIAL_TABLES = {
    'members', 'room_delivery', 'room_preferences', 'social_rooms', 'social_members', 'friends',
    'friend_folders', 'social_requests', 'social_invite_snapshot', 'social_settings', 'social_guide',
    'social_saved', 'social_changes', 'social_receipts', 'social_audit', 'social_actions', 'group_reports',
    'voices', 'attachments', 'mentions', 'privacy_documents', 'privacy_records', 'storage_daily',
}
ACK = '--ack-sensitive-private-location'

# Stream bytes through Docker, never bind-mount a host directory or inherit the chat environment.
HELPER = """
import { createReadStream, createWriteStream } from 'node:fs'
import { readdir, lstat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { backupDatabase } from '/srv/duckytwister/ops/recovery.mjs'
import { createRequire } from 'node:module'
const require = createRequire('/srv/duckytwister/server/package.json')
const [mode, version, filename] = process.argv.slice(1)
const build = require('../dist/build.json')
if (require('./package.json').version !== version || build.version !== version ||
    build.channel !== 'server' || build.origin !== '') throw Error('Unexpected image version or channel')
const dir = '/var/lib/duckytwister'
const db = dir + '/' + filename
const snapshot = '/tmp/snapshot.sqlite'
const copy = (databasePath, outputPath) => backupDatabase({ databasePath, outputPath, confirmPrivateLocation: true })
if (mode === 'export') {
  for (const name of await readdir(dir)) {
    // Older recovery.mjs left empty WAL files and SHM next to its deleted staging DB.
    const stage = dir + '/' + name
    if (/^[.]duckytwister-backup-[A-Za-z0-9]{6}$/.test(name) && (await lstat(stage)).isDirectory()) {
      for (const entry of await readdir(stage)) {
        const info = await lstat(stage + '/' + entry)
        if (!info.isFile() || !(entry === 'snapshot.sqlite-shm' ||
            (entry === 'snapshot.sqlite-wal' && info.size === 0))) throw Error('Unexpected staging content')
      }
      continue
    }
    if (![filename, filename + '-wal', filename + '-shm'].includes(name) ||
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


def helper(mode, volume, image_id, stream, filename=DB, version=VERSION):
    docker('run', '--rm', '--pull=never', '--network=none', '--no-healthcheck', '--user=node',
           '--cap-drop=ALL', '--security-opt=no-new-privileges', '-i',
           '--mount', f'type=volume,src={volume},dst={DATA}', '--entrypoint=node', image_id,
           '--input-type=module', '-e', HELPER, mode, version, filename,
           stdin=stream if mode == 'import' else None, stdout=stream if mode == 'export' else subprocess.PIPE)


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def check_db(path, *, legacy_seed=False):
    require(sqlite3.sqlite_version_info >= (3, 37), 'Python 需要 SQLite 3.37 或更高版本')
    db = sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)
    try:
        db.execute('PRAGMA trusted_schema=OFF')
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        require(TABLES[path.name] <= tables, f'{path.name} 数据库结构不符')
        # A native, pre-0.6 seed may not have any social tables yet. Never infer a
        # room type or create missing rows while checking a current deployment.
        if path.name == DB and (not legacy_seed or 'social_rooms' in tables):
            require(SOCIAL_TABLES <= tables,
                    '社交、媒体或协议表缺失，禁止用不完整快照恢复。缺少 ' + ', '.join(sorted(SOCIAL_TABLES - tables)))
            require(db.execute('SELECT count(*) FROM rooms WHERE owner_id=0').fetchone()[0] == 1,
                    '公共广场数量异常')
            require(not db.execute('''SELECT 1 FROM social_rooms r JOIN rooms b ON b.id=r.room_id
                WHERE r.closed=0 AND r.kind='group' AND NOT EXISTS (
                    SELECT 1 FROM social_members m WHERE m.room_id=r.room_id
                    AND m.user_id=b.owner_id AND m.role='owner') LIMIT 1''').fetchone(),
                    '群主和成员角色不一致')
            require(not db.execute('''SELECT 1 FROM social_rooms r JOIN social_members m ON m.room_id=r.room_id
                WHERE r.closed=1 OR (r.kind='direct' AND m.user_id NOT IN (r.low_id,r.high_id))
                LIMIT 1''').fetchone(), '关闭会话或私聊中存在无权成员')
            require(not db.execute('''SELECT 1 FROM social_rooms r JOIN social_members m ON m.room_id=r.room_id
                WHERE r.kind='direct' GROUP BY r.room_id HAVING count(*) <> 2 LIMIT 1''').fetchone(),
                    '有效私聊必须恰有两名成员')
            require(not db.execute('''SELECT 1 FROM friends f WHERE NOT EXISTS (
                SELECT 1 FROM friends other WHERE other.friend_id=f.user_id AND other.user_id=f.friend_id)
                LIMIT 1''').fetchone(), '好友关系不完整')
            require(not db.execute('''SELECT 1 FROM privacy_records p LEFT JOIN privacy_documents d
                ON d.digest=p.digest AND d.kind=p.kind AND d.version=p.version
                WHERE d.digest IS NULL LIMIT 1''').fetchone(), '协议记录未关联到原声明')
            counts = {name: db.execute('SELECT count(*) FROM ' + name).fetchone()[0]
                      for name in ('users', 'messages', 'friends', 'social_rooms', 'voices', 'privacy_records')}
            print('快照行数（好友关系按方向计）', json.dumps(counts, sort_keys=True))
        if path.name == 'relay.sqlite':
            columns = {row[1] for row in db.execute('PRAGMA table_info(cursor)')}
            require({'author', 'last'} <= columns, 'X 转发游标字段不符')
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


def export_bundle(path, project, work, roles=('chatdata',)):
    ids = containers(project, '--filter', 'label=com.docker.compose.service=chat')
    require(len(ids) == 1, '源项目必须有一个 chat 容器，可运行或已停止')
    mounts = json.loads(docker('inspect', '--format', '{{json .Mounts}}', ids[0]))
    chat_volume = next((m['Name'] for m in mounts if m['Destination'] == DATA and m['Type'] == 'volume'), '')
    require(re.fullmatch(re.escape(project) + r'_chatdata(?:_[0-9a-f]{32})?', chat_volume),
            'chat 未挂载预期的 Compose chatdata 卷')
    image_id = docker('inspect', '--format', '{{.Image}}', ids[0])
    require(docker('image', 'inspect', '--format', '{{.Id}}', IMAGE) == image_id, '运行镜像和当前版本标签不一致')
    names = [DATABASES[role] for role in roles]
    for role, filename in zip(roles, names):
        volume = chat_volume if role == 'chatdata' else project + '_' + role
        if role != 'chatdata' or volume != project + '_chatdata':
            # Inspect first: docker run --mount would silently create a missing volume.
            labels = json.loads(docker('volume', 'inspect', '--format', '{{json .Labels}}', volume))
            require(labels and labels.get('com.docker.compose.project') == project and
                    labels.get('com.docker.compose.volume') == role, f'{volume} 不属于预期的 Compose 项目')
        with (work / filename).open('xb') as stream:
            helper('export', volume, image_id, stream, filename)
        check_db(work / filename)
    docker('image', 'save', '--output', str(work / TAR), IMAGE)
    require(docker('image', 'inspect', '--format', '{{.Id}}', IMAGE) == image_id, '导出期间镜像已变更')
    files = [*names, TAR]
    manifest = {'format': MULTI if len(names) > 1 else FORMAT, 'version': VERSION,
                'image': IMAGE, 'imageId': image_id, 'sha256': {name: digest(work / name) for name in files}}
    if len(names) > 1:
        manifest['volumes'] = list(roles)
    # Exclusive creation also protects against a file appearing after the initial check.
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_BINARY', 0), 0o600), 'wb') as output:
        with ZipFile(output, 'w', ZIP_STORED) as archive:
            archive.writestr(META, json.dumps(manifest, sort_keys=True))
            for name in files:
                archive.write(work / name, name)
    print('导出完成。迁移包包含敏感数据，请通过可信渠道单独传递以下 SHA256。')
    print(digest(path))


def verify_bundle(path, expected, work):
    require(re.fullmatch('[a-fA-F0-9]{64}', expected) and digest(path) == expected.lower(), '迁移包 SHA256 不匹配')
    with ZipFile(path) as archive:
        require(META in archive.namelist() and
                all(entry.compress_type == ZIP_STORED for entry in archive.infolist()) and
                archive.getinfo(META).file_size <= 4096, '迁移包成员或格式错误')
        manifest = json.loads(archive.read(META))
        require(isinstance(manifest, dict) and manifest['version'] == VERSION and manifest['image'] == IMAGE and
                re.fullmatch('sha256:[a-f0-9]{64}', manifest['imageId']), '迁移包格式或应用版本不匹配')
        roles = manifest.get('volumes', ['chatdata'])
        require(isinstance(roles, list) and 'chatdata' in roles and len(roles) == len(set(roles)) and
                set(roles) <= DATABASES.keys() and manifest['format'] == (MULTI if len(roles) > 1 else FORMAT),
                '迁移包卷清单错误')
        files = [DATABASES[role] for role in roles] + [TAR]
        require(sorted(archive.namelist()) == sorted([META, *files]) and
                set(manifest['sha256']) == set(files), '迁移包成员或摘要清单错误')
        for name in files:
            target = work / name
            with archive.open(name) as src, target.open('xb') as dest:
                shutil.copyfileobj(src, dest, 1024 * 1024)
            require(digest(target) == manifest['sha256'][name], '迁移包内部文件校验失败')
    for role in roles:
        check_db(work / DATABASES[role])
    print('迁移包、版本、SQLite 完整性及外键检查通过。包含卷', ', '.join(roles))
    return manifest['imageId'], roles


def import_bundle(project, work, image_id, roles=('chatdata',)):
    volumes = {role: project + '_' + role for role in roles}
    require(not containers(project), '目标 Compose 项目已有容器，请使用全新项目名')
    present = set(docker('volume', 'ls', '-q').splitlines())
    require(present.isdisjoint(volumes.values()), '目标卷已存在，拒绝覆盖')
    existing = docker('image', 'ls', '--no-trunc', '--quiet', IMAGE)
    require(not existing or existing == image_id, '同名镜像已存在且内容不同，请先隔离旧版本')
    if not existing:
        docker('image', 'load', '--input', str(work / TAR))
    require(docker('image', 'inspect', '--format', '{{.Id}}', IMAGE) == image_id, '载入镜像 ID 不一致')
    # Docker may return an already existing volume on a concurrent create. Verify our unique label.
    label = 'duckytwister.migration'
    migration_id = uuid.uuid4().hex
    for role, volume in volumes.items():
        docker('volume', 'create', '--label', 'com.docker.compose.project=' + project,
               '--label', 'com.docker.compose.volume=' + role, '--label', label + '=' + migration_id, volume)
        labels = json.loads(docker('volume', 'inspect', '--format', '{{json .Labels}}', volume))
        require(labels and labels.get(label) == migration_id, '无法确认新卷归属，拒绝写入')
        filename = DATABASES[role]
        with (work / filename).open('rb') as stream:
            helper('import', volume, image_id, stream, filename)
    print('已恢复并校验新卷', ', '.join(volumes.values()), '。尚未启动服务，请核对目标机的专用配置。')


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
        check_db(work / DB, legacy_seed=True)
        image_id = docker('image', 'inspect', '--format', '{{.Id}}', IMAGE)
        import_bundle(project, work, image_id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    for action in ('export', 'check', 'import', 'seed'):
        sub = commands.add_parser(action)
        sub.add_argument('--file', required=True, help='Private absolute path outside the project (.sqlite for seed, .zip otherwise)')
        if action == 'export':
            sub.add_argument('--include-tickets', action='store_true', help='Include Tibo feedback.sqlite')
            sub.add_argument('--include-xcursor', action='store_true', help='Include X relay.sqlite')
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
            roles = ['chatdata']
            if args.include_tickets:
                roles.append('tickets')
            if args.include_xcursor:
                roles.append('xcursor')
            export_bundle(path, args.project, work, roles)
        else:
            image_id, roles = verify_bundle(path, args.sha256, work)
            if args.action == 'import':
                import_bundle(args.project, work, image_id, roles)


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f'Docker 命令失败（退出码 {error.returncode}），请检查上方提示。若已创建新卷，请保留现场并更换项目名重试。')
    except (OSError, ValueError, TypeError, KeyError, sqlite3.Error, BadZipFile) as error:
        sys.exit(f'迁移已停止，禁止使用未完成的包或卷。{error}')
