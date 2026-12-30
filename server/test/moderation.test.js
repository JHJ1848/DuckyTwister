import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { on, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { WebSocket } from 'ws'
import { createDuckyTwister } from '../app.js'
import { createModeration } from '../moderation.js'
import { openStore } from '../store.js'

async function fixture(t, moderatorIds = [1]) {
  const dataDir = await mkdtemp(join(tmpdir(), 'ducky-moderation-'))
  let code, base
  const options = { dataDir, moderatorIds, mailer: { send: async mail => { code = mail.code } } }
  let app = createDuckyTwister({ ...options, moderatorIds: [] })
  async function restart() {
    await app?.close()
    app = createDuckyTwister(options)
    base = await app.listen(0)
  }
  t.after(async () => {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  const { db } = app
  const room = db.prepare('SELECT id FROM rooms WHERE owner_id = 0').get().id
  const tokens = {}
  for (const id of [1, 2, 3, 4]) {
    const name = '测试用户' + id
    db.prepare(`INSERT INTO users (id, name, name_key, gender, avatar, salt, password_hash, created_at)
      VALUES (?, ?, ?, 'private', 0, X'00', X'00', ?)`).run(id, name, name, Date.now())
    db.prepare('INSERT INTO members (room_id, user_id) VALUES (?, ?)').run(room, id)
    db.prepare('INSERT INTO verified_emails VALUES (?, ?)').run(randomUUID(), id)
    tokens[id] = randomBytes(32).toString('base64url')
    const digest = createHash('sha256').update(tokens[id]).digest('hex')
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest, id, Date.now() + 60_000)
  }
  await restart()
  async function api(uid, path, body, status = 200, method = body === undefined ? 'GET' : 'POST') {
    const headers = { Authorization: 'Bearer ' + tokens[uid] }
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(body)
    }
    const res = await fetch(base + '/api' + path, { method, headers, body })
    const result = await res.json()
    if (Array.isArray(status)) {
      assert.ok(status.includes(res.status), result.error)
      return res.status
    }
    assert.equal(res.status, status, method + ' ' + path + ' ' + (result.error ?? ''))
    if (status >= 400) assert.ok(result.code && result.error)
    if (status === 429) {
      assert.equal(result.code, 'SPAM')
      assert.ok(result.retryAfter > 0 && res.headers.get('retry-after') === String(result.retryAfter))
    }
    return result
  }
  async function connect(uid, textV1) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws')
    await once(ws, 'open')
    ws.send(JSON.stringify({ type: 'auth', token: tokens[uid], textV1 }))
    assert.deepEqual(await event(ws, 'ready'), textV1 ? { type: 'ready', textV1: true, imV2: true, imV3: true, imV4: true } : { type: 'ready' })
    return ws
  }
  async function register() {
    const email = randomUUID() + '@example.org'
    const password = randomUUID()
    await api(0, '/registration/email-code', { email }, 202)
    const { user, token } = await api(0, '/register', {
      consent:(await (await fetch(base+'/api/privacy/policy')).json()).consent, name: '新注册用户', avatar: 7, gender: 'private', email, password, code, moderator: true,
    })
    tokens[user.id] = token
    return { user, password }
  }
  return { api, connect, restart, register, db: app.db, path: '/rooms/' + room + '/messages' }
}

async function event(ws, type) {
  for await (const [bytes] of on(ws, 'message', { close: ['close'], signal: AbortSignal.timeout(4000) })) {
    const data = JSON.parse(bytes)
    if (data.type === type) return data
  }
  assert.fail('未收到 ' + type)
}

function post(text, image, replyTo) {
  const form = new FormData()
  form.set('clientId', randomUUID())
  form.set('text', text)
  if (image) form.set('image', new Blob([image], { type: 'image/jpeg' }), 'test.jpg')
  if (replyTo) form.set('replyTo', String(replyTo))
  return form
}

const photo = () => sharp({ create: { width: 16, height: 18, channels: 3, background: '#03ac99' } }).jpeg().toBuffer()
const reports = '/moderation/reports'
const mutes = '/moderation/mutes'
const actions = '/moderation/actions'

