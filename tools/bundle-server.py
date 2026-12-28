"""Build a credential-free, platform-independent server distribution from an allowlist."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
artifacts = root / 'artifacts' / 'server'
artifacts.mkdir(parents=True, exist_ok=True)
out = artifacts / 'Ducky Twister-server-0.1.0.zip'
include = {
    'README.md': 'ops/README.md', 'Start-DuckyTwister.cmd': 'Start-DuckyTwister.cmd',
    'Dockerfile': 'Dockerfile', 'compose.yaml': 'compose.yaml', '.dockerignore': '.dockerignore',
}
for name in ['local.mjs', 'example.env', 'local.env.example', 'duckytwister.nginx.conf']:
    include['ops/' + name] = 'ops/' + name
for name in ['app.js', 'auth.js', 'config.js', 'main.js', 'realtime.js', 'input.js', 'store.js', 'schema.sql',
             'README.md', 'package.json', 'package-lock.json']:
    include['server/' + name] = 'server/' + name
for file in (root / 'dist').rglob('*'):
    if not file.is_file():
        continue
    if file.is_symlink() or file.suffix.lower() not in {'.js', '.css', '.png', '.webp', '.html', '.svg', '.webmanifest', '.txt'}:
        raise ValueError(f'Unexpected build output: {file.name}')
    rel = file.relative_to(root).as_posix()
    include[rel] = rel
if 'dist/index.html' not in include:
    raise SystemExit('Build dist first.')
prefix = 'Ducky Twister-server-0.1.0/'
with ZipFile(out, 'w', ZIP_DEFLATED, compresslevel=9) as z:
    for target, source in sorted(include.items()):
        z.write(root / source, prefix + target)
with ZipFile(out) as z:
    assert z.testzip() is None
    assert sorted(z.namelist()) == sorted(prefix + name for name in include)
    for target, source in include.items():
        assert z.read(prefix + target) == (root / source).read_bytes()
print(out, len(include), 'files, SHA256', sha256(out.read_bytes()).hexdigest())
