"""Assemble local, pre-release review files only. Never walk the whole workspace."""
import argparse
from pathlib import Path, PurePosixPath
from hashlib import sha256
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED
from shutil import copyfile
import json

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--apps-only', action='store_true', help='Skip the server, Xcode project and review files')
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
out = root / 'artifacts'
release=json.loads((root/'release.json').read_text(encoding='utf-8'))
version=release['version']
prefix = f"Ducky Twister-apps-{version}-{release['track']}-{release['build']}"
build = json.loads((root / 'dist/build.json').read_text(encoding='utf-8'))
if build.get('version') != version or any(build.get(k)!=release[k] for k in ('build','track')) or build.get('channel') != 'candidate' or not build.get('origin'):
    raise ValueError('Build candidate clients before preparing the review.')
installer = f'windows/Ducky Twister-{version}-windows-x64.exe'
archives = {
    f'windows/Ducky Twister-{version}-windows-x64-portable.zip': {'site/': root / 'dist'},
    f'android/Ducky Twister-{version}-preview.apk': {'assets/': root / 'dist'},
}
apps = sorted([installer, *archives, '开始使用.txt','太鸟转转转用户功能手册.html'])
if not args.apps_only:
    archives[f'ios/Ducky Twister-iOS-{version}-project.zip'] = {f'Ducky Twister-iOS-{version}/Web/': root / 'dist'}
    server = f'Ducky Twister-server-{version}'
    archives[f'server/{server}.zip'] = {
        f'{server}/dist/': root / 'output/server-web',
        f'{server}/local-web/': root / 'output/local-web',
    }


def check_site(z, site, directory):
    pages = {site + page.relative_to(directory).as_posix(): page for page in directory.rglob('*') if page.is_file()}
    if site + 'index.html' not in pages or {p for p in z.namelist() if p.startswith(site) and not p.endswith('/')} != pages.keys():
        raise ValueError(f'Unexpected or missing web resources in {z.filename}: {site}')
    for target, page in pages.items():
        if z.read(target) != page.read_bytes():
            raise ValueError(f'Outdated web asset in {z.filename}: {target}')


for name, sites in archives.items():
    with ZipFile(out / name) as z:
        if z.testzip() is not None or len(set(z.namelist())) != len(z.namelist()):
            raise ValueError(f'{name} is incomplete or contains duplicate entries')
        for member in z.namelist():
            item = PurePosixPath(member)
            if not name.startswith('server/') and {'server', 'ops', 'local-web'}.intersection(p.lower() for p in item.parts):
                raise ValueError(f'Unexpected server content in {name}: {member}')
            if (item.is_absolute() or ':' in member or '\\' in member
                    or {'..', '.env', '.cache', 'node_modules', '.signing', 'data', '.git', 'private', 'mailbox'}.intersection(p.lower() for p in item.parts)
                    or (item.suffix.lower() == '.env' and member != f'Ducky Twister-server-{version}/ops/example.env')
                    or item.suffix.lower() in {'.key', '.p12', '.jks', '.pem', '.sqlite', '.pfx', '.keystore'}):
                raise ValueError(f'Unexpected archive member {member}')
        for site, directory in sites.items():
            check_site(z, site, directory)
        if name.startswith('server/'):
            for part in (root / 'server').glob('*.js'):
                if z.read(f'Ducky Twister-server-{version}/server/{part.name}') != part.read_bytes():
                    raise ValueError('Outdated server payload')
        print('Checked', name, 'entries', len(z.namelist()))

copyfile(root / 'ops/review.txt', out / '开始使用.txt')
files = apps.copy()
if not args.apps_only:
    (out / 'review').mkdir(exist_ok=True)
    reports = [f'review/release-{version}.md','review/privacy-storage.md','review/drag-safety-06.md',
               'review/manual-check-06.md','review/performance-0.6.md','review/migration-0.6.md',
               'review/部署与迁移手册.md','review/协议与存储说明草案.md','review/太鸟转转转用户功能手册.md']
    for report in reports:
        original = (root / 'docs' / Path(report).name).read_text(encoding='utf8')
        linked = original.replace('../artifacts/review/', './').replace('](tibo.md)', '](../../docs/tibo.md)')
        for folder in ('ops', 'server', 'docs'):
            linked = linked.replace(f'](../{folder}/', f'](../../{folder}/')
        (out/report).write_text(linked, encoding='utf8')
    screens = ['performance-06/upload-concurrent.json', 'guide06/01-desktop.png','guide06/02-mobile.png','guide06/03-manual.png','guide06/04-upgraded.png',
               'guide06/walkthrough.webm','drag-06/T03-drag.webm','drag-06/draft.png','manual-06/T17-phone.webm',
               'manual-06/T17-desktop.webm','emoji-stability-06/clicks.json','emoji-stability-06/360x740.webm',
               'voice/T06-T07.md','voice/06-direct-checks.json','voice/06-limit-checks.json','voice/06-denied.png',
               'social-06/06-group.png','social-06/07-confirm-share.png','social-06/09-admin.png','social-06/Desktop-social.webm',
               'social-06/Phone-social.webm','drag-safety-06/T04.webm','drag-safety-06/T04-mid-drag.webm',
               'performance-06/final-mobile-typing-names.png']
    screens += ['manual-06/'+item for item in ('01-add.png','02-incoming.png','03-friends.png','04-desktop-chat.png',
              '05-mobile-chat.png','06-denied.png','07-recovered.png','08-playback.png','09-clear-confirm.png','10-cleared.png','11-history-search.png')]
    files = sorted([*apps, *archives.keys(), *reports, *('review/' + item for item in screens),
                    f'server/Ducky Twister-Docker-{version}-linux-amd64.zip'])
    files = sorted(set(files))
for filename in files:
    path = out / filename
    if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(out) or not path.stat().st_size:
        raise ValueError(f'Unavailable file {filename}')


def digest(name):
    return sha256((out / name).read_bytes()).hexdigest()


def manifest(files):
    return ''.join(digest(name) + '  ' + name + '\n' for name in files)


bundle = prefix + '.zip'
with ZipFile(out / bundle, 'w', ZIP_DEFLATED, compresslevel=9) as z:
    for name in apps:
        compression = ZIP_DEFLATED if name.endswith(('.txt', '.md','.html')) else ZIP_STORED
        z.write(out / name, prefix + '/' + name, compress_type=compression)
    z.writestr(prefix + '/SHA256SUMS.txt', manifest(apps).encode())
with ZipFile(out / bundle) as z:
    if z.testzip() is not None or len(z.namelist()) != len(apps) + 1:
        raise ValueError('Review bundle CRC failed')
    for name in apps:
        if sha256(z.read(prefix + '/' + name)).hexdigest() != digest(name):
            raise ValueError(f'Bad bundled item {name}')
(out / (bundle + '.sha256')).write_text(manifest([bundle]), encoding='utf-8', newline='\n')
if not args.apps_only:
    (out / (prefix+'-SHA256SUMS.txt')).write_text(manifest(sorted([*files, bundle])), encoding='utf-8', newline='\n')
print('Complete', out / bundle, (out / bundle).stat().st_size, 'bytes', digest(bundle))
