# Smoke test the actual service ZIP in a new directory, including its npm lock file.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$packageDir = 'Ducky Twister-server-' + $package.version
$folder = Join-Path $root 'output'
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$testRoot = Join-Path $folder ('server-package-' + [guid]::NewGuid().ToString('N'))
$zip = Join-Path $root ('artifacts\server\' + $packageDir + '.zip')
Expand-Archive -LiteralPath $zip -DestinationPath $testRoot
Push-Location -LiteralPath (Join-Path $testRoot $packageDir)
try {
    npm.cmd ci --prefix server --omit=dev --prefer-offline --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed' }
    if (-not (Test-Path -LiteralPath '.\server\node_modules\sharp\package.json') -or
        -not (Test-Path -LiteralPath '.\server\node_modules\ws\package.json')) { throw 'Missing dependencies' }
    @'
import { createDuckyTwister } from './server/app.js'
import { previewWeb } from './ops/preview.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
const outboxDir = resolve('private/mailbox')
let service = createDuckyTwister({host: '127.0.0.1', webDir:previewWeb(), mail:{mode:'local',outboxDir}})
let url = await service.listen(0)
async function api(path, token, body, expected = path.endsWith('/email-code') ? 202 : 200, method = body ? 'POST' : 'GET') {
  const headers = {origin: url}
  if (token) headers.authorization = 'Bearer ' + token
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json'
  const r = await fetch(url + path, {headers, method, body: body instanceof FormData ? body : JSON.stringify(body)})
  assert.equal(r.status, expected, path)
  if (r.headers.get('content-type') === 'image/webp') return (await r.arrayBuffer()).byteLength
  return r.json()
}
try {
  assert.deepEqual(await api('/api/health'),{ok:true,registration:'open',emailVerification:'local'})
  const localMetadata = await (await fetch(url+'/build.json')).json()
  assert.equal(localMetadata.origin, '')
  assert.equal(localMetadata.channel, 'preview')
  assert.match(await (await fetch(url)).text(), /type="module"/)
  async function register(name){
    const email=name+'@example.org'
    await api('/api/registration/email-code','',{email})
    const key=createHash('sha256').update(email).digest('hex')
    const {code}=JSON.parse(await readFile(resolve(outboxDir,key+'.json'),'utf8'))
    return api('/api/register','',{email,code,name,password:randomUUID(),gender:'private',avatar:12})
  }
  const a = await register('qa-user-a')
  const b = await register('qa-user-b')
  const aRooms = (await api('/api/rooms',a.token)).rooms
  const bRooms = (await api('/api/rooms',b.token)).rooms
  assert.equal(aRooms.length,1)
  assert.equal(bRooms.length,1)
  assert.equal(aRooms[0].isPlaza,true)
  assert.equal(bRooms[0].isPlaza,true)
  assert.equal(aRooms[0].id,bRooms[0].id)
  const roomId = aRooms[0].id
  assert.equal((await api('/api/rooms',a.token,{name:'forbidden-room'},403)).code,'PLAZA_ONLY')
  assert.equal((await api('/api/join',b.token,{code:'NOT-A-ROOM'},403)).code,'PLAZA_ONLY')
  const path = '/api/rooms/' + roomId + '/messages'
  const textForm = new FormData()
  textForm.set('text','persistent text check')
  textForm.set('clientId',randomUUID())
  const {message:textMessage} = await api(path, a.token, textForm)
  const photoForm = new FormData()
  photoForm.set('text','persistent photo check')
  photoForm.set('image',new Blob([await readFile('dist/art/coast.webp')],{type:'image/webp'}),'fixture.webp')
  photoForm.set('clientId', randomUUID())
  const {message:photoMessage} = await api(path, a.token, photoForm)
  const recallPath = path + '/' + textMessage.id + '/recall'
  assert.equal((await api(recallPath,b.token,undefined,403,'POST')).code,'AUTHOR_ONLY')
  const recalled = await api(recallPath,a.token,undefined,200,'POST')
  assert.equal(recalled.message.recalled,true)
  assert.equal(recalled.message.text,'')
  assert.equal(recalled.message.image,null)
  await service.close()
  service = createDuckyTwister({host: '127.0.0.1'})
  url = await service.listen(0)
  assert.equal((await api('/api/me',b.token)).user.name,'qa-user-b')
  const saved = await api(path+'?after=0&limit=80', b.token)
  const persisted = saved.messages
  assert.equal(persisted.find(row=>row.id===textMessage.id).recalled,true)
  assert.equal(persisted.find(row=>row.id===textMessage.id).text,'')
  assert.equal(persisted.find(row=>row.id===photoMessage.id).text,photoMessage.text)
  const imagePath = path + '/' + photoMessage.id + '/image?size='
  const thumb = await api(imagePath+'thumb', b.token)
  const full = await api(imagePath+'full', b.token)
  assert(full > thumb && thumb > 0)
  console.log('ZIP passed: fresh install, 2 verified private-gender accounts, single plaza, text/photo persistence, permissions and self-recall. Thumbnail/full bytes', thumb, full)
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
