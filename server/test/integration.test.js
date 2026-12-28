import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request as startRequest } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { WebSocket } from 'ws'
import { createDuckyTwister } from '../app.js'
import { runtimeConfig } from '../config.js'

const password = randomUUID()

test('本机仅加载允许的服务设置，外部变量优先，云端参数不加载', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'duckytwister-config-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'server.env')
  assert.deepEqual(runtimeConfig(path, {}), { registration: 'open', invite: '', maxMiB: 2048 })
  const invite = randomUUID()
  await writeFile(path, 'REGISTRATION=closed\nREGISTER_INVITE=' + invite + '\nMAX_DB_MIB=20\nHOST=other\nCLOUD_HOST=ignored\n')
  assert.deepEqual(runtimeConfig(path, { MAX_DB_MIB: '21' }), { registration: 'closed', invite, maxMiB: 21 })
})
test('停机可以回收未完成的上传，重复关闭不会二次关闭数据库', { timeout: 6500 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'duckytwister-stop-'))
  const app = createDuckyTwister({ dataDir })
  const base = await app.listen(0)
  const partial = startRequest(base + '/api/register', {
    method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '80' },
  })
  partial.on('error', () => {})
  t.after(async () => {
    partial.destroy()
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  partial.write('{')
  await once(partial, 'socket')
  await new Promise(resolve => setTimeout(resolve, 120))
  const start = Date.now()
  const closing = app.close()
  assert.equal(closing, app.close())
  await closing
  assert(Date.now() - start < 4000)
})

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'duckytwister-suite-'))
  const config = { dataDir: join(directory, 'private'), webDir: join(directory, 'web'), ...options }
  let app = createDuckyTwister(config)
  let base = await app.listen(0)
  t.after(async () => {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  })

  async function request(path, token, body, method = body === undefined ? 'GET' : 'POST', status = 200) {
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(body)
    }
    const res = await fetch(base + '/api' + path, { headers, method, body })
    if (res.headers.get('content-type') === 'image/webp') {
      assert.equal(res.status, status)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      return Buffer.from(await res.arrayBuffer())
    }
    const data = await res.json()
    assert.equal(res.status, status, method + ' ' + path + ' ' + (data.error ?? ''))
    if (status !== 200) {
      assert.equal(typeof data.error, 'string')
      assert.ok(data.code)
    }
    return data
  }
  async function socket(token, success = true) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: 'https://localhost' })
    await once(ws, 'open')
    const first = success ? event(ws, 'ready') : once(ws, 'close')
    ws.send(JSON.stringify({ type: 'auth', token }))
    if (success) await first
    else assert.equal((await first)[0], 4401)
    return ws
  }
  return {
    request, socket, base, config, db: app.db,
    restart: async () => {
      await app.close()
      app = createDuckyTwister(config)
      base = await app.listen(0)
    },
    register: (name, extra = {}, status = 200) => request('/register', null, { name, password, ...extra }, 'POST', status),
    room: async (token, name = '微风') => (await request('/rooms', token, { name, cover: 3 })).room,
  }
}

function event(ws, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', listen)
      reject(new Error('未收到事件 ' + type))
    }, 2500)
    function listen(bytes) {
      const frame = JSON.parse(bytes)
      if (frame.type !== type) return
      ws.off('message', listen)
      clearTimeout(timer)
      resolve(frame)
    }
    ws.on('message', listen)
  })
}

function form(text = '', image, replyTo, clientId = randomUUID()) {
  const data = new FormData()
  data.set('clientId', clientId)
  data.set('text', text)
  if (replyTo) data.set('replyTo', String(replyTo))
  if (image) data.set('image', new Blob([image], { type: 'image/jpeg' }), 'sample.jpg')
  return data
}

