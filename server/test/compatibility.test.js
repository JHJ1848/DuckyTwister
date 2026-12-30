import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { createDuckyTwister } from '../app.js'
import { checkDraft } from '../compatibility.js'
import { publishedUpdates } from '../updates.js'

const hash = data => createHash('sha256').update(data).digest('hex')
const client = (build, protocol = 5) => 'windows/x64/beta/' + build + '/' + protocol

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ducky-compat-'))
  const app = createDuckyTwister({ dataDir: join(dir, 'db'), updatesDir: dir })
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }) })
  const base = await app.listen(0)
  const { db } = app
  const token = randomBytes(32).toString('base64url')
  db.prepare("INSERT INTO users(id,name,name_key,avatar,gender,salt,password_hash,created_at) VALUES(1,'test','test',0,'private',X'00',X'00',?)")
    .run(Date.now())
  const roomId = db.prepare('SELECT id FROM rooms WHERE owner_id=0').get().id
  db.prepare('INSERT INTO members(room_id,user_id) VALUES(?,1)').run(roomId)
  db.prepare('INSERT INTO verified_emails VALUES(?,1)').run(randomUUID())
  db.prepare('INSERT INTO sessions VALUES(?,1,?)').run(hash(token), Date.now() + 60000)

  async function swap(name, data) {
    const temp = join(dir, randomUUID())
    await writeFile(temp, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
    await rename(temp, join(dir, name))
  }
  const manifest = { schema: 2, tracks: { beta: {} }, revoked: [] }
  const rules = []
  for (const platform of ['windows', 'android']) {
    const bytes = Buffer.from('fixture-' + platform)
    const meta = { track: 'beta', build: 110, version: '0.6.0', size: bytes.length, sha256: hash(bytes),
      publishedAt: '2026-12-31T01:02:03Z', notes: ['测试升级'] }
    manifest.tracks.beta[platform] = meta
    await swap('DuckyTwister-beta-0.6.0.110.' + (platform === 'windows' ? 'exe' : 'apk'), bytes)
    rules.push({ platform, arch: platform === 'windows' ? 'x64' : 'universal', track: 'beta',
      minBuild: 108, disabled: [109], protocolMin: 4, protocolMax: 5,
      target: { build: 110, sha256: meta.sha256, protocol: 5 } })
  }
  await swap('latest.json', manifest)
  const policy = (rows = rules, missing = 'block') => swap('compatibility.json', { schema: 1, missing, rules: rows })
  const call = (path, info, init = {}) => fetch(base + '/api/' + path, {
    ...init, headers: { Authorization: 'Bearer ' + token, ...(info && { 'X-Ducky-Client': info }), ...init.headers },
  })
  const check = (build, override) => call('compatibility?' + new URLSearchParams({
    platform: 'windows', arch: 'x64', track: 'beta', build, protocol: 5, version: '0.6.0', ...override,
  })).then(r => r.json())
  async function connect(info) {
    const url = base.replace('http:', 'ws:') + '/ws' + (info ? '?client=' + encodeURIComponent(info) : '')
    const ws = new WebSocket(url)
    const messages = []
    ws.on('message', bytes => messages.push(JSON.parse(bytes)))
    const closed = once(ws, 'close').then(([code]) => code)
    await once(ws, 'open')
    const send = frame => ws.send(JSON.stringify(frame))
    send({ type: 'auth', token, textV1: true, imV5: true })
    const wait = async type => {
      const signal = AbortSignal.timeout(4000)
      while (!messages.some(m => m.type === type)) await once(ws, 'message', { signal })
      return messages.splice(messages.findIndex(m => m.type === type), 1)[0]
    }
    return { send, wait, closed, messages }
  }
  return { dir, call, check, connect, db, roomId, rules, manifest, policy, swap }
}