test('管理员只接受预先存在的账号，拒绝未来编号并忽略已注销账号，不输出编号', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ducky-moderator-ids-'))
  const store = openStore(dir, 10)
  t.after(async () => {
    store.db.close()
    await rm(dir, { recursive: true, force: true })
  })
  assert.throws(() => createModeration(store, [123456]), error =>
    error.message.includes('已注册') && !error.message.includes('123456'))
  assert.throws(() => createModeration(store, [0]), /编号无效/)
  store.db.exec(`INSERT INTO users (id, name, name_key, avatar, salt, password_hash, created_at, deleted)
    VALUES (123456, '已注销用户', '@deleted:123456', 0, X'', X'', 0, 1)`)
  const warning = t.mock.method(console, 'warn', () => {})
  const mod = createModeration(store, [123456])
  assert.equal(mod.isModerator(123456), false)
  assert.equal(warning.mock.callCount(), 1)
  assert.doesNotMatch(warning.mock.calls[0].arguments.join(''), /123456/)
})

test('按账号限制突发及重复内容，保留短回复、重试幂等、重启和超时边界', async t => {
  const { api, path, restart, db } = await fixture(t)
  const original = post('ＡＢＣＤ')
  const first = await api(2, path, original)
  await api(2, path, post('ab cD'))
  await api(2, path, post('ab\u200bcd'), 429)
  assert.deepEqual(await api(2, path, original), first)
  await api(2, path, post('\u200b'), 400)
  const image = await photo()
  for (const caption of ['一', '二']) await api(2, path, post(caption, image))
  await api(2, path, post('三', image), 429)
  for (let i = 0; i < 3; i++) await api(2, path, post('好'))
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n, 7)
  db.exec('UPDATE messages SET created_at = 1')
  await api(2, path, post('abcd'))
  await api(2, path, post('abcd'))
  await restart()
  await api(2, path, post('abcd'), 429)
  await api(3, path, post('abcd'))
})

test('两秒内仅接受十二条，撤回不会重置额度，重试不重复入库', async t => {
  const { api, path, db } = await fixture(t)
  const first = post('消息')
  const { message } = await api(2, path, first)
  const seed = db.prepare(`INSERT INTO messages (room_id, user_id, client_id, text, created_at)
    VALUES (?, 2, ?, '', ?)`)
  for (let i = 0; i < 11; i++) seed.run(message.roomId, randomUUID(), Date.now())
  await api(2, path + '/' + message.id + '/recall', {})
  assert.ok((await api(2, path, first)).message.recalled)
  await api(2, path, post('消息二'), 429)
  assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n, 12)
  db.exec('UPDATE messages SET created_at = 1')
  await api(2, path, post('消息二'))
})

test('举报只接受可见广场消息，非管理员不可读取或处理，处理记录无举报理由和举报人', async t => {
  const { api, path, db } = await fixture(t)
  const { message } = await api(2, path, post('候审消息'))
  const url = path + '/' + message.id + '/report'
  const body = { reason: '重复广告' }
  await api(3, '/rooms/9999/messages/' + message.id + '/report', body, 403)
  await api(2, url, body, 400)
  await api(3, url, { reason: ' ' }, 400)
  await api(3, url, { reason: '字'.repeat(201) }, 400)
  await api(3, '/me/blocks/2', undefined, 200, 'POST')
  await api(3, url, body, 404)
  await api(3, '/me/blocks/2', undefined, 200, 'DELETE')
  assert.deepEqual(await api(3, url, body), { ok: true })
  await api(3, url, body, 409)
  for (const endpoint of [reports, actions, mutes]) await api(3, endpoint, undefined, 403)
  await api(3, reports + '/1', { action: 'remove', moderatorId: 1 }, 403)
  await api(3, mutes + '/2', undefined, 403, 'DELETE')
  const [pending] = (await api(1, reports)).reports
  assert.deepEqual(pending, { id: 1, message, ...body, createdAt: pending.createdAt })
  await api(1, '/me/blocks/2', undefined, 200, 'POST')
  assert.deepEqual(await api(1, reports), { reports: [] })
  await api(1, reports + '/1', { action: 'remove' }, 404)
  await api(1, '/me/blocks/2', undefined, 200, 'DELETE')
  await api(1, reports + '/1', { action: 'other' }, 400)
  for (const minutes of [0, '5', 0.5, 10081]) await api(1, reports + '/1', { action: 'mute', minutes }, 400)
  await api(1, reports + '/1', { action: 'dismiss' })
  await api(1, reports + '/1', { action: 'remove' }, 404)
  await api(3, url, body, 409)
  assert.deepEqual((await api(3, path)).messages, [message])
  assert.equal(db.prepare('SELECT reason FROM plaza_reports').get().reason, null)
  const [entry] = (await api(1, actions)).actions
  assert.deepEqual(entry, { id: 1, action: 'dismiss', moderatorId: 1, userId: 2,
    messageId: message.id, createdAt: entry.createdAt })
})

