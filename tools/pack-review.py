"""Assemble local, pre-release review files only. Never walk the whole workspace."""
from pathlib import Path, PurePosixPath
from hashlib import sha256
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED
from shutil import copyfile

root = Path(__file__).resolve().parents[1]
out = root / 'artifacts'
version = '0.1.0'
prefix = f'Ducky Twister-{version}-preview'
installer = f'windows/Ducky Twister-{version}-windows-x64.exe'
archives = {
    f'windows/Ducky Twister-{version}-windows-x64-portable.zip': 'site/',
    f'android/Ducky Twister-{version}-preview.apk': 'assets/',
    f'ios/Ducky Twister-iOS-{version}-project.zip': f'Ducky Twister-iOS-{version}/Web/',
    f'server/Ducky Twister-server-{version}.zip': f'Ducky Twister-server-{version}/dist/',
}
pages = sorted(f for f in (root / 'dist').rglob('*') if f.is_file())
if not pages or not (root / 'dist/index.html').is_file():
    raise ValueError('Build the site before preparing the review.')
for name, site in archives.items():
    with ZipFile(out / name) as z:
        if z.testzip() is not None or len(set(z.namelist())) != len(z.namelist()):
            raise ValueError(f'{name} is incomplete or contains duplicate entries')
        for member in z.namelist():
            item = PurePosixPath(member)
            if (item.is_absolute() or ':' in member or '\\' in member
                    or {'..', '.env', '.cache', 'node_modules', '.signing', 'data', '.git'}.intersection(item.parts)
                    or item.suffix.lower() in {'.key', '.p12', '.jks', '.pem', '.sqlite', '.pfx', '.keystore'}):
                raise ValueError(f'Unexpected archive member {member}')
        for page in pages:
            target = site + page.relative_to(root / 'dist').as_posix()
            if z.read(target) != page.read_bytes():
                raise ValueError(f'Outdated web asset in {name}: {target}')
        if name.startswith('server/'):
            for part in (root / 'server').glob('*.js'):
                if z.read(f'Ducky Twister-server-{version}/server/{part.name}') != part.read_bytes():
                    raise ValueError('Outdated server payload')
        if name.startswith('ios/'):
            for item in z.namelist():
                if not item.endswith('/') and z.read(item) != (root / 'clients/ios' / item.split('/', 1)[1]).read_bytes():
                    raise ValueError(f'iOS resource mismatch: {item}')
        print('Checked', name, 'entries', len(z.namelist()), 'matching web files', len(pages))

copyfile(root / 'ops/review.txt', out / '开始使用.txt')
screens = ['Ducky Twister-layout.png', 'Ducky Twister-preview.html', 'Desktop-dark.png', 'Desktop-light.png',
           'Phone-dark-WebKit.png', 'Phone-light-WebKit.png', 'Phone-rooms-WebKit.png']
# Only manually reviewed captures of the isolated emulator are eligible.
for candidate in ['Android-preview.png', 'Android-chat.png']:
    if (out / 'review' / candidate).is_file():
        screens.append(candidate)
files = sorted([installer, *archives.keys(), '开始使用.txt', *('review/' + item for item in screens)])
for filename in files:
    path = out / filename
    if not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(out) or not path.stat().st_size:
        raise ValueError(f'Unavailable file {filename}')

def digest(name):
    return sha256((out / name).read_bytes()).hexdigest()

manifest = ''.join(digest(name) + '  ' + name + '\n' for name in files)
bundle = prefix + '.zip'
with ZipFile(out / bundle, 'w', ZIP_DEFLATED, compresslevel=9) as z:
    for name in files:
        compression = ZIP_DEFLATED if name.endswith(('.txt', '.html')) else ZIP_STORED
        z.write(out / name, prefix + '/' + name, compress_type=compression)
    z.writestr(prefix + '/SHA256SUMS.txt', manifest.encode())
with ZipFile(out / bundle) as z:
    if z.testzip() is not None or len(z.namelist()) != len(files) + 1:
        raise ValueError('Review bundle CRC failed')
    for name in files:
        if sha256(z.read(prefix + '/' + name)).hexdigest() != digest(name):
            raise ValueError(f'Bad bundled item {name}')
(out / 'SHA256SUMS.txt').write_text(manifest + digest(bundle) + '  ' + bundle + '\n', encoding='utf-8')
print('Complete', out / bundle, (out / bundle).stat().st_size, 'bytes', digest(bundle))
