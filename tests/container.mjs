import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
const { WebSocket } = createRequire(new URL('../server/package.json', import.meta.url))('ws')
import { setTimeout as delay } from 'node:timers/promises'

const project = 'duckytwister-local-test-' + randomUUID().slice(0, 8)
const sock = createServer()
sock.listen(0, '127.0.0.1')
await once(sock, 'listening')
const port = sock.address().port
sock.close()
const base = 'http://127.0.0.1:' + port
const invite = randomUUID(),
  password = randomUUID()
const env = {
  ...process.env,
  REGISTRATION: 'open',
  REGISTER_INVITE: invite,
  TRUST_PROXY: '0',
  MAX_DB_MIB: '128',
  PUBLIC_ORIGIN: base,
  DUCKYTWISTER_PORT: String(port),
}
const compose = (...args) =>
  execFileSync('docker', ['compose', '-f', 'compose.yaml', '-p', project, ...args], {
    encoding: 'utf8',
    env,
    timeout: 100000,
  })
async function warm() {
  for (let i = 0; i < 35; i++) {
    try {
      const res = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1200) })
      if (res.ok) {
        assert.deepEqual(await res.json(), { ok: true, registration: 'invite' })
        return
      }
    } catch (e) {
      if (e instanceof assert.AssertionError) throw e
    }
    await delay(450)
  }
  throw new Error('Container health timeout')
}
async function call(path, token, body, status = 200) {
  const headers = { origin: base }
  if (token) headers.authorization = 'Bearer ' + token
  if (body && !(body instanceof FormData)) headers['content-type'] = 'application/json'
  const res = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET',
    body: body instanceof FormData ? body : JSON.stringify(body),
    headers,
    signal: AbortSignal.timeout(12000),
  })
  assert.equal(res.status, status, path)
  if (res.headers.get('content-type') === 'image/webp') return (await res.arrayBuffer()).byteLength
  return res.json()
}
async function send(token, room, text, image) {
  const data = new FormData()
  data.set('clientId', randomUUID())
  data.set('text', text)
  if (image) data.set('image', new Blob([image], { type: 'image/webp' }), 'coast.webp')
  return (await call('/rooms/' + room + '/messages', token, data)).message
}
const peers = []
try {
  compose('up', '--no-build', '-d')
  await warm()
  const endpoint = compose('port', 'chat', '47831').trim()
  assert.equal(endpoint, '127.0.0.1:' + port)
  assert.equal(compose('exec', '-T', 'chat', 'id', '-u').trim(), '1000')
  const index = await fetch(base + '/')
  assert.equal(await index.text(), await readFile('dist/index.html', 'utf8'))
  const poster = await (await fetch(base + '/art/coast-small.webp')).arrayBuffer()
  assert.deepEqual(Buffer.from(poster), await readFile('public/art/coast-small.webp'))
  await call('/register', '', { name: '未邀请测试', password }, 403)
  const tokens = []
  for (let i = 0; i < 8; i++) {
    const { token } = await call('/register', '', { name: '测试成员' + i, password, invite, avatar: i })
    tokens.push(token)
  }
  const { room } = await call('/rooms', tokens[0], { name: '并发联调', cover: 0 })
  for (const token of tokens.slice(1)) await call('/join', token, { code: room.code })
  const seen = tokens.map(() => new Set())
  for (const [index, token] of tokens.entries()) {
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: base })
    peers.push(socket)
    socket.on('message', (data) => {
      const ev = JSON.parse(String(data))
      if (ev.type === 'message') seen[index].add(ev.message.id)
    })
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    const first = once(socket, 'message', { signal: AbortSignal.timeout(5000) })
    socket.send(JSON.stringify({ type: 'auth', token }))
    assert.equal(JSON.parse(String((await first)[0])).type, 'ready')
  }
  assert.equal((await call('/rooms/' + room.id, tokens[0])).room.onlineCount, 8)
  const messages = []
  for (let n = 0; n < 12; n++) {
    const sent = await Promise.all(
      tokens.map((token, user) => send(token, room.id, '来自成员 ' + user + ' 的第 ' + (n + 1) + ' 条消息')),
    )
    messages.push(...sent)
  }
  const photo = await send(tokens[0], room.id, '容器图片测试', poster)
  messages.push(photo)
  const expected = new Set(messages.map((m) => m.id))
  for (let tick = 0; tick < 60 && seen.some((set) => set.size !== expected.size); tick++) await delay(60)
  for (const received of seen) assert.deepEqual(received, expected)
  const path = '/rooms/' + room.id + '/messages'
  const timeLine = await call(path, tokens[1])
  assert.equal(timeLine.messages.length, 40)
  assert.equal(timeLine.more, true)
  const thumbnail = await call(path + '/' + photo.id + '/image?size=thumb', tokens[1])
  assert(thumbnail > 0 && thumbnail < photo.image.bytes)
  console.log(
    'Loopback only:',
    endpoint,
    'non-root UID 1000, registration gated, 8 × 97 live deliveries, WebP thumbnail',
    thumbnail,
  )
  for (const socket of peers) socket.close()
  compose('up', '-d', '--force-recreate', '--no-build')
  await warm()
  const { token } = await call('/login', '', { name: '测试成员7', password })
  const later = await call(path + '?after=' + messages[88].id, token)
  assert(later.messages.some((m) => m.id === photo.id))
  assert.equal((await call(path + '?q=' + encodeURIComponent('容器图片'), tokens[0])).messages.length, 1)
  const first = await call(path + '?after=0&limit=80', token)
  const last = await call(path + '?after=' + first.messages.at(-1).id, token)
  assert.equal(first.messages.length + last.messages.length, messages.length)
  assert.equal(await call(path + '/' + photo.id + '/image?size=full', token), photo.image.bytes)
  console.log(
    'Container replaced. Login, existing session, room, ' +
      messages.length +
      ' messages and full photo restored.',
  )
} catch (e) {
  console.error(compose('logs', '--tail', '15', 'chat'))
  throw e
} finally {
  for (const socket of peers) socket.terminate()
  compose('down', '--volumes', '--timeout', '5')
}