test('同一消息的多条举报各保留一项，隐藏被屏蔽的引用，移除后全部结案', async t => {
  const { api, path } = await fixture(t)
  const original = await api(3, path, post('不应出现在举报列表'))
  const { message } = await api(2, path, post('被举报正文', null, original.message.id))
  await api(1, '/me/blocks/3', undefined, 200, 'POST')
  for (const reporter of [1, 4]) {
    await api(reporter, path + '/' + message.id + '/report', { reason: '不当内容' })
  }
  const queue = (await api(1, reports)).reports
  assert.deepEqual(queue.map(item => item.id), [2, 1])
  assert.ok(queue.every(item => item.message.id === message.id && item.message.replyTo === null))
  await api(1, reports + '/2', { action: 'remove' })
  assert.deepEqual(await api(1, reports), { reports: [] })
  await api(1, reports + '/1', { action: 'remove' }, 404)
  await api(2, path, post('仅移除并未禁言'))
})

test('联合处置回收原图和引用，实时通知，禁言重启后仍生效且可解除', async t => {
  const { api, path, db, restart, connect } = await fixture(t)
  const author = await connect(2)
  const admin = await connect(1)
  const { message } = await api(2, path, post('应被移除', await photo()))
  const url = path + '/' + message.id
  await api(3, path, post('收到', null, message.id))
  const notice = event(admin, 'reports')
  await api(3, url + '/report', { reason: '违规图片' })
  assert.deepEqual(await notice, { type: 'reports' })
  const muted = event(author, 'mute')
  const recall = event(admin, 'recall')
  await api(1, reports + '/1', { action: 'remove_mute', minutes: 10 })
  const { mutedUntil } = await muted
  assert.ok(mutedUntil > Date.now())
  assert.ok((await recall).message.recalled)
  assert.deepEqual((await api(1, mutes)).mutes, [{ user: message.user, mutedUntil }])
  assert.deepEqual((await api(1, reports)).reports, [])
  assert.equal(db.prepare('SELECT count(*) AS n FROM images').get().n, 0)
  await api(3, url + '/image?size=full', undefined, 404)
  await api(3, url + '/report', { reason: '已撤回' }, 404)
  const history = (await api(3, path)).messages
  assert.ok(history[0].recalled && history[1].replyTo.recalled)
  assert.ok(!JSON.stringify(history).includes('应被移除'))
  assert.equal((await api(2, path, post('被拒绝'), 403)).code, 'MUTED')
  await restart()
  assert.equal((await api(2, path, post('再次尝试'), 403)).code, 'MUTED')
  const resumed = event(await connect(2), 'mute')
  await api(1, mutes + '/2', undefined, 200, 'DELETE')
  assert.deepEqual(await resumed, { type: 'mute', mutedUntil: null })
  await api(2, path, post('恢复发送'))
  assert.deepEqual((await api(1, actions)).actions.map(a => a.action), ['unmute', 'remove_mute'])
})

test('管理员并发处置仅成功一次，单独禁言不删帖，到期后自动放行', async t => {
  const { api, db, path } = await fixture(t, [1, 3])
  const { message } = await api(2, path, post('处置争议'))
  await api(3, path + '/' + message.id + '/report', { reason: '重复发帖' })
  const status = await Promise.all([1, 3].map(uid =>
    api(uid, reports + '/1', { action: 'mute', minutes: 1 }, [200, 404])))
  assert.deepEqual(status.sort(), [200, 404])
  assert.equal((await api(1, actions)).actions.length, 1)
  assert.deepEqual((await api(2, path)).messages, [message])
  assert.ok((await api(2, '/me')).user.mutedUntil > Date.now())
  db.exec('UPDATE plaza_mutes SET until_ms = 1')
  assert.equal((await api(2, '/me')).user.mutedUntil, null)
  assert.deepEqual(await api(1, mutes), { mutes: [] })
  await api(2, path, post('到期恢复'))
})

