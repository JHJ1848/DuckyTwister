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
  const inbox = new Map()
  const config = { mailer: {send: async ({ email, code }) => inbox.set(email, code)}, dataDir: join(directory, 'private'), webDir: join(directory, 'web'), ...options }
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
    if (status >= 400) {
      assert.equal(typeof data.error, 'string')
      assert.ok(data.code)
    }
    return data
  }
  async function socket(token, success = true, closeCode = 4401) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: 'https://localhost' })
    await once(ws, 'open')
    const first = success ? event(ws, 'ready') : once(ws, 'close')
    ws.send(JSON.stringify({ type: 'auth', token }))
    if (success) await first
    else assert.equal((await first)[0], closeCode)
    return ws
  }
  return {
    request, socket, base, config, inbox, db: app.db,
    restart: async () => {
      await app.close()
      app = createDuckyTwister(config)
      base = await app.listen(0)
    },
    register: async (name, extra = {}, status = 200) => {
      if ([403,429].includes(status)) return request('/register', null, {name,password,...extra}, 'POST', status)
      const email = randomUUID()+'@example.org'
      await request('/registration/email-code', null, {email, invite:extra.invite}, 'POST', 202)
      return request('/register', null, { consent:(await request('/privacy/policy')).consent, name, password, email, code:inbox.get(email), avatar: 0, gender: 'private', ...extra }, 'POST', status)
    },
    room: async token => (await request('/rooms', token)).rooms[0],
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
  assert.deepEqual(await request('/health'), { ok: true, emailVerification: 'local', registration: 'invite' })
  assert.equal((await register('折枝', {}, 403)).code, 'INVITE_REQUIRED')
  const a = await register('Ａlpha', { invite: 'test-invite', avatar: 11 })
  assert.deepEqual(a.user, { id: 1, name: 'Alpha', avatar: 11, avatarVersion: null, gender: 'private', needsEmail: false, moderator: false, mutedUntil: null })
  await register('alpha', { invite: 'test-invite' }, 409)
  assert.equal(db.prepare('SELECT digest FROM sessions').get().digest === a.token, false)
  await request('/login', null, { name: 'alpha', password: 'wrong-password' }, 'POST', 401)
  const b = await request('/login', null, { name: 'ALPHA', password })
  assert.notEqual(a.token, b.token)
  await request('/me', a.token, { avatar: 36 }, 'PATCH', 400)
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

test('只允许系统广场，同名旧房即使是房主也不得访问、引用、改码或删除', async t => {
  const { register, request, room, db } = await fixture(t)
  assert.deepEqual(await request('/health'), { ok: true, emailVerification: 'local', registration: 'open' })
  const { token: a } = await register('谷雨')
  const { token: b } = await register('白露')
  const plaza = await room(a)
  db.exec(`INSERT INTO rooms (name, cover, owner_id, code, created_at) VALUES ('广场', 0, 1, 'PRIVATE', 1);
    INSERT INTO members (room_id, user_id) VALUES (2, 1);
    INSERT INTO messages (room_id, user_id, client_id, text, created_at) VALUES (2, 1, 'old', '旧房消息', 1);
    INSERT INTO images VALUES (1, X'01', X'02')`)
  const path = '/rooms/' + plaza.id
  const messages = path + '/messages'
  for (const token of [a, b]) {
    assert.deepEqual((await request('/rooms', token)).rooms, [plaza])
    await request('/rooms', token, { name: '新房' }, 'POST', 403)
    await request('/join', token, { code: 'PRIVATE' }, 'POST', 403)
    for (const suffix of ['', '/messages', '/messages/1/image']) {
      await request('/rooms/2' + suffix, token, undefined, 'GET', 403)
    }
    for (const suffix of ['/read', '/messages', '/messages/1/recall', '/rotate']) {
      await request('/rooms/2' + suffix, token, {}, 'POST', 403)
    }
    await request('/rooms/2', token, undefined, 'DELETE', 403)
    await request(path + '/rotate', token, {}, 'POST', 403)
    await request(path, token, undefined, 'DELETE', 403)
    await request(messages, token, form('错误引用', null, 1), 'POST', 404)
    await request(path + '/read', token, { messageId: 1 }, 'POST', 404)
    await request(messages + '/1/recall', token, {}, 'POST', 404)
    await request(messages + '/1/image', token, undefined, 'GET', 404)
    assert.deepEqual((await request(messages + '?ids=1', token)).messages, [])
  }
  assert.equal(db.prepare('SELECT text FROM messages WHERE id=1').get().text, '旧房消息')
  assert.equal(db.prepare('SELECT code FROM rooms WHERE id=2').get().code, 'PRIVATE')
  assert.equal(db.prepare('SELECT count(*) AS n FROM images').get().n, 1)
  const original = (await request(messages, b, form('第一条'))).message
  const reply = (await request(messages, a, form('收到', null, original.id))).message
  assert.deepEqual(reply.replyTo, { id: original.id, user: original.user, text: '第一条', hasImage: false })
  assert.deepEqual((await request(messages, b)).messages, [original, reply])
})

test('并发重试幂等、前后翻页、普通文本搜索与单调已读进度', async t => {
  const { register, room, request, base } = await fixture(t)
  const { token: a } = await register('九月')
  const { token: b } = await register('十月')
  const group = await room(a)
  const path = '/rooms/' + group.id
  const messages = path + '/messages'
  const key = randomUUID()
  const first = '<script>alert(1)</script> 100%'
  const [one, two] = await Promise.all([1, 2].map(() => request(messages, a, form(first, null, null, key))))
  assert.deepEqual(one, two)
  const lookup = messages + '?clientId=' + key
  assert.deepEqual(await request(lookup, a), { messages: [one.message], more: false })
  assert.deepEqual(await request(lookup, b), { messages: [], more: false })
  for (const suffix of ['&q=1', '&ids=1', '&clientId=' + key, '&limit=1', 'bad']) {
    await request(lookup + suffix, a, undefined, 'GET', 400)
  }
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
  await request(path + suffix, null, undefined, 'GET', 401)
  await request('/rooms/999' + suffix, a, undefined, 'GET', 403)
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
  await request('/logout', b, {})
  await request(path + suffix, b, undefined, 'GET', 401)
})

test('WebSocket 成员在线、输入、消息、已读同步及退出后的权限回收', async t => {
  const { register, room, request, socket } = await fixture(t)
  const owner = await register('海星')
  const buddy = await register('飞鱼')
  const group = await room(owner.token)
  const path = '/rooms/' + group.id
  const a = await socket(owner.token)
  const presence = event(a, 'presence')
  const b = await socket(buddy.token)
  assert.equal((await presence).roomId, group.id)
  assert.equal((await request(path, owner.token)).room.onlineCount, 2)
  const typing = event(a, 'typing')
  b.send(JSON.stringify({ type: 'typing', roomId: group.id }))
  const { gender, needsEmail, moderator, mutedUntil, ...publicBuddy } = buddy.user
  assert.deepEqual((await typing).user, publicBuddy)
  const onceA = event(a, 'message')
  const onceB = event(b, 'message')
  const { message } = await request(path + '/messages', owner.token, form('来了'))
  assert.deepEqual((await onceA).message, message)
  assert.deepEqual((await onceB).message, message)
  const read = event(b, 'rooms')
  await request(path + '/read', buddy.token, { messageId: message.id })
  assert.deepEqual(await read, { type: 'rooms', roomId: group.id, readThrough: message.id })
  const closed = once(b, 'close')
  await request('/logout', buddy.token, {})
  assert.equal((await closed)[0], 4401)
  assert.equal((await request(path, owner.token)).room.onlineCount, 1)
  const frames = []
  b.on('message', data => frames.push(JSON.parse(data)))
  const echo = event(a, 'message')
  await request(path + '/messages', owner.token, form('离开后不可见'))
  await echo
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
  assert.deepEqual(await request('/health'), { ok: true, emailVerification: 'local', registration: 'closed' })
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

test('旧账号登录和已有会话须补资料，关闭注册和设置口令后仍能验证邮箱', async t => {
  const { register, request, restart, db, socket, inbox, config, room } = await fixture(t)
  const a = await register('旧账号')
  const b = await register('已验证')
  const path = '/rooms/' + (await room(a.token)).id
  const email = 'old@example.org'
  db.exec(`DELETE FROM verified_emails WHERE user_id = 1;
    UPDATE users SET gender = NULL;
    UPDATE users SET name = 'old@example.org', name_key = 'old@example.org' WHERE id = 1`)
  config.registration = 'closed'
  config.invite = 'new-only'
  await restart()
  const legacy = await request('/login', null, { name: email, password })
  assert.equal(legacy.user.gender, null)
  assert.equal(legacy.user.needsEmail, true)
  assert.deepEqual((await request('/me', a.token)).user, legacy.user)
  assert.equal((await request('/me', b.token)).user.needsEmail, false)
  for (const token of [a.token, b.token, legacy.token]) {
    for (const endpoint of ['/rooms', path, path + '/messages', path + '/messages?ids=1',
      path + '/messages/1/image', '/users/1/avatar']) {
      assert.equal((await request(endpoint, token, undefined, 'GET', 403)).code, 'PROFILE_REQUIRED')
    }
    await request(path + '/messages', token, form('不可发言'), 'POST', 403)
    await request(path + '/messages/1/recall', token, {}, 'POST', 403)
    await socket(token, false, 4403)
  }
  await request('/registration/email-code', null, { email }, 'POST', 403)
  await request('/me/email-code', null, { email }, 'POST', 401)
  await request('/me/email-code', b.token, { email }, 'POST', 409)
  await request('/me/email-code', a.token, { email, subject: 'custom' }, 'POST', 400)
  await request('/me/email-code', a.token, { email }, 'POST', 202)
  const fields = { email, code: inbox.get(email), gender: 'female', avatar: 34 }
  await request('/me', a.token, fields, 'PATCH', 400)
  await request('/me', a.token, { ...fields, name: '已验证' }, 'PATCH', 409)
  await request('/me', a.token, { ...fields, name: '新名字', code: 'bad' }, 'PATCH', 400)
  const { user } = await request('/me', a.token, { ...fields, name: '新名字' }, 'PATCH')
  assert.equal(user.needsEmail, false)
  assert.equal(user.name, '新名字')
  assert.deepEqual((await request('/login', null, { name: email, password })).user, user)
  assert.deepEqual((await request('/me', legacy.token)).user, user)
  await request('/me', a.token, { ...fields, name: '新名字' }, 'PATCH', 409)
  await request('/me', b.token, { gender: 'male', avatar: 35 }, 'PATCH')
  await socket(b.token)
  assert.equal((await request(path, a.token)).members.length, 1)
})

test('自选头像校验、转码、更新、恢复系统头像，所有在线终端仅收到公开资料', async t => {
  const { register, request, db, room, socket, restart } = await fixture(t)
  const jpeg = await sharp({ create: { width: 512, height: 380, channels: 3, background: '#03ac99' } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const prefix = 'data:image/jpeg;base64,'
  const avatarData = prefix + jpeg.toString('base64')
  const a = await register('月牙', { gender: 'male', avatarData })
  const b = await register('青松', { gender: 'female' })
  assert.ok(a.user.avatarVersion)
  const url = '/users/' + a.user.id + '/avatar'
  const path = '/rooms/' + (await room(a.token)).id
  await request(url, null, undefined, 'GET', 401)
  await request('/users/2/avatar', a.token, undefined, 'GET', 404)
  const data = await request(url, b.token)
  const image = await sharp(data).metadata()
  assert.equal(image.format, 'webp')
  assert.equal(image.width, 192)
  assert.equal(image.height, 192)
  assert.equal(image.exif, undefined)
  assert.equal(image.icc, undefined)
  const tooWide = await sharp({ create: { width: 1025, height: 20, channels: 3, background: '#eee' } }).jpeg().toBuffer()
  for (const [value, status] of [['bad', 415], [prefix + 'AAAA', 415], [prefix + '/9j/AA==', 422],
    [avatarData + '%', 415], [prefix + tooWide.toString('base64'), 422],
    [prefix + Buffer.alloc(262145).toString('base64'), 413]]) {
    await request('/me', a.token, { avatarData: value }, 'PATCH', status)
  }
  await request('/me', a.token, { name: '青松' }, 'PATCH', 409)
  await request('/me', a.token, { gender: null }, 'PATCH', 400)
  const all = await Promise.all([socket(a.token), socket(a.token), socket(b.token)])
  const { message } = await request(path + '/messages', a.token, form('更新前'))
  await request(path + '/messages', b.token, form('引用', null, message.id))
  assert.equal((await request(path, b.token)).members[0].avatarVersion, a.user.avatarVersion)
  const changes = Promise.all(all.map(ws => event(ws, 'profile')))
  const update = await request('/me', a.token, { name: '月影', avatarData, gender: 'private' }, 'PATCH')
  assert.notEqual(update.user.avatarVersion, a.user.avatarVersion)
  const visible = { id: a.user.id, name: '月影', avatar: 0, avatarVersion: update.user.avatarVersion }
  for (const change of await changes) assert.deepEqual(change, { type: 'profile', user: visible })
  const info = await request(path, b.token)
  assert.deepEqual(info.members[0], { ...visible, online: true })
  assert.deepEqual(info.room.lastMessage.replyTo.user, visible)
  assert.deepEqual((await request(path + '/messages', b.token)).messages[0].user, visible)
  const typing = event(all[2], 'typing')
  all[0].send(JSON.stringify({ type: 'typing', roomId: info.room.id }))
  assert.deepEqual((await typing).user, visible)
  const kept = await request('/me', a.token, { gender: 'female' }, 'PATCH')
  assert.equal(kept.user.avatarVersion, visible.avatarVersion)
  const reset = await request('/me', a.token, { avatar: 35, avatarData: '' }, 'PATCH')
  assert.equal(reset.user.avatarVersion, null)
  assert.equal(db.prepare('SELECT count(*) AS n FROM avatars').get().n, 0)
  await restart()
  await request(url, b.token, undefined, 'GET', 404)
  assert.deepEqual((await request('/me', a.token)).user, reset.user)
})

test('作者可随时撤回图文和链接，实时通知、重试、引用、搜索及重启不会再返回内容', async t => {
  const { register, request, socket, room, db, restart } = await fixture(t)
  const a = await register('号角')
  const b = await register('河畔')
  const path = '/rooms/' + (await room(a.token)).id
  const url = path + '/messages'
  const file = await sharp({ create: { width: 128, height: 96, channels: 3, background: '#f00' } }).jpeg().toBuffer()
  const clientId = randomUUID()
  const secret = 'https://example.org/secret'
  const original = (await request(url, a.token, form(secret, file, null, clientId))).message
  const { message: reply } = await request(url, b.token, form('回复正文', null, original.id))
  assert.equal(reply.replyTo.hasImage, true)
  const recall = url + '/' + original.id + '/recall'
  db.prepare('UPDATE messages SET created_at = 1 WHERE id = ?').run(original.id)
  assert.equal((await request(recall, b.token, {}, 'POST', 403)).code, 'AUTHOR_ONLY')
  assert.equal((await request(path, b.token)).room.unread, 1)
  const sockets = await Promise.all([socket(a.token), socket(b.token)])
  const events = Promise.all(sockets.map(ws => event(ws, 'recall')))
  const { message } = await request(recall, a.token, undefined, 'POST')
  assert.deepEqual(message, { ...original, text: '', createdAt: 1, image: null, recalled: true })
  for (const frame of await events) assert.deepEqual(frame, { type: 'recall', message })
  assert.equal((await request(path, b.token)).room.unread, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM images').get().n, 0)
  assert.deepEqual({ ...db.prepare('SELECT text, width, height, bytes, recalled FROM messages WHERE id = ?').get(original.id) },
    { text: '', width: null, height: null, bytes: null, recalled: 1 })
  assert.deepEqual((await request(recall, a.token, {}, 'POST')).message, message)
  assert.deepEqual((await request(url, a.token, form(secret, null, null, clientId))).message, message)
  for (const size of ['thumb', 'full']) {
    await request(url + '/' + original.id + '/image?size=' + size, b.token, undefined, 'GET', 404)
  }
  const quote = { ...reply.replyTo, text: '', hasImage: false, recalled: true }
  assert.deepEqual((await request(path, b.token)).room.lastMessage.replyTo, quote)
  const expected = { messages: [message, { ...reply, replyTo: quote }], more: false }
  const ids = '?ids=' + [reply.id, original.id, original.id, 999].join(',')
  for (const invalid of ['', '0', '1,,2', '2&ids=1', '2&q=secret', Array(101).fill(1).join(',')]) {
    await request(url + '?ids=' + invalid, b.token, undefined, 'GET', 400)
  }
  assert.deepEqual(await request(url + ids, b.token), expected)
  await restart()
  assert.deepEqual(await request(url + ids, b.token), expected)
  assert.deepEqual(await request(url, b.token), expected)
  assert.deepEqual((await request(url + '?q=secret', b.token)).messages, [])
  assert.deepEqual((await request(url + '?images=1', b.token)).messages, [])
  const second = (await request(url + '/' + reply.id + '/recall', b.token, {}, 'POST')).message
  assert.deepEqual(second, { ...reply, text: '', replyTo: null, recalled: true })
  assert.deepEqual((await request(path, a.token)).room.lastMessage, second)
})

test('多端登出只撤销当前令牌，无心跳的最后一台设备会从名单移除', { timeout: 10_000 }, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { register, request, room, base, socket } = await fixture(t)
  const a = await register('晴天')
  const b = await request('/login', null, { name: a.user.name, password })
  const path = '/rooms/' + (await room(a.token)).id
  const first = await socket(a.token)
  const second = new WebSocket(base.replace('http:', 'ws:') + '/ws', { autoPong: false })
  await once(second, 'open')
  const ready = event(second, 'ready')
  second.send(JSON.stringify({ type: 'auth', token: b.token }))
  await ready
  const closed = once(first, 'close')
  await request('/logout', a.token, {})
  assert.equal((await closed)[0], 4401)
  assert.equal((await request(path, b.token)).room.onlineCount, 1)
  const ping = once(second, 'ping')
  t.mock.timers.tick(25_000)
  await ping
  const stale = once(second, 'close')
  t.mock.timers.tick(25_000)
  await stale
  assert.deepEqual((await request(path, b.token)).members, [])
  await socket(b.token)
  assert.equal((await request(path, b.token)).room.onlineCount, 1)
})

test('找回密码不暴露邮箱绑定状态，重置成功仅一次且所有设备立即下线', async t => {
  const { register, request, inbox, socket, db } = await fixture(t)
  const a = await register('风铃')
  const b = await request('/login', null, { name: a.user.name, password })
  const [email, signupCode] = [...inbox.entries()][0]
  const secret = randomUUID()
  const reset = '/password/reset'
  const send = '/password/email-code'
  const resetBody = { email, code: signupCode, password: secret }
  assert.equal((await request(reset, null, resetBody, 'POST', 400)).code, 'CODE_INVALID')
  const unknown = 'unknown@example.org'
  const posted = await request(send, null, { email: unknown }, 'POST', 202)
  assert.deepEqual(await request(send, null, { email }, 'POST', 202), posted)
  assert.equal(inbox.has(unknown), false)
  await request(send, null, { email }, 'POST', 429)
  await request(send, null, { email: unknown }, 'POST', 429)
  await request(send, null, { email, body: 'ignore' }, 'POST', 400)
  const code = inbox.get(email)
  assert.equal((await request(reset, null, { ...resetBody, email: unknown, code }, 'POST', 400)).code, 'CODE_INVALID')
  const endpoints = await Promise.all([socket(a.token), socket(b.token)])
  const closed = Promise.all(endpoints.map(ws => once(ws, 'close')))
  await request(reset, null, { ...resetBody, code })
  for (const [closeCode] of await closed) assert.equal(closeCode, 4401)
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_devices').get().n, 0)
  await request(reset, null, { ...resetBody, code }, 'POST', 400)
  await request('/me', a.token, undefined, 'GET', 401)
  await request('/me', b.token, undefined, 'GET', 401)
  await request('/login', null, { name: email, password }, 'POST', 401)
  assert.equal((await request('/login', null, { name: email, password: secret })).user.id, a.user.id)
})

test('设备标识隔离、旧版会话兼容、单设备和批量撤销，密码修改使其他终端及找回码失效', async t => {
  const { register, request, inbox, socket, db } = await fixture(t)
  const a = await register('书页')
  const email = [...inbox.keys()][0]
  const other = await register('无关账号')
  db.exec('DELETE FROM session_devices')
  const login = () => request('/login', null, { name: a.user.name, password, device: '不得信任' })
  const b = await login()
  const endpoint = '/me/sessions'
  const { sessions } = await request(endpoint, a.token)
  assert.equal(sessions.length, 2)
  const [current, remote] = sessions
  assert.equal(current.current, true)
  assert.equal(current.createdAt, null)
  assert.equal(remote.current, false)
  assert.ok(remote.createdAt <= Date.now())
  assert.equal(remote.device.includes('不得信任'), false)
  for (const row of sessions) {
    assert.deepEqual(Object.keys(row).sort(), ['createdAt', 'current', 'device', 'expiresAt', 'id'])
    assert.match(row.id, /^[\w-]{24}$/)
  }
  const target = endpoint + '/' + remote.id
  await request(target, other.token, undefined, 'DELETE', 404)
  const firstClosed = once(await socket(b.token), 'close')
  await request(target, a.token, undefined, 'DELETE')
  assert.equal((await firstClosed)[0], 4401)
  await request('/me', b.token, undefined, 'GET', 401)
  const c = await login()
  const secondClosed = once(await socket(c.token), 'close')
  await request(endpoint, a.token, undefined, 'DELETE')
  assert.equal((await secondClosed)[0], 4401)
  assert.deepEqual((await request(endpoint, a.token)).sessions, [current])
  const d = await login()
  const thirdClosed = once(await socket(d.token), 'close')
  const retained = await socket(a.token)
  const secret = randomUUID()
  await request('/password/email-code', null, { email }, 'POST', 202)
  await request('/me/password', a.token, { currentPassword: randomUUID(), password: secret }, 'POST', 403)
  await request('/me/password', a.token, { currentPassword: password, password: secret })
  assert.equal((await thirdClosed)[0], 4401)
  assert.equal(retained.readyState, WebSocket.OPEN)
  assert.equal((await request('/me', a.token)).user.id, a.user.id)
  await request('/password/reset', null, { email, code: inbox.get(email), password }, 'POST', 400)
  await request('/me', d.token, undefined, 'GET', 401)
  await request('/login', null, { name: email, password }, 'POST', 401)
  await request('/login', null, { name: email, password: secret })
  await request('/me', other.token)
})

test('单向屏蔽作用于名单、头像、图文、实时引用、搜索、收藏与离线重连', async t => {
  const { register, request, room, socket, restart } = await fixture(t)
  const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#111' } }).jpeg().toBuffer()
  const a = await register('读者')
  const b = await register('作者', { avatarData: 'data:image/jpeg;base64,' + jpeg.toString('base64') })
  const c = await register('旁观者')
  const group = await room(a.token)
  const path = '/rooms/' + group.id
  const messages = path + '/messages'
  const block = '/me/blocks/' + b.user.id
  const original = (await request(messages, b.token, form('隐藏内容', jpeg))).message
  const imageUrl = messages + '/' + original.id + '/image'
  const avatarUrl = '/users/' + b.user.id + '/avatar'
  const mine = (await request(messages, a.token, form('早先回复', null, original.id))).message
  assert.equal(mine.replyTo.text, original.text)
  await request(imageUrl, a.token)
  await request(avatarUrl, a.token)
  const [reader, second, author, third] = await Promise.all([socket(a.token), socket(a.token), socket(b.token), socket(c.token)])
  const synced = Promise.all([reader, second].map(ws => event(ws, 'blocks')))
  await request(block, a.token, undefined, 'POST')
  await synced
  await request('/me/blocks/' + a.user.id, a.token, undefined, 'POST', 400)
  assert.deepEqual((await request('/me/blocks', a.token)).users, [original.user])
  const detail = await request(path, a.token)
  assert.deepEqual(detail.members.map(u => u.id), [a.user.id, c.user.id])
  assert.equal(detail.room.onlineCount, 2)
  assert.equal(detail.room.unread, 0)
  assert.equal(detail.room.lastMessage.replyTo, null)
  assert.equal((await request(path, c.token)).room.onlineCount, 3)
  const frames = []
  reader.on('message', bytes => frames.push(JSON.parse(bytes)))
  const typing = event(third, 'typing')
  author.send(JSON.stringify({ type: 'typing', roomId: group.id }))
  await typing
  await request('/me', b.token, { avatar: 31 }, 'PATCH')
  await request(messages, b.token, form('隐藏内容第二条'))
  assert.equal((await request(path, a.token)).room.lastMessage.id, mine.id)
  const quoted = event(reader, 'message')
  const publicReply = (await request(messages, c.token, form('可见回复', null, original.id))).message
  assert.equal(publicReply.replyTo.text, original.text)
  assert.deepEqual((await quoted).message, { ...publicReply, replyTo: null })
  assert.equal(frames.some(e => e.user?.id === b.user.id || e.message?.user.id === b.user.id), false)
  assert.equal((await request(messages, a.token, form('重试回复', null, original.id, mine.clientId))).message.replyTo, null)
  await request(messages, a.token, form('重新引用', null, original.id), 'POST', 404)
  await request(path + '/read', a.token, { messageId: original.id }, 'POST', 404)
  await request(messages + '/' + original.id + '/report', a.token, { reason: '不可见' }, 'POST', 404)
  await restart()
  for (const endpoint of [imageUrl, imageUrl + '?size=full', avatarUrl]) {
    await request(endpoint, a.token, undefined, 'GET', 404)
  }
  for (const suffix of ['?q=' + encodeURIComponent('隐藏内容'), '?images=1', '?ids=' + original.id]) {
    assert.deepEqual(await request(messages + suffix, a.token), {
      messages: [], more: false, ...(suffix === '?images=1' && { micro: true }),
    })
  }
  const page = await request(messages + '?after=0', a.token)
  assert.deepEqual(page.messages.map(m => [m.id, m.replyTo]), [[mine.id, null], [publicReply.id, null]])
  assert.equal((await request(messages, b.token)).messages.length, 4)
  const reopened = await socket(a.token)
  const blockedAgain = await socket(b.token)
  assert.equal((await request(path, a.token)).room.onlineCount, 1)
  const changed = event(reopened, 'blocks')
  await request(block, a.token, undefined, 'DELETE')
  await changed
  assert.equal((await request(path, a.token)).room.onlineCount, 2)
  assert.ok(blockedAgain.readyState === WebSocket.OPEN)
  assert.equal((await request(messages, a.token)).messages.length, 4)
  await request(imageUrl, a.token)
  await request(avatarUrl, a.token)
})

test('注销重验密码并匿名化原消息和引用，销毁所有令牌、头像、邮箱、原图及屏蔽关系', async t => {
  const { register, request, inbox, room, socket, db, restart, base } = await fixture(t)
  const jpeg = await sharp({ create: { width: 48, height: 48, channels: 3, background: '#abc' } }).jpeg().toBuffer()
  const a = await register('告别昵称', { avatarData: 'data:image/jpeg;base64,' + jpeg.toString('base64') })
  const email = [...inbox.keys()][0]
  const b = await register('还在这里')
  const other = await request('/login', null, { name: a.user.name, password })
  const path = '/rooms/' + (await room(a.token)).id + '/messages'
  const original = (await request(path, a.token, form('清除旧原文', jpeg))).message
  await request(path, b.token, form('其他用户自己的回复', null, original.id))
  await request('/me/blocks/' + b.user.id, a.token, undefined, 'POST')
  await request('/password/email-code', null, { email }, 'POST', 202)
  await request('/me', a.token, { password }, 'DELETE', 400)
  await request('/me', a.token, { password: randomUUID(), confirm: 'DELETE' }, 'DELETE', 403)
  const closed = Promise.all([await socket(a.token), await socket(other.token)].map(ws => once(ws, 'close')))
  // A request authenticated before deletion must not re-create content afterwards.
  const media = new Response(form('不能复活', jpeg))
  const bytes = Buffer.from(await media.arrayBuffer())
  const pending = startRequest(base + '/api' + path, { method: 'POST', headers: {
    'Content-Type': media.headers.get('content-type'), 'Content-Length': bytes.length,
    Authorization: 'Bearer ' + other.token,
  } })
  t.after(() => pending.destroy())
  const response = once(pending, 'response')
  pending.write(bytes.subarray(0, 24))
  await once(pending, 'socket')
  const notice = event(await socket(b.token), 'accountDeleted')
  await request('/me', a.token, { password, confirm: 'DELETE' }, 'DELETE')
  pending.end(bytes.subarray(24))
  const [res] = await response
  res.resume()
  assert.equal(res.statusCode, 401)
  assert.deepEqual(await notice, { type: 'accountDeleted', userId: a.user.id })
  for (const [closeCode] of await closed) assert.equal(closeCode, 4401)
  for (const table of ['sessions', 'verified_emails', 'avatars', 'members', 'user_blocks']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE user_id = ?').get(a.user.id).n, 0)
  }
  const removed = db.prepare('SELECT * FROM users WHERE id = ?').get(a.user.id)
  assert.equal(removed.deleted, 1)
  assert.equal(removed.password_hash.length, 0)
  assert.equal(removed.salt.length, 0)
  assert.equal(removed.gender, null)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM images').get().n, 0)
  assert.equal(db.prepare('SELECT text FROM messages WHERE id = ?').get(original.id).text, '')
  await request('/password/reset', null, { email, code: inbox.get(email), password }, 'POST', 400)
  await restart()
  await request('/me', a.token, undefined, 'GET', 401)
  await request('/me', other.token, undefined, 'GET', 401)
  await request('/login', null, { name: email, password }, 'POST', 401)
  await request('/login', null, { name: a.user.name, password }, 'POST', 401)
  const page = await request(path, b.token)
  assert.equal(page.messages.length, 2)
  assert.equal(page.messages[0].recalled, true)
  assert.equal(page.messages[0].user.name, '已注销用户')
  assert.equal(page.messages[1].replyTo.recalled, true)
  assert.equal(page.messages[1].replyTo.user.name, '已注销用户')
  assert.equal(page.messages[1].text, '其他用户自己的回复')
  assert.equal(JSON.stringify(page).includes('清除旧原文'), false)
  assert.equal(JSON.stringify(page).includes(a.user.name), false)
  await request(path + '/' + original.id + '/image', b.token, undefined, 'GET', 404)
})
