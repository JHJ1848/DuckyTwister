import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { readFile, mkdtemp, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { WebSocket } = createRequire(new URL('../server/package.json', import.meta.url))('ws')
import { setTimeout as delay } from 'node:timers/promises'

const project = 'duckytwister-local-test-' + randomUUID().slice(0, 8)
let activeProject = project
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
  DEPLOYMENT_MODE: 'test',
  MODERATOR_IDS: '',
  PUBLIC_PATH: '',
  MAIL_MODE: 'disabled',
  SMTP_USER: '',
  SMTP_HOST: '',
  SMTP_PORT: '465',
  SMTP_PASS: '',
  SMTP_FROM: '',
  REGISTRATION: 'open',
  REGISTER_INVITE: invite,
  TRUST_PROXY: '0',
  MAX_DB_MIB: '128',
  PUBLIC_ORIGIN: base,
  DUCKYTWISTER_PORT: String(port),
}
const runCompose = (input, ...args) =>
  execFileSync('docker', ['compose', '-f', 'compose.yaml', '-p', activeProject, ...args], {
    encoding: 'utf8',
    env,
    timeout: 100000,
    input,
  })
const compose = (...args) => runCompose(undefined, ...args)
async function warm() {
  for (let i = 0; i < 35; i++) {
    try {
      const res = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1200) })
      if (res.ok) {
        assert.deepEqual(await res.json(), { ok: true, registration: 'invite', emailVerification: 'disabled' })
        return
      }
    } catch (e) {
      if (e instanceof assert.AssertionError) throw e
    }
    await delay(450)
  }
  throw new Error('Container health timeout')
}
async function call(path, token, body, status = 200, method = body ? 'POST' : 'GET') {
  const headers = { origin: base }
  if (token) headers.authorization = 'Bearer ' + token
  if (body && !(body instanceof FormData)) headers['content-type'] = 'application/json'
  const res = await fetch(base + '/api' + path, {
    method,
    body: body instanceof FormData ? body : JSON.stringify(body),
    headers,
    signal: AbortSignal.timeout(12000),
  })
  if(res.status!==status)console.error(path, (await res.clone().json()).code)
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
  // Seed verified test accounts through an isolated in-container process. No debug endpoint in the image.
  const seed = `
    import {createDuckyTwister} from './app.js'
    const password = (await Array.fromAsync(process.stdin)).join('')
    let code
    const service = createDuckyTwister({dataDir:process.env.DATA_DIR, mailer:{send: async msg => {code = msg.code}}})
    const url=await service.listen(0)
    async function send(path,body){
      const response = await fetch(url+'/api/'+path, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
      if (!response.ok)throw Error('Seed failed '+response.status)
    }
    try{
      for(let i=0;i<8;i++){
        const email='member'+i+'@example.org'
        await send('registration/email-code',{email})
        await send('register',{email, code, name:'测试成员'+i,password,gender:'private',avatar:12})
      }
    }finally{await service.close()}
  `
  runCompose(password, 'run', '--rm', '--no-deps', '-T', 'chat', 'node', '--input-type=module', '-e', seed)
  compose('up', '--no-build', '-d')
  await warm()
  const endpoint = compose('port', 'chat', '47831').trim()
  assert.equal(endpoint, '127.0.0.1:' + port)
  assert.equal(compose('exec', '-T', 'chat', 'id', '-u').trim(), '1000')
  const index = await fetch(base + '/')
  assert.equal(await index.text(), await readFile('output/server-web/index.html', 'utf8'))
  const build = await (await fetch(base + '/build.json')).json()
  assert.equal(build.channel, 'server')
  assert.equal(build.origin, '')
  const poster = await (await fetch(base + '/art/coast-small.webp')).arrayBuffer()
  assert.deepEqual(Buffer.from(poster), await readFile('public/art/coast-small.webp'))
  await call('/register', '', { name: '未邀请测试', password }, 403)
  const tokens = []
  for (let i = 0; i < 8; i++) {
    const { token } = await call('/login', '', { name: '测试成员' + i, password })
    tokens.push(token)
  }
  const roomSets = await Promise.all(tokens.map((token) => call('/rooms', token)))
  for (const { rooms } of roomSets) {
    assert.equal(rooms.length, 1)
    assert.equal(rooms[0].isPlaza, true)
  }
  const room = roomSets[0].rooms[0]
  assert(roomSets.every(({ rooms }) => rooms[0].id === room.id))
  const createPrivateRoom = await call('/rooms', tokens[0], { name: '禁止私房', cover: 0 }, 403)
  assert.equal(createPrivateRoom.code, 'PLAZA_ONLY')
  const joinPrivateRoom = await call('/join', tokens[1], { code: 'NOT-A-ROOM' }, 403)
  assert.equal(joinPrivateRoom.code, 'PLAZA_ONLY')
  const seen = tokens.map(() => new Set())
  const seenRecalls = tokens.map(() => new Set())
  for (const [index, token] of tokens.entries()) {
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: base })
    peers.push(socket)
    socket.on('message', (data) => {
      const ev = JSON.parse(String(data))
      if (ev.type === 'message') seen[index].add(ev.message.id)
      if (ev.type === 'recall') seenRecalls[index].add(ev.message.id)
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
  // Each account has just sent 12 posts. Respect the two-second burst budget.
  await delay(3100)
  const photo = await send(tokens[0], room.id, '容器图片测试', poster)
  messages.push(photo)
  const {sticker}=await call('/me/stickers',tokens[0],{messageId:photo.id,name:'海边'})
  const expected = new Set(messages.map((m) => m.id))
  for (let tick = 0; tick < 60 && seen.some((set) => set.size !== expected.size); tick++) await delay(60)
  for (const received of seen) assert.deepEqual(received, expected)
  const recallPath = '/rooms/' + room.id + '/messages/' + messages[0].id + '/recall'
  const deniedRecall = await call(recallPath, tokens[1], undefined, 403, 'POST')
  assert.equal(deniedRecall.code, 'AUTHOR_ONLY')
  const recalled = await call(recallPath, tokens[0], undefined, 200, 'POST')
  assert.equal(recalled.message.recalled, true)
  assert.equal(recalled.message.text, '')
  assert.equal(recalled.message.image, null)
  for (let tick = 0; tick < 60 && seenRecalls.some((set) => !set.has(messages[0].id)); tick++) await delay(60)
  for (const received of seenRecalls) assert(received.has(messages[0].id))
  const path = '/rooms/' + room.id + '/messages'
  const timeLine = await call(path, tokens[1])
  assert.equal(timeLine.messages.length, 40)
  assert.equal(timeLine.more, true)
  const thumbnail = await call(path + '/' + photo.id + '/image?size=thumb', tokens[1])
  assert(thumbnail > 0 && thumbnail < photo.image.bytes)
  console.log(
    'Loopback only:',
    endpoint,
    'non-root UID 1000, verified private-gender registrations, single plaza, 8 × 97 live deliveries, self-recall, WebP thumbnail',
    thumbnail,
  )
  for (const socket of peers) socket.close()
  if (process.argv.includes('--migrate')) {
    const folder = await mkdtemp(join(tmpdir(), 'ducky-docker-test-'))
    const file = join(folder, 'migration.zip')
    const migrate = (...args) =>
      execFileSync('python', ['-X', 'utf8', 'ops/docker-migrate.py', ...args, '--file', file], {
        encoding: 'utf8',
        timeout: 180000,
      })
    const ack = '--ack-sensitive-private-location'
    try {
      // Export the live WAL, then restore into a new, unrelated Compose project.
      const digest = migrate('export', '--project', project, ack).trim().split(/\s+/).at(-1)
      assert.match(digest, /^[a-f0-9]{64}$/)
      migrate('check', '--sha256', digest)
      compose('stop', 'chat')
      activeProject = project + '-restored'
      migrate('import', '--project', activeProject, '--sha256', digest, ack)
      console.log('Live export, SHA256 validation and restore to a fresh Docker volume passed.')
    } finally {
      await unlink(file).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      await rmdir(folder)
    }
  }
  compose('up', '-d', '--force-recreate', '--no-build')
  await warm()
  const { token } = await call('/login', '', { name: '测试成员7', password })
  assert.equal((await call('/me', tokens[0])).user.name, '测试成员0')
  assert.equal((await call('/me/stickers',tokens[0])).stickers[0].id,sticker.id)
  assert.equal(await call('/me/stickers/'+sticker.id+'?size=full',tokens[0]),sticker.bytes)
  assert.equal((await call('/me/stickers',token)).stickers.length,0)
  console.log('Sticker restored and scoped to its original owner.')
  const later = await call(path + '?after=' + messages[88].id, token)
  assert(later.messages.some((m) => m.id === photo.id))
  assert.equal((await call(path + '?q=' + encodeURIComponent('容器图片'), tokens[0])).messages.length, 1)
  const first = await call(path + '?after=0&limit=80', token)
  const last = await call(path + '?after=' + first.messages.at(-1).id, token)
  assert.equal(first.messages.length + last.messages.length, messages.length)
  const persistedRecall = [...first.messages, ...last.messages].find((message) => message.id === messages[0].id)
  assert.equal(persistedRecall.recalled, true)
  assert.equal(persistedRecall.text, '')
  assert.equal(persistedRecall.image, null)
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
  if (activeProject !== project) {
    activeProject = project
    compose('down', '--volumes', '--timeout', '5')
  }
}
