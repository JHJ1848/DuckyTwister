"""Build a credential-free, platform-independent server distribution from an allowlist."""
from hashlib import sha256
import json
import argparse
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--docker', action='store_true', help='Also export the verified Linux x64 image into an offline deployment ZIP')
parser.add_argument('--transition', action='store_true', help='Keep previous same-version artifacts and use a build-specific chat image tag')
parser.add_argument('--chat-only', action='store_true', help='Ship only chat and migration tools, without optional worker images or configs')
args = parser.parse_args()
release=json.loads((root/'release.json').read_text(encoding='utf-8'))
build=release['build']
assert type(build) is int and 0 < build <= 65535
artifacts = root / 'artifacts' / (f'transition-{build}' if args.transition else '') / 'server'
artifacts.mkdir(parents=True, exist_ok=True)
version = json.loads((root / 'server/package.json').read_text(encoding='utf-8'))['version']
out = artifacts / f'Ducky Twister-server-{version}.zip'
default_tag = 'duckytwister-chat:' + version
tag = default_tag + (f'-{build}' if args.transition else '')
include = {
    '查看验证码.cmd': '查看验证码.cmd', 'README.md': 'ops/README.md', 'docs/mail.md': 'docs/mail.md', 'Start-DuckyTwister.cmd': 'Start-DuckyTwister.cmd',
    'Dockerfile': 'Dockerfile', 'compose.yaml': 'compose.yaml', '.dockerignore': '.dockerignore',
    'docs/recovery.md': 'docs/recovery.md',
}
extras = ['compose.tibo.yaml','compose.model.yaml','compose.tibo-egress.yaml','ops/tibo-nodes.py','ops/mihomo.Dockerfile','ops/tibo-image.Dockerfile','tools/tibo-admin.py','tools/Tibo.cmd','compose.x.yaml','ops/empty-updates.json',
          'docs/tibo.md','docs/updates.md','docs/compat-admin.md','docs/github-feed.md','docs/部署与迁移手册.md','docs/migration-0.6.md','docs/privacy-storage.md','docs/协议与存储说明草案.md','bot/README.md','tools/release-store.mjs','release.json']
for path in extras + ['x-relay/index.mjs', 'x-relay/Dockerfile', 'x-relay/.dockerignore']:
    include[path] = path
for item in ['main.mjs','config.mjs','policy.mjs','queue.mjs','gateway.mjs','model.mjs','behavior.mjs','maintain.mjs','cli.mjs',
             'SOUL.md','help.json','defaults.json','Dockerfile','.dockerignore']:
    include['bot/'+item] = 'bot/'+item
for name in ['docker-migrate.py', 'docker-upgrade.py', 'docker-upgrade.md', 'docker-migration.md', 'local.mjs', 'preview.mjs', 'inbox.mjs', 'recovery.mjs', 'simulate-mail.py', 'qq-mail-setup.pyw', 'mail.env.example', 'example.env', 'local.env.example', 'duckytwister.nginx.conf', 'duckytwister.service']:
    include['ops/' + name] = 'ops/' + name
for name in ['app.js','social.js','social.sql','lifecycle.js','lifecycle.sql','bot.js','tibo.png', 'auth.js', 'config.js', 'main.js', 'mailer.js', 'verification.js', 'realtime.js', 'input.js', 'store.js', 'voice.js', 'search.js', 'stickers.js', 'schema.sql',
             'README.md', 'package.json', 'package-lock.json', 'moderation.js', 'metrics.js', 'updates.js', 'compatibility.js', 'compat-check.js', 'mail-template.json']:
    include['server/' + name] = 'server/' + name
for label, folder, channel in [('dist', 'server-web', 'server'), ('local-web', 'local-web', 'preview')]:
    directory = root / 'output' / folder
    metadata = directory / 'build.json'
    if (not all((directory / name).is_file() for name in ('index.html', 'build.json', 'THIRD-PARTY-NOTICES.txt'))
            or json.loads(metadata.read_text(encoding='utf-8')) != {'version': version, 'channel': channel, 'origin': '', **{key: release[key] for key in ('build','track')}}):
        raise SystemExit(f'Run npm run build:{folder.split("-")[0]} before preparing the server bundle.')
    for file in directory.rglob('*'):
        if not file.is_file():
            continue
        if file.is_symlink() or (file not in (directory / 'build.json',directory / 'update-public.json') and file.suffix.lower() not in {'.js', '.css', '.png', '.webp', '.html', '.svg', '.ico', '.webmanifest', '.txt'}):
            raise ValueError(f'Unexpected build output: {file.name}')
        include[label + '/' + file.relative_to(directory).as_posix()] = file.relative_to(root).as_posix()