test('T35 构建上下限、禁用、协议和灰度在业务之前生效，渠道、平台和架构隔离', async t => {
  const { policy, check, call, rules, manifest } = await sandbox(t)
  assert.equal((await call('me')).status, 200)
  await policy()
  for (const [build, reason] of [[107, 'minimum'], [108, 'compatible'], [109, 'disabled'], [110, 'compatible'], [111, 'compatible']]) {
    const actual = await check(build)
    assert.equal(actual.reason, reason)
    assert.equal(actual.minBuild, 108)
    assert.equal(actual.status, reason === 'compatible' ? 'compatible' : 'required')
    assert.deepEqual(actual.update, build < 110 ? manifest.tracks.beta.windows : null)
    const response = await call('me', client(build))
    assert.equal(response.status, reason === 'compatible' ? 200 : 426)
    if (response.status === 426) assert.deepEqual(await response.json(), { code: 'UPGRADE_REQUIRED', ...actual })
  }
  assert.equal((await check(108, { protocol: 3 })).reason, 'protocol')
  assert.equal((await check(108, { protocol: 6 })).status, 'blocked')
  assert.equal((await check(108, { protocol: 6 })).update, null)
  assert.equal((await check(107, { version: '0.7.0' })).update, null)
  assert.equal((await check(107, { track: 'stable' })).update, null)
  assert.equal((await check(107, { arch: 'arm64' })).status, 'compatible')
  assert.equal((await check(107, { track: 'unknown' })).reason, 'invalid')
  assert.deepEqual((await check(107, { platform: 'android', arch: 'universal' })).update, manifest.tracks.beta.android)
  assert.equal((await call('login', client(107), { method: 'POST', body: 'not valid JSON' })).status, 426)
  assert.equal((await call('me', 'invalid')).status, 426)
  assert.equal((await call('me')).status, 426)
  const preflight = await call('me', null, { method: 'OPTIONS', headers: { Origin: 'https://app.duckytwister.local' } })
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /X-Ducky-Client/)
  await policy([{ ...rules[0], rollout: 50 }])
  const sample = [false, true].map(enabled => {
    for (let i = 0; ; i++) {
      const id = 'isolated-' + i
      if ((parseInt(hash(id).slice(0, 8), 16) % 100 < 50) === enabled) return id
    }
  })
  for (const [i, instance] of sample.entries()) {
    const decision = await check(107, { instance })
    assert.equal(decision.status, i ? 'required' : 'compatible')
    assert.equal((await call('me', client(107), { headers: { 'X-Ducky-Instance': instance } })).status, i ? 426 : 200)
  }
})

test('T36 在线推送、升级通路、旧端直连与热回退，拦截帧不得落库', { timeout: 12000 }, async t => {
  const { call, connect, db, policy, rules, roomId } = await sandbox(t)
  const idle = await connect(client(107))
  const active = await connect(client(108))
  const newer = await connect(client(110))
  await Promise.all([idle, active, newer].map(ws => ws.wait('ready')))
  await policy()
  assert.equal((await idle.wait('upgrade')).reason, 'minimum')
  assert.equal(await idle.closed, 4406)
  assert.equal((await newer.wait('upgrade')).status, 'compatible')
  assert.equal((await active.wait('upgrade')).status, 'compatible')
  await policy([{ ...rules[0], minBuild: 109 }])
  active.send({ type: 'post', roomId, text: 'rejected', clientId: randomUUID() })
  assert.equal((await active.wait('upgrade')).status, 'required')
  assert.equal(await active.closed, 4406)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM messages').get().n, 0)
  for (const info of [undefined, client(107)]) {
    const onceMore = await connect(info)
    assert.equal((await onceMore.wait('upgrade')).reason, info ? 'minimum' : 'missing')
    assert.equal(await onceMore.closed, 4406)
    assert.ok(!onceMore.messages.some(m => m.type === 'ready'))
  }
  assert.equal((await call('updates/windows?track=beta&version=0.6.0&build=108', client(108))).status, 200)
  assert.equal(await (await call('updates/windows/beta/0.6.0.110.exe')).text(), 'fixture-windows')
  assert.equal((await call('updates/windows')).status, 200)
  await policy([], 'allow')
  assert.equal((await call('me', client(108))).status, 200)
  assert.equal((await call('me')).status, 200)
  assert.equal((await (await connect()).wait('ready')).imV5, true)
})

test('T37 损坏、更换、撤包与缺清单不发出安装要求，坏策略无法清除门禁', async t => {
  const { check, call, policy, manifest, swap, dir, rules } = await sandbox(t)
  await policy()
  assert.equal((await check(107)).status, 'required')
  const updates = publishedUpdates(dir)
  await swap('compatibility.next.json', { schema: 1, missing: 'block', rules })
  assert.equal((await checkDraft(dir, updates)).checked.length, 2)
  const file = 'DuckyTwister-beta-0.6.0.110.exe'
  await swap(file, 'fixture-WINDOWS')
  await assert.rejects(checkDraft(dir, updates))
  assert.equal((await check(107)).status, 'blocked')
  assert.equal((await call('updates/windows/beta/0.6.0.110.exe')).status, 503)
  await swap('latest.json', { ...manifest, revoked: ['beta-110'] })
  assert.equal((await check(107)).update, null)
  assert.equal((await check(110)).status, 'compatible')
  assert.equal((await call('updates/windows/beta/0.6.0.110.exe')).status, 404)
  await rm(join(dir, 'latest.json'))
  assert.equal((await check(107)).status, 'blocked')
  await swap('latest.json', '{')
  assert.equal((await check(107)).status, 'blocked')
  await swap(file, 'fixture-windows')
  await swap('latest.json', manifest)
  await swap('compatibility.json', '{')
  assert.equal((await check(107)).status, 'required')
  await policy([{ ...rules[0], target: { ...rules[0].target, sha256: '0'.repeat(64) } }])
  assert.equal((await check(107)).status, 'blocked')
  await policy()
  assert.equal((await check(107)).status, 'required')
  await policy([], 'allow')
  assert.equal((await check(107)).status, 'compatible')
})