test('注册口令、密码鉴权、跨端会话、注销与重启恢复', async t => {
  const { register, request, restart, db, socket } = await fixture(t, { invite: 'test-invite' })
  assert.deepEqual(await request('/health'), { ok: true, registration: 'invite' })
  assert.equal((await register('折枝', {}, 403)).code, 'INVITE_REQUIRED')
  const a = await register('Ａlpha', { invite: 'test-invite', avatar: 11 })
  assert.deepEqual(a.user, { id: 1, name: 'Alpha', avatar: 11 })
  await register('alpha', { invite: 'test-invite' }, 409)
  assert.equal(db.prepare('SELECT digest FROM sessions').get().digest === a.token, false)
  await request('/login', null, { name: 'alpha', password: 'wrong-password' }, 'POST', 401)
  const b = await request('/login', null, { name: 'ALPHA', password })
  assert.notEqual(a.token, b.token)
  await request('/me', a.token, { avatar: 12 }, 'PATCH', 400)
  await request('/me', a.token, { avatar: 5 }, 'PATCH')
  assert.equal((await request('/me', b.token)).user.avatar, 5)
  const ws = await socket(a.token)
  const closed = once(ws, 'close')
  await request('/logout', a.token, {})
  assert.equal((await closed)[0], 4401)
  await request('/me', a.token, undefined, 'GET', 401)
  await socket(a.token, false)
  await restart()
  assert.equal((await request('/me', b.token)).user.avatar, 5)
})

test('成员权限、邀请码轮换、跨房间引用、退出和房主解散', async t => {
  const { register, request, room } = await fixture(t)
  assert.deepEqual(await request('/health'), { ok: true, registration: 'open' })
  const { token: a } = await register('谷雨')
  const { token: b } = await register('白露')
  const first = await room(a)
  const second = await room(a, '回声')
  const path = '/rooms/' + first.id
  const messages = path + '/messages'
  await request(path, b, undefined, 'GET', 403)
  await request(messages, b, form('禁止'), 'POST', 403)
  await request(messages, b, undefined, 'GET', 403)
  const { room: updated } = await request(path + '/rotate', a, {})
  assert.notEqual(first.code, updated.code)
  await request('/join', b, { code: first.code }, 'POST', 404)
  const joined = await request('/join', b, { code: updated.code.toLowerCase() })
  assert.equal(joined.room.memberCount, 2)
  await request(path + '/rotate', b, {}, 'POST', 403)
  await request(path, a, undefined, 'DELETE', 409)
  const original = (await request(messages, b, form('第一条'))).message
  const other = '/rooms/' + second.id
  await request(other + '/messages', a, form('错误引用', null, original.id), 'POST', 404)
  await request(other + '/read', a, { messageId: original.id }, 'POST', 404)
  const reply = (await request(messages, a, form('收到', null, original.id))).message
  assert.deepEqual(reply.replyTo, { id: original.id, user: original.user, text: '第一条', hasImage: false })
  await request(path, b, undefined, 'DELETE')
  await request(messages, b, undefined, 'GET', 403)
  await request(messages, b, form('已退出'), 'POST', 403)
  await request('/join', b, { code: updated.code })
  assert.equal((await request(messages, b)).messages.length, 2)
  await request(path, b, undefined, 'DELETE')
  await request(path, a, undefined, 'DELETE')
  await request(path, a, undefined, 'GET', 403)
  assert.equal((await request('/rooms', a)).rooms.length, 1)
})