if args.chat_only:
    extras = [name for name in extras if not name.startswith(('compose.', 'bot/', 'tools/Tibo', 'tools/tibo', 'ops/tibo', 'ops/mihomo', 'docs/tibo'))]
    include = {k: v for k, v in include.items() if not k.startswith(('bot/', 'x-relay/', 'compose.tibo', 'compose.x.', 'compose.model.', 'tools/Tibo', 'tools/tibo', 'ops/tibo', 'ops/mihomo', 'docs/tibo'))}
def content(source):
    data=(root/source).read_bytes()
    if args.transition and source in ('compose.yaml','ops/docker-start.md','ops/docker-migration.md'):
        data=data.replace(default_tag.encode(),tag.encode())
    return data

if args.transition:
    image_ref = root / 'output' / 'image-tag.txt'
    image_ref.write_text(tag+'\n',encoding='ascii')
    include['image-tag.txt']='output/image-tag.txt'
    extras.append('image-tag.txt')
prefix = out.stem + '/'
with ZipFile(out, 'w', ZIP_DEFLATED, compresslevel=9) as z:
    for target, source in sorted(include.items()):
        path = root / source
        if path.is_symlink() or not path.resolve().is_relative_to(root):
            raise ValueError(f'Unexpected source: {source}')
        z.writestr(prefix + target,content(source))
with ZipFile(out) as z:
    assert z.testzip() is None
    assert sorted(z.namelist()) == sorted(prefix + name for name in include)
    for target, source in include.items():
        assert z.read(prefix + target) == content(source)
digest = sha256(out.read_bytes()).hexdigest()
out.with_suffix('.zip.sha256').write_text(f'{digest}  {out.name}\n', encoding='utf-8', newline='\n')
print(out, len(include), 'files, SHA256', digest)

if args.docker:
    def docker(*argv):
        return subprocess.check_output(['docker', *argv], text=True).strip()

    info = json.loads(docker('image', 'inspect', tag))[0]
    if (info['Os'], info['Architecture']) != ('linux', 'amd64'):
        raise ValueError('Expected the linux/amd64 deployment image')
    # Bind the offline image to the exact runtime files being delivered.
    runtime = {p: sha256((root / src).read_bytes()).hexdigest() for p, src in include.items()
               if p.startswith('dist/') or p == 'ops/recovery.mjs' or
               (p.startswith('server/') and not p.endswith('.md'))}
    probe = """const fs=require('node:fs'), crypto=require('node:crypto')
    for (const [file,digest] of Object.entries(JSON.parse(process.argv[1]))) {
      if (crypto.createHash('sha256').update(fs.readFileSync('../'+file)).digest('hex')!==digest) process.exit(1)
    }
    """
    docker('run','--rm','--network=none','--read-only','--entrypoint=node',info['Id'],
           '-e',probe,json.dumps(runtime, separators=(',',':')))
    name = f'Ducky Twister-Docker-{version}-linux-amd64'
    target = artifacts / (name + '.zip')
    with tempfile.TemporaryDirectory(dir=artifacts) as tmp:
        archive = Path(tmp) / 'image.tar'
        workers = {} if args.chat_only else {'bot':'duckytwister-tibo:'+version,'x-relay':'duckytwister-x-relay:'+version}
        for folder, image in workers.items():
            files={p.split('/',1)[1]:sha256((root/src).read_bytes()).hexdigest() for p,src in include.items()
                   if p.startswith(folder+'/') and not p.endswith(('Dockerfile','.dockerignore','README.md'))}
            docker('run','--rm','--network=none','--read-only','--entrypoint=node',image,
                   '-e',probe.replace('../','./'),json.dumps(files))
        docker('image','save','--output',str(archive),tag,*workers.values())
        if docker('image','inspect','--format','{{.Id}}',tag) != info['Id']:
            raise ValueError('Image changed during export')
        with ZipFile(target, 'w', ZIP_DEFLATED, compresslevel=2) as z:
            z.write(archive, name+'/image.tar')
            for item in (*extras,'compose.yaml','ops/example.env','ops/mail.env.example','ops/docker-migrate.py',
                         'ops/docker-migration.md','ops/docker-upgrade.py','ops/docker-upgrade.md','ops/duckytwister.nginx.conf','ops/recovery.mjs',
                         'server/package.json','docs/mail.md','docs/recovery.md'):
                z.writestr(name+'/'+item,content(include[item]))
            z.writestr(name+'/README.md',content('ops/docker-start.md'))
            z.writestr(name+'/image-id.txt',info['Id']+'\n')
    with ZipFile(target) as z:
        if z.testzip() is not None:
            raise ValueError('Offline Docker archive failed CRC')
    with target.open('rb') as f:
        h = sha256()
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    target.with_suffix('.zip.sha256').write_text(f'{h.hexdigest()}  {target.name}\n',encoding='utf-8')
    print(target, target.stat().st_size, 'bytes, SHA256', h.hexdigest())
