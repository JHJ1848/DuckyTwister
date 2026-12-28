# Smoke test the actual service ZIP in a new directory, including its npm lock file.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$folder = Join-Path $root 'output'
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$testRoot = Join-Path $folder ('server-package-' + [guid]::NewGuid().ToString('N'))
$zip = Join-Path $root 'artifacts\server\Ducky Twister-server-0.1.0.zip'
Expand-Archive -LiteralPath $zip -DestinationPath $testRoot
Push-Location -LiteralPath (Join-Path $testRoot 'Ducky Twister-server-0.1.0')
try {
    npm.cmd ci --prefix server --omit=dev --prefer-offline --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
    if (-not (Test-Path -LiteralPath '.\server\node_modules\sharp\package.json') -or
        -not (Test-Path -LiteralPath '.\server\node_modules\ws\package.json')) { throw 'Missing dependencies' }
    @'
import { createDuckyTwister } from './server/app.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
let service = createDuckyTwister({host: '127.0.0.1'})
let url = await service.listen(0)
async function api(path, token, body) {
  const headers = {origin: url}
  if (token) headers.authorization = 'Bearer ' + token
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json'
  const r = await fetch(url + path, {headers, method: body ? 'POST' : 'GET', body: body instanceof FormData ? body : JSON.stringify(body)})
  assert.equal(r.status, 200, path)
  if (r.headers.get('content-type') === 'image/webp') return (await r.arrayBuffer()).byteLength
  return r.json()
}
try {
  assert.deepEqual(await api('/api/health'),{ok:true,registration:'open'})
  assert.match(await (await fetch(url)).text(), /type="module"/)
  const a = await api('/api/register', '', {name:'qa-user-a',password:randomUUID()})
  const b = await api('/api/register', '', {name:'qa-user-b',password:randomUUID()})
  const {room} = await api('/api/rooms', a.token, {name:'package-check'})
  await api('/api/join', b.token, {code:room.code})
  const path = '/api/rooms/' + room.id + '/messages'
  const payload = new FormData()
  payload.set('text','isolated archive check')
  payload.set('image',new Blob([await readFile('dist/art/coast.webp')],{type:'image/webp'}),'fixture.webp')
  payload.set('clientId', randomUUID())
  const {message} = await api(path, a.token, payload)
  await service.close()
  service = createDuckyTwister({host: '127.0.0.1'})
  url = await service.listen(0)
  const saved = await api(path, b.token)
  assert.equal(saved.messages[0].text,message.text)
  const imagePath = path + '/' + message.id + '/image?size='
  const thumb = await api(imagePath+'thumb', b.token)
  const full = await api(imagePath+'full', b.token)
  assert(full > thumb && thumb > 0)
  console.log('ZIP passed: fresh install, 2 accounts, invite, image and text, persistent restart. Thumbnail/full bytes', thumb, full)
} finally {
  await service.close()
}
'@ | node.exe --input-type=module
    if ($LASTEXITCODE -ne 0) { throw 'Archive smoke test failed' }
} finally { Pop-Location }
$testDir = Get-Item -LiteralPath $testRoot -Force
if ($testDir.Parent.FullName -ne $folder -or $testDir.Name -notmatch '^server-package-[0-9a-f]{32}$' -or $testDir.LinkType -or $testDir.Parent.LinkType) { throw 'Unexpected extraction location' }
if ((Get-ChildItem -LiteralPath $testRoot -Recurse -Force | Where-Object LinkType)) { throw 'Unexpected links in extraction' }
Remove-Item -LiteralPath $testDir.FullName -Recurse -Force