test('并发重试幂等、前后翻页、普通文本搜索与单调已读进度', async t => {
  const { register, room, request, base } = await fixture(t)
  const { token: a } = await register('九月')
  const { token: b } = await register('十月')
  const group = await room(a)
  const path = '/rooms/' + group.id
  const messages = path + '/messages'
  await request('/join', b, { code: group.code })
  const key = randomUUID()
  const first = '<script>alert(1)</script> 100%'
  const [one, two] = await Promise.all([1, 2].map(() => request(messages, a, form(first, null, null, key))))
  assert.deepEqual(one, two)
  await request(messages, a, form('第二条'))
  await request(messages, a, form('最后一条'))
  const recent = await request(messages + '?limit=2', b)
  assert.deepEqual(recent.messages.map(m => m.text), ['第二条', '最后一条'])
  assert.equal(recent.more, true)
  const older = await request(messages + '?before=' + recent.messages[0].id, b)
  assert.deepEqual(older, { messages: [one.message], more: false })
  const next = await request(messages + '?after=' + one.message.id + '&limit=1', b)
  assert.deepEqual(next, { messages: [recent.messages[0]], more: true })
  assert.deepEqual((await request(messages + '?q=%25', b)).messages, [one.message])
  assert.equal((await request(path, a)).room.unread, 0)
  assert.equal((await request(path, b)).room.unread, 3)
  await request(path + '/read', b, { messageId: recent.messages[0].id })
  await request(path + '/read', b, { messageId: one.message.id })
  assert.equal((await request(path, b)).room.unread, 1)
  await request(messages, a, form('字'.repeat(2001)), 'POST', 400)
  await request(messages, a, form('   '), 'POST', 400)
  const long = '云'.repeat(2000)
  await request(messages, a, form(long))
  const compressed = await fetch(base + '/api' + messages, {
    headers: { Authorization: 'Bearer ' + a, 'Accept-Encoding': 'gzip' },
  })
  assert.equal(compressed.headers.get('content-encoding'), 'gzip')
  assert.equal((await compressed.json()).messages.at(-1).text, long)
})