test('注销清空收到和提交的举报及禁言，审计仅保留不可关联的处置记录', async t => {
  const { api, register, path, db } = await fixture(t)
  const { user, password } = await register()
  assert.equal(user.moderator, false)
  await api(user.id, reports, undefined, 403)
  const send = async (author, reporter, text) => {
    const { message } = await api(author, path, post(text))
    await api(reporter, path + '/' + message.id + '/report', { reason: '举报理由' })
  }
  await send(user.id, 2, '会被禁言')
  await send(user.id, 3, '未处理')
  await send(2, user.id, '被注销人举报')
  await api(1, reports + '/1', { action: 'mute', minutes: 2 })
  await api(user.id, '/me', { password, confirm: 'DELETE' }, 200, 'DELETE')
  assert.deepEqual(await api(1, mutes), { mutes: [] })
  assert.deepEqual(await api(1, reports), { reports: [] })
  assert.equal(db.prepare('SELECT count(*) AS n FROM plaza_reports').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM plaza_mutes').get().n, 0)
  const [audit] = (await api(1, actions)).actions
  assert.equal(audit.action, 'mute')
  assert.equal(audit.userId, null)
  assert.equal(audit.messageId, null)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('文字快发协商、跨通道重试、屏蔽、引用与撤回', async t => {
  const { connect, api, path } = await fixture(t)
  const sender = await connect(2, true)
  const other = await connect(2)
  const viewer = await connect(3)
  const visible = []
  viewer.on('message', bytes => {
    const frame = JSON.parse(bytes)
    if (frame.type === 'message') visible.push(frame.message)
  })
  const roomId = Number(path.split('/')[2])
  const frame = { type: 'post', roomId, clientId: randomUUID(), text: '  你好\r\n广场  ' }
  other.send(JSON.stringify({ ...frame, clientId: randomUUID(), text: '未协商' }))
  const received = event(other, 'message')
  sender.send(JSON.stringify(frame))
  const { message } = await event(sender, 'message')
  assert.equal(message.clientId, frame.clientId)
  assert.equal(message.text, '你好\n广场')
  assert.deepEqual((await received).message, message)
  const retry = post('重复发送')
  retry.set('clientId', frame.clientId)
  assert.deepEqual((await api(2, path, retry)).message, message)
  const next = event(other, 'message')
  sender.send(JSON.stringify(frame))
  assert.deepEqual((await event(sender, 'message')).message, message)
  const reply = { ...frame, clientId: randomUUID(), text: '🦆'.repeat(2000), replyTo: message.id }
  sender.send(JSON.stringify(reply))
  const response = (await event(sender, 'message')).message
  assert.equal(response.replyTo.id, message.id)
  assert.equal(response.text, reply.text)
  assert.deepEqual((await next).message, response)
  await api(3, '/me/blocks/2', undefined, 200, 'POST')
  const recalled = event(sender, 'recall')
  await api(2, path + '/' + message.id + '/recall', {})
  assert.ok((await recalled).message.recalled)
  sender.send(JSON.stringify(frame))
  assert.ok((await event(sender, 'message')).message.recalled)
  sender.send(JSON.stringify({ ...frame, clientId: randomUUID(), text: '已屏蔽' }))
  await event(sender, 'message')
  const barrier = event(viewer, 'message')
  await api(1, path, post('结束'))
  await barrier
  assert.deepEqual(visible.map(m => m.text), [message.text, reply.text, '结束'])
})

test('文字快发校验、共享限速、禁言、会话失效', async t => {
  const { connect, api, path, db } = await fixture(t)
  const ws = await connect(2, true)
  const roomId = Number(path.split('/')[2])
  async function reject(fields, status, code) {
    const frame = { type: 'post', roomId, clientId: randomUUID(), text: '有效文字', ...fields }
    ws.send(JSON.stringify(frame))
    const err = await event(ws, 'postError')
    assert.equal(err.clientId, frame.clientId)
    assert.equal(err.status, status)
    assert.equal(err.code, code)
    assert.ok(err.error)
    if (code === 'SPAM' || code === 'MUTED') assert.ok(err.retryAfter > 0)
  }
  for (const fields of [{ clientId: 'bad' }, { text: ' ' }, { text: '🦆'.repeat(2001) },
    { text: '\u0000' }, { text: '\ud800' }, { image: 'x' }, { replyTo: 0 }]) {
    await reject(fields, 400, 'INVALID_INPUT')
  }
  await reject({ roomId: roomId + 1 }, 403, 'PLAZA_ONLY')
  await reject({ replyTo: 9999 }, 404, 'MESSAGE_MISSING')
  const form = post('有效文字')
  const { message } = await api(2, path, form)
  await api(2, path, post('有效文字'))
  await reject({}, 429, 'SPAM')
  await api(3, path + '/' + message.id + '/report', { reason: '测试' })
  await api(1, reports + '/1', { action: 'mute', minutes: 1 })
  await reject({}, 403, 'MUTED')
  ws.send(JSON.stringify({ type: 'post', roomId, clientId: form.get('clientId'), text: '有效文字' }))
  assert.deepEqual((await event(ws, 'message')).message, message)
  db.exec('DELETE FROM sessions WHERE user_id = 2')
  const closed = once(ws, 'close')
  await reject({}, 401, 'UNAUTHORIZED')
  assert.equal((await closed)[0], 4401)
})

test('结构化提及与普通文字分离，断线后仍可定位和逐条同步已读', async t => {
  const { api, connect, restart, path } = await fixture(t)
  const roomId = Number(path.split('/')[2])
  const room = '/rooms/' + roomId
  const inbox = room + '/mentions'
  const { members, more } = await api(1, room + '/members?q=csyh&limit=2')
  assert.deepEqual(members.map(m => [m.id, m.online]), [[1, false], [2, false]])
  assert.ok(more)
  const next = await api(1, room + '/members?q=ceshi&after=2')
  assert.deepEqual(next.members.map(m => m.id), [3, 4])
  const text = '🦆@测试用户2 @测试用户2'
  const mentions = [{ userId: 2, start: 2, end: 8 }, { userId: 2, start: 9, end: 15 }]
  const fake = post(text)
  fake.set('mentions', JSON.stringify([{ ...mentions[0], userId: 3 }]))
  assert.equal((await api(1, path, fake, 400)).code, 'MENTION_INVALID')
  const original = (await api(1, path, post(text))).message
  assert.deepEqual(await api(2, inbox), { count: 0, ids: [] })
  const sender = await connect(1, true)
  sender.send(JSON.stringify({ type: 'post', roomId, text, mentions, clientId: randomUUID(), replyTo: original.id }))
  const { message } = await event(sender, 'message')
  assert.deepEqual(message.mentions, mentions)
  await restart()
  const client = await connect(2, true)
  const copy = await connect(2, true)
  assert.deepEqual(await api(2, inbox), { count: 1, ids: [message.id] })
  assert.deepEqual((await api(2, path + '?repliesTo=' + original.id)).messages, [message])
  assert.deepEqual((await api(2, path + '?around=' + original.id)).messages, [original, message])
  assert.deepEqual((await api(2, room + '/search', { q: '测试用户', relations: ['mentionsMe'] })).messages, [message])
  const changes = Promise.all([client, copy].map(ws => event(ws, 'mentions')))
  assert.deepEqual(await api(2, inbox, { messageId: message.id }), { count: 0, ids: [] })
  for (const change of await changes) assert.deepEqual(change, { type: 'mentions', roomId, count: 0, ids: [] })
  await api(2, '/me/blocks/1', undefined, 200, 'POST')
  await api(2, path + '?around=' + original.id, undefined, 404)
  await api(2, path + '?repliesTo=' + original.id, undefined, 404)
})

test('表情库去重与私有权限，历史消息独立引用直到撤回', async t => {
  const { api, connect, db, path } = await fixture(t)
  const roomId = Number(path.split('/')[2])
  const library = '/me/stickers'
  const copy = await connect(2, true)
  const changed = event(copy, 'stickers')
  const file = new FormData()
  file.set('image', new Blob([await photo()]), 'test.jpg')
  const { sticker } = await api(2, library, file)
  await changed
  assert.equal((await api(2, library, file)).duplicate, true)
  const id = sticker.id
  await api(3, library + '/' + id, undefined, 404)
  const form = post('')
  form.set('stickerId', String(id))
  await api(3, path, form, 404)
  const saved = await api(2, library, { id, name: '自定义', keywords: ['测试'], pinned: true }, 200, 'PATCH')
  assert.equal(saved.stickers[0].pinned, true)
  copy.send(JSON.stringify({ type: 'post', roomId, text: '', stickerId: id, clientId: form.get('clientId') }))
  const { message } = await event(copy, 'message')
  assert.equal(message.stickerId, id)
  assert.equal(message.image.height, 18)
  assert.deepEqual((await api(2, path, form)).message, message)
  await api(2, library, { remove: [id] }, 200, 'PATCH')
  await api(2, library + '/' + id, undefined, 404)
  const url = path + '/' + message.id
  await api(3, '/me/blocks/2', undefined, 200, 'POST')
  await api(3, library, { messageId: message.id }, 404)
  await api(3, url + '/image', undefined, 404)
  const acquired = (await api(1, library, { messageId: message.id })).sticker
  assert.equal(acquired.id, id)
  assert.equal(acquired.name, '')
  assert.equal(db.prepare('SELECT count(*) AS n FROM images').get().n, 0)
  await api(2, url + '/recall', {})
  await api(1, url + '/image', undefined, 404)
  assert.equal(db.prepare('SELECT count(*) AS n FROM sticker_assets').get().n, 1)
  await api(1, library, { remove: [id] }, 200, 'PATCH')
  assert.equal(db.prepare('SELECT count(*) AS n FROM sticker_assets').get().n, 0)
  const official = post('')
  official.set('officialSticker', 'bird-25')
  await api(1, path, official, 400)
  official.set('officialSticker', 'bird-01')
  const bird = (await api(1, path, official)).message
  assert.equal(bird.officialSticker, 'bird-01')
  assert.equal((await api(2, path, post('引用', null, bird.id))).message.replyTo.officialSticker, 'bird-01')
})

test('在线状态按连接聚合，隐身不影响收信，免打扰与状态独立持久化', async t => {
  const { api, connect, restart, path } = await fixture(t)
  const room = path.slice(0, -'/messages'.length)
  const settings = '/me/presence'
  const first = await connect(1, true)
  const second = await connect(1, true)
  const update = event(second, 'myPresence')
  await api(1, settings, { status: 'busy', dnd: true }, 200, 'PATCH')
  assert.deepEqual(await update, { type: 'myPresence', status: 'busy', dnd: true })
  const visible = await api(2, room)
  assert.equal(visible.room.onlineCount, 1)
  assert.equal(visible.members[0].status, 'busy')
  assert.equal(visible.members[0].dnd, true)
  await api(1, settings, { status: 'invisible' }, 200, 'PATCH')
  assert.equal((await api(2, room)).room.onlineCount, 0)
  const member = (await api(2, room + '/members?ids=1')).members[0]
  assert.equal(member.online, false)
  assert.equal(member.dnd, undefined)
  const incoming = event(first, 'message')
  await api(2, path, post('隐身仍收到消息'))
  assert.equal((await incoming).message.text, '隐身仍收到消息')
  await restart()
  assert.deepEqual(await api(1, settings), { status: 'invisible', dnd: true })
  const reconnected = await connect(1, true)
  assert.deepEqual((await api(2, room)).members, [])
  await api(1, settings, { status: 'online' }, 200, 'PATCH')
  const away = event(reconnected, 'presence')
  reconnected.send(JSON.stringify({ type: 'activity', away: true }))
  await away
  assert.equal((await api(2, room)).members[0].status, 'away')
  await connect(1, true)
  assert.equal((await api(2, room)).members[0].status ?? 'online', 'online')
})