test('图片按需下载、去元数据、格式和尺寸限制、仅房间成员可读', async t => {
  const { register, room, request } = await fixture(t)
  const { token: a } = await register('夏至')
  const { token: b } = await register('芒种')
  const group = await room(a)
  const unrelated = await room(a, '另一个')
  const path = '/rooms/' + group.id
  const messages = path + '/messages'
  const input = await sharp({ create: { width: 2300, height: 1150, channels: 3, background: '#987abb' } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const key = randomUUID()
  const [first, second] = await Promise.all([0, 1].map(() => request(messages, a, form('', input, null, key))))
  assert.deepEqual(first, second)
  const { message } = first
  assert.equal(message.image.width, 800)
  assert.equal(message.image.height, 1600)
  const suffix = '/messages/' + message.id + '/image'
  await request(path + suffix, b, undefined, 'GET', 403)
  await request('/rooms/' + unrelated.id + suffix, a, undefined, 'GET', 404)
  await request('/join', b, { code: group.code })
  const thumb = await request(path + suffix + '?size=thumb', b)
  const full = await request(path + suffix + '?size=full', b)
  assert.equal(full.length, message.image.bytes)
  const meta = await sharp(full).metadata()
  assert.equal(meta.exif, undefined)
  assert.equal(meta.icc, undefined)
  assert.equal(meta.format, 'webp')
  assert.equal((await sharp(thumb).metadata()).height, 360)
  await request(messages, a, form('普通文本'))
  assert.deepEqual((await request(messages + '?images=1', a)).messages, [message])
  await request(messages, a, form('', Buffer.from('<svg/>')), 'POST', 415)
  await request(messages, a, form('', Buffer.from([255, 216, 255, 0, 0])), 'POST', 422)
  await request(messages, a, form('', Buffer.alloc(4194305)), 'POST', 413)
  const oversized = await sharp({ create: { width: 5000, height: 4100, channels: 3, background: '#ffffff' } }).png().toBuffer()
  await request(messages, a, form('', oversized), 'POST', 422)
  await request(path, b, undefined, 'DELETE')
  await request(path + suffix, b, undefined, 'GET', 403)
})

test('WebSocket 成员在线、输入、消息、已读同步及退出后的权限回收', async t => {
  const { register, room, request, socket } = await fixture(t)
  const owner = await register('海星')
  const buddy = await register('飞鱼')
  const group = await room(owner.token)
  const path = '/rooms/' + group.id
  await request('/join', buddy.token, { code: group.code })
  const a = await socket(owner.token)
  const presence = event(a, 'rooms')
  const b = await socket(buddy.token)
  assert.equal((await presence).roomId, group.id)
  assert.equal((await request(path, owner.token)).room.onlineCount, 2)
  const typing = event(a, 'typing')
  b.send(JSON.stringify({ type: 'typing', roomId: group.id }))
  assert.deepEqual((await typing).user, buddy.user)
  const onceA = event(a, 'message')
  const onceB = event(b, 'message')
  const { message } = await request(path + '/messages', owner.token, form('来了'))
  assert.deepEqual((await onceA).message, message)
  assert.deepEqual((await onceB).message, message)
  const read = event(b, 'rooms')
  await request(path + '/read', buddy.token, { messageId: message.id })
  assert.deepEqual(await read, { type: 'rooms', roomId: group.id, readThrough: message.id })
  await request(path, buddy.token, undefined, 'DELETE')
  const frames = []
  b.on('message', data => frames.push(JSON.parse(data)))
  const echo = event(a, 'message')
  await request(path + '/messages', owner.token, form('离开后不可见'))
  await echo
  const closed = once(b, 'close')
  b.close()
  await closed
  assert.equal(frames.some(f => f.type === 'message'), false)
})

test('反代来源、原生预检、静态文件隔离、关闭注册及请求频率限制', async t => {
  const { request, register, base, config } = await fixture(t, {
    publicOrigin: 'https://example.org/duckytwister/', registration: 'closed',
  })
  await mkdir(config.webDir)
  await writeFile(join(config.webDir, 'index.html'), '<title>Ducky Twister</title>')
  assert.equal((await fetch(base)).status, 200)
  const styles = 'body { margin: 0 }\n'.repeat(100)
  await writeFile(join(config.webDir, 'app.css'), styles)
  const output = await fetch(base + '/app.css', { headers: { 'Accept-Encoding': 'gzip' } })
  assert.equal(output.headers.get('content-encoding'), 'gzip')
  assert.equal(await output.text(), styles)
  assert.equal((await fetch(base + '/private/duckytwister.sqlite')).status, 404)
  for (const origin of ['https://example.org', 'https://localhost', 'https://app.duckytwister.local', 'duckytwister://localhost']) {
    const preflight = await fetch(base + '/api/register', { method: 'OPTIONS', headers: { origin } })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  }
  const denied = await fetch(base + '/api/health', {
    headers: { origin: 'https://wrong.test', 'X-Forwarded-Host': 'wrong.test' },
  })
  assert.equal(denied.status, 403)
  assert.deepEqual(await request('/health'), { ok: true, registration: 'closed' })
  for (let i = 0; i < 30; i++) await register('关闭测试', {}, 403)
  assert.equal((await register('关闭测试', {}, 429)).code, 'RATE_LIMIT')
})

test('数据库容量受限，图片写入失败时不会留下半条消息', async t => {
  const { register, room, request, db } = await fixture(t, { maxMiB: 1 })
  const { token } = await register('孤岛')
  const group = await room(token)
  const url = '/rooms/' + group.id + '/messages'
  const file = await sharp(randomBytes(1500 * 1500 * 3), { raw: { width: 1500, height: 1500, channels: 3 } })
    .jpeg({ quality: 90 }).toBuffer()
  assert.equal((await request(url, token, form('', file), 'POST', 507)).code, 'STORAGE_FULL')
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM messages').get().total, 0)
  await request(url, token, form('恢复发送'))
})

test('过期令牌不能访问 REST 或 WebSocket', async t => {
  const { register, db, request, socket } = await fixture(t)
  const { token } = await register('晚霞')
  db.exec('UPDATE sessions SET expires_at = 0')
  await request('/rooms', token, undefined, 'GET', 401)
  await socket(token, false)
})
