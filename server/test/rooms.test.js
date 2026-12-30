import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { WebSocket } from 'ws'
import { createDuckyTwister } from '../app.js'

// Only the identities are seeded. All relationship and room changes use the
// authenticated HTTP API, with independent sockets for each device.
async function sandbox(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'ducky-rooms-'))
  const botToken = randomBytes(32).toString('base64url')
  const app = createDuckyTwister({ dataDir, botToken })
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }) })
  const { db } = app
  const plaza = db.prepare('SELECT id FROM rooms WHERE owner_id=0').get().id
  const tokens = { bot: botToken }
  for (let id = 1; id <= 12; id++) {
    db.prepare("INSERT INTO users(id,name,name_key,avatar,gender,salt,password_hash,created_at) VALUES(?,?,?,0,'private',X'00',X'00',?)")
      .run(id, '成员' + id, String(id), Date.now())
    db.prepare('INSERT INTO members(room_id,user_id) VALUES(?,?)').run(plaza, id)
    db.prepare('INSERT INTO verified_emails VALUES(?,?)').run(randomUUID(), id)
    tokens[id] = randomBytes(32).toString('base64url')
    db.prepare('INSERT INTO sessions VALUES(?,?,?)')
      .run(createHash('sha256').update(tokens[id]).digest('hex'), id, Date.now() + 120000)
  }
  const base = await app.listen(0)
  async function api(uid, path, body, status = 200, method = body === undefined ? 'GET' : 'POST') {
    const headers = { Authorization: 'Bearer ' + tokens[uid] }
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(body)
    }
    const res = await fetch(base + '/api' + path, { method, body, headers })
    const value = res.headers.get('content-type')?.includes('application/json') ? await res.json() : await res.arrayBuffer()
    assert.ok([status].flat().includes(res.status), [path, res.status, value.code, value.error].join(' '))
    return value
  }
  async function device(id, multi = true) {
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws')
    const events = []
    const send = frame => socket.send(JSON.stringify(frame))
    socket.on('message', bytes => events.push(JSON.parse(bytes)))
    const wait = async (type, condition = () => true) => {
      const signal = AbortSignal.timeout(4000)
      for (;;) {
        const index = events.findIndex(e => e.type === type && condition(e))
        if (index >= 0) return events.splice(index, 1)[0]
        await once(socket, 'message', { signal })
      }
    }
    await once(socket, 'open')
    send({ type: 'auth', token: tokens[id], textV1: true, imV5: multi })
    assert.equal(!!(await wait('ready')).imV5, multi)
    return { socket, events, send, wait }
  }
  const run = (uid, action, args, status) => api(uid, '/social', { action, clientId: randomUUID(), ...args }, status)
  const friends = (a, b) => Promise.all([run(a, 'request', { userId: b }), run(b, 'request', { userId: a })])
  async function direct(a, b) {
    await friends(a, b)
    const both = await Promise.all([run(a, 'direct', { userId: b }), run(b, 'direct', { userId: a })])
    assert.equal(both[0].roomId, both[1].roomId)
    return both[0].roomId
  }
  return { api, run, device, friends, direct, plaza, db, base, tokens }
}

function post(text, fields = {}) {
  const data = new FormData()
  data.set('clientId', randomUUID())
  data.set('text', text)
  for (const [k, value] of Object.entries(fields)) data.set(k, value)
  return data
}
const room = id => '/rooms/' + id
const messages = id => room(id) + '/messages'
const picture = async () => new Blob([await sharp({ create: { width: 48, height: 24, channels: 4, background: 'blue' } })
  .png().toBuffer()], { type: 'image/png' })

test('T08–09 私聊双向发起、旧版隔离、离线补齐、转发与撤权', async t => {
  const { api, run, device, direct, plaza } = await sandbox(t)
  const stranger = await device(3)
  const id = await direct(1, 2)
  const path = messages(id)
  const b = await device(2)
  const first = (await api(2, path, post('Tibo，私聊保密', { image: await picture(), original: '1' }))).message
  const legacy = await device(1, false)
  const second = (await api(2, path, post('私聊文件', { file: new Blob(['file']), replyTo: first.id }))).message
  assert.deepEqual((await api('bot', '/bot/events')).events, [])
  assert.deepEqual((await api(1, '/rooms')).rooms.map(r => r.id), [plaza])
  const view = async () => (await api(1, '/rooms?imV5=1')).rooms.find(r => r.id === id)
  assert.equal((await view()).unread, 2)
  const [a, mirror] = await Promise.all([device(1), device(1)])
  for (const endpoint of [path, path + '?ids=' + first.id, room(id) + '/members', room(id) + '/mentions',
    path + '/' + first.id + '/image', path + '/' + first.id + '/image?size=original', path + '/' + second.id + '/file']) {
    await api(3, endpoint, undefined, 403)
  }
  await api(3, room(id) + '/search', { q: '私聊' }, 403)
  await api(3, messages(plaza), post('跨会话引用', { replyTo: first.id }), 404)
  await api(3, '/me/stickers', { messageId: first.id }, [403, 404])
  const share = { sourceRoomId: id, messageId: second.id, clientId: randomUUID() }
  await api(3, room(plaza) + '/share', share, 403)
  const copy = (await api(1, room(plaza) + '/share', share)).message
  assert.equal(copy.user.id, 1)
  assert.equal(copy.replyTo, null)
  assert.ok(copy.document && !copy.mentions)
  assert.deepEqual((await api(1, room(plaza) + '/share', share)).message, copy)
  for (const client of [legacy, stranger]) {
    await client.wait('message', event => event.message.id === copy.id)
    assert.ok(client.events.every(e => e.roomId !== id && e.message?.roomId !== id))
  }
  const page = await api(1, path + '?after=0')
  assert.deepEqual(page.messages, [first, second])
  a.send({ type: 'delivered', roomId: id, messageId: second.id })
  assert.equal((await b.wait('receipt')).deliveredThrough, second.id)
  await api(1, room(id) + '/read', { messageId: second.id })
  await api(1, room(id) + '/read', { messageId: first.id })
  assert.equal((await mirror.wait('rooms')).readThrough, second.id)
  assert.equal((await b.wait('receipt')).readThrough, second.id)
  assert.equal((await view()).unread, 0)
  await run(1, 'deleteFriend', { userId: 2 })
  await api(2, path, post('已删除'), 403)
  await api(1, path, undefined, 403)
  assert.equal(await direct(1, 2), id)
  assert.deepEqual((await api(1, path)).messages, [])
  await api(1, path + '/' + first.id + '/image', undefined, 404)
  await api(1, '/me/blocks/2', {}, 200, 'POST')
  await api(2, path, undefined, 403)
  await run(2, 'direct', { userId: 1 }, [403, 404])
  await api(1, '/me/blocks/2', undefined, 200, 'DELETE')
  await run(1, 'direct', { userId: 2 }, 403)
})


test('T10 群成员与邀请权限、历史界限和退群即时撤权', async t => {
  const { api, device, friends, run, plaza } = await sandbox(t)
  await friends(1, 2)
  await friends(2, 3)
  const { roomId } = await run(1, 'createGroup', { name: '隔离群', userIds: [2] })
  const path = messages(roomId)
  const first = (await api(1, path, post('旧图', { image: await picture() }))).message
  const invite = async uid => (await api(uid, '/social')).invites.find(i => i.status === 'pending').id
  await run(2, 'answerInvite', { id: await invite(2), accept: true })
  const joined = await device(2)
  const sender = await device(1)
  await run(2, 'invite', { roomId, userIds: [3] }, 403)
  const group = () => api(1, '/social/group?roomId=' + roomId)
  const role = async value => run(1, 'role', { roomId, userId: 2, role: value, version: (await group()).version })
  await role('admin')
  await run(2, 'invite', { roomId, userIds: [3, 3] })
  const pending = await invite(3)
  await role('member')
  await run(3, 'answerInvite', { id: pending, accept: true }, [403, 409])
  await api(2, path + '/' + first.id + '/image', undefined, 404)
  await api(2, path + '?around=' + first.id, undefined, 404)
  await api(2, path, post('无权引用', { replyTo: first.id }), 404)
  await run(2, 'save', { roomId, messageId: first.id, saved: true }, 404)
  const reply = (await api(1, path, post('新图', { replyTo: first.id, image: await picture() }))).message
  assert.equal((await joined.wait('message')).message.replyTo, null)
  assert.equal((await api(2, path)).messages[0].replyTo, null)
  assert.deepEqual((await api(2, room(roomId) + '/search', { types: ['reply'] })).messages, [])
  assert.equal((await api(2, room(roomId))).room.lastMessage.replyTo, null)
  const tag = { userId: 3, start: 0, end: 4 }
  await api(2, path, post('@成员3', { mentions: JSON.stringify([tag]) }), 400)
  await run(1, 'mute', { roomId, userId: 2, minutes: 5 })
  await api(2, path, post('拒绝发言'), 403)
  await run(1, 'mute', { roomId, userId: 2, minutes: 0 })
  const own = (await api(2, path, post('新发言'))).message
  await api(1, path + '/' + own.id + '/recall', {})
  assert.ok((await group()).audit.some(row => row.action === 'recall'))
  await run(2, 'leave', { roomId })
  await api(2, path + '/' + reply.id + '/image', undefined, 403)
  await api(2, '/me/stickers', { messageId: reply.id }, [403, 404])
  await api(2, room(plaza) + '/share', { sourceRoomId: roomId, messageId: reply.id, clientId: randomUUID() }, 403)
  await api(2, path, undefined, 403)
  await api(2, room(roomId) + '/search', {}, 403)
  const secret = (await api(1, path, post('退出后'))).message
  await sender.wait('message', e => e.message.id === secret.id)
  const marker = (await api(1, messages(plaza), post('完成'))).message
  await joined.wait('message', e => e.message.id === marker.id)
  assert.ok(!joined.events.some(e => e.message?.id === secret.id))
})

test('T45–47 建群回执隔离、重复提交、邀请结果和默认群头像', async t => {
  const { api, run, direct, friends } = await sandbox(t)
  const chat = await direct(1, 2)
  await friends(1, 3)
  const body = { action: 'createGroup', clientId: randomUUID(), name: '  ', userIds: [1, 2, 3, 3, 4] }
  const [a, b] = await Promise.all([api(1, '/social', body), api(1, '/social', body)])
  const { roomId } = a
  assert.equal(roomId, b.roomId)
  assert.equal(a.invited, 2)
  assert.equal(a.failed, 1)
  const receipt = '/social/creation?clientId=' + body.clientId
  assert.equal((await api(1, receipt)).roomId, roomId)
  assert.equal((await api(2, receipt)).ok, false)
  await api(1, '/social', { ...body, name: '其他' }, 409)
  assert.equal((await api(1, room(chat))).room.kind, 'direct')
  const group = () => api(1, '/social/group?roomId=' + roomId)
  const faces = async () => (await group()).faces.map(x => x.id)
  assert.equal((await group()).name, '成员1的群聊')
  assert.deepEqual(await faces(), [1])
  for (const uid of [3, 2]) {
    const invite = (await api(uid, '/social')).invites.find(i => i.roomId === roomId)
    await run(uid, 'answerInvite', { id: invite.id, accept: true })
  }
  assert.deepEqual(await faces(), [1, 3, 2])
  await run(3, 'leave', { roomId })
  assert.deepEqual(await faces(), [1, 2])
  await run(1, 'editGroup', { roomId, version: (await group()).version, cover: 0 })
  assert.equal((await group()).faces, undefined)
  await run(1, 'editGroup', { roomId, version: (await group()).version, autoCover: true })
  assert.deepEqual(await faces(), [1, 2])
})

test('T11 十人输入、同账号多端聚合、切换和断线清除', async t => {
  const { device, direct, plaza } = await sandbox(t)
  const target = await direct(1, 2)
  const sockets = await Promise.all(Array.from({ length: 10 }, (_, i) => device(i + 1)))
  const second = await device(1)
  const observer = await device(11)
  for (const client of [...sockets, second]) client.send({ type: 'typing', roomId: plaza, text: '绝不转发输入正文' })
  const users = new Set()
  while (users.size < 10) {
    const event = await observer.wait('typing')
    assert.equal(event.text, undefined)
    users.add(event.user.id)
  }
  assert.ok(!second.events.some(e => e.type === 'typing' && e.user.id === 1))
  second.send({ type: 'focus', roomId: target })
  const typing = { type: 'typing', roomId: target }
  second.send(typing)
  await sockets[1].wait('typing', e => e.roomId === target)
  assert.ok(!observer.events.some(e => e.roomId === target || (e.active === false && e.user?.id === 1)))
  sockets[0].send({ type: 'focus', roomId: target })
  await observer.wait('typing', e => e.user.id === 1 && e.active === false)
  second.socket.close()
  await sockets[1].wait('typing', e => e.roomId === target && e.active === false)
})

test('T12–13 互动幂等及拒收、双设备版本冲突、收藏和游标', async t => {
  const { device, direct, api, run } = await sandbox(t)
  const roomId = await direct(1, 2)
  const backup = await device(1)
  const other = await device(2)
  for (const kind of ['like', 'egg']) {
    const input = { kind, userId: 2, clientId: randomUUID() }
    const results = await Promise.all([run(1, 'interact', input), run(1, 'interact', input)])
    assert.equal(results[0].id, results[1].id)
    assert.equal(results.filter(r => r.replay).length, 1)
    await other.wait('social')
    await run(1, 'interact', { userId: 2, kind }, 429)
  }
  const before = await api(2, '/social')
  assert.equal(before.recent.length, 2)
  await run(2, 'settings', { version: before.settings.version, allowEggs: false })
  await run(1, 'interact', { userId: 2, kind: 'egg' }, 403)
  const avatar = await sharp({ create: { width: 35, height: 35, channels: 3, background: 'blue' } }).jpeg().toBuffer()
  const avatarData = 'data:image/jpeg;base64,' + avatar.toString('base64')
  const { user } = await api(1, '/me', { avatarData, expectedAvatarVersion: null }, 200, 'PATCH')
  assert.ok(user.avatarVersion)
  assert.equal((await backup.wait('profile')).user.avatarVersion, user.avatarVersion)
  await api(1, '/me', { avatarData: '', expectedAvatarVersion: null }, 409, 'PATCH')
  const state = await api(1, '/social')
  const note = { userId: 2, version: state.friends[0].version, note: '同事' }
  await run(1, 'friend', note)
  await run(1, 'friend', { ...note, note: '过时值' }, 409)
  assert.equal((await api(1, '/social?since=' + state.cursor)).friends[0].note, '同事')
  const item = (await api(2, messages(roomId), post('稍后看'))).message
  const { cursor } = await run(1, 'save', { roomId, messageId: item.id, saved: true })
  await backup.wait('social', e => e.cursor === cursor)
  assert.deepEqual((await api(1, '/social')).saved, [{ roomId, messageId: item.id }])
  await api(2, messages(roomId) + '/' + item.id + '/recall', {})
  await backup.wait('recall')
  assert.deepEqual((await api(1, '/social')).saved, [])
  const created = await run(1, 'createGroup', { name: '测试版本' })
  await run(1, 'editGroup', { roomId: created.roomId, version: created.version, name: '已更新' })
  await run(1, 'editGroup', { roomId: created.roomId, version: created.version, name: '过时值' }, 409)
})

test('条件读取先检查会话、退群和撤回，CORS 公开验证标记', async t => {
  const { api, run, db, base, tokens, friends } = await sandbox(t)
  await friends(1, 2)
  const { roomId } = await run(1, 'createGroup', { name: '缓存验证', userIds: [2] })
  const { invites } = await api(2, '/social')
  await run(2, 'answerInvite', { id: invites[0].id, accept: true })
  const path = messages(roomId)
  const photo = (await api(1, path, post('照片', { image: await picture(), original: '1' }))).message
  const file = (await api(1, path, post('附件', { file: new Blob(['test']) }))).message
  const clip = (await api(1, path, post('语音'))).message
  // Exercise the authenticated read route without a microphone or audio encoder.
  db.prepare('INSERT INTO voices(message_id,mime,duration,data) VALUES(?,?,?,?)')
    .run(clip.id, 'audio/webm', 1, Buffer.from('test-audio'))
  const origin = 'https://app.duckytwister.local'
  const get = (url, tag, user = 2) => fetch(base + '/api' + url, {
    headers: { Origin: origin, Authorization: 'Bearer ' + tokens[user], ...(tag && { 'If-None-Match': tag }) },
  })
  const preflight = await fetch(base + '/api' + path, {
    method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization,if-none-match' },
  })
  assert.equal(preflight.status, 204)
  assert.match(preflight.headers.get('access-control-allow-headers'), /If-None-Match/i)
  const urls = [
    path + '?limit=20',
    ...['micro', 'thumb', 'full', 'original'].map(size => path + '/' + photo.id + '/image?size=' + size),
    path + '/' + file.id + '/file',
    path + '/' + clip.id + '/voice',
  ]
  const tags = []
  for (const url of urls) {
    const first = await get(url)
    assert.equal(first.status, 200)
    assert.ok((await first.arrayBuffer()).byteLength)
    const tag = first.headers.get('etag')
    assert.ok(tag)
    assert.match(first.headers.get('access-control-expose-headers'), /ETag/i)
    tags.push(tag)
    const hit = await get(url, tag)
    assert.equal(hit.status, 304)
    assert.equal(hit.headers.get('etag'), tag)
    assert.equal(hit.headers.get('access-control-allow-origin'), origin)
    assert.equal((await hit.arrayBuffer()).byteLength, 0)
    assert.equal((await get(url, tag, 3)).status, 403)
    assert.equal((await get(url, tag, 99)).status, 401)
  }
  assert.equal(db.prepare('SELECT data FROM image_micro WHERE message_id=?').get(photo.id).data, null)
  assert.equal(new Set(tags).size, urls.length)
  const other = await get(urls[1], tags[1], 1)
  assert.equal(other.status, 200)
  assert.notEqual(other.headers.get('etag'), tags[1])
  await other.arrayBuffer()
  await api(1, path + '/' + photo.id + '/recall', {})
  assert.equal(db.prepare('SELECT 1 FROM image_micro WHERE message_id=?').get(photo.id), undefined)
  const changed = await get(urls[0], tags[0])
  assert.equal(changed.status, 200)
  assert.notEqual(changed.headers.get('etag'), tags[0])
  assert.ok((await changed.json()).messages.find(m => m.id === photo.id).recalled)
  for (const i of [1, 2, 3, 4]) assert.equal((await get(urls[i], tags[i])).status, 404)
  await run(2, 'leave', { roomId })
  for (const i of [0, 1, 5, 6]) assert.equal((await get(urls[i], tags[i])).status, 403)
})

test('T33–34 微缩图预生成、热复核不读正文、历史限速合并、单图损坏与过期', async t => {
  const { api, db, plaza, base, tokens } = await sandbox(t)
  const path = messages(plaza)
  const source = await sharp({ create: { width: 720, height: 480, channels: 3, background: '#713fc5' } }).png().toBuffer()
  const photo = (await api(1, path, post('相册', { image: new Blob([source]), original: '1' }))).message
  const bin = db.prepare('SELECT data FROM image_micro WHERE message_id=?').get(photo.id).data
  const meta = await sharp(bin).metadata()
  assert.deepEqual([meta.width, meta.height, meta.pages ?? 1], [64, 43, 1])
  const headers = { Authorization: 'Bearer ' + tokens[2] }
  const url = (id, size = 'micro') => base + '/api' + path + '/' + id + '/image?size=' + size
  const tags = {}
  for (const size of ['micro','thumb','full','original']) {
    const r = await fetch(url(photo.id, size), { headers })
    assert.equal(r.status, 200)
    tags[size] = r.headers.get('etag')
    assert.ok((await r.arrayBuffer()).byteLength)
  }
  // Intercept already-prepared statements as well as new ones. Check for binary
  // values materialized by SQLite, independently of the HTTP response size.
  const prototype = Object.getPrototypeOf(db.prepare('SELECT 1'))
  const reads = []
  for (const method of ['get', 'all']) {
    const original = prototype[method]
    t.mock.method(prototype, method, function (...args) {
      const result = original.apply(this, args)
      for (const row of method === 'all' ? result : [result]) {
        if (row && Object.values(row).some(v => v instanceof Uint8Array)) reads.push(this.sourceSQL)
      }
      return result
    })
  }
  assert.equal((await api(2, path + '?images=1')).micro, true)
  assert.equal((await api(2, room(plaza) + '/search', { types: ['image'] })).micro, true)
  for (const [size, tag] of Object.entries(tags)) {
    const r = await fetch(url(photo.id, size), { headers: { ...headers, 'If-None-Match': tag } })
    assert.equal(r.status, 304)
    assert.equal((await r.arrayBuffer()).byteLength, 0)
  }
  assert.deepEqual(reads, [])
  db.prepare('DELETE FROM image_micro WHERE message_id=?').run(photo.id)
  const again = await Promise.all(Array.from({ length: 5 }, () => fetch(url(photo.id), { headers })))
  for (const r of again) {
    assert.equal(r.status, 200)
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), bin)
  }
  assert.equal(reads.filter(q => q.includes('i.thumb')).length, 1)
  assert.ok(!reads.some(q => q.includes('i.full')))
  db.prepare('DELETE FROM image_micro WHERE message_id=?').run(photo.id)
  db.prepare("UPDATE images SET thumb=X'00' WHERE message_id=?").run(photo.id)
  const broken = await fetch(url(photo.id), { headers })
  assert.equal(broken.status, 422)
  assert.equal((await broken.json()).code, 'IMAGE_INVALID')
  db.prepare('DELETE FROM images WHERE message_id=?').run(photo.id)
  assert.equal((await fetch(url(photo.id), { headers: { ...headers, 'If-None-Match': tags.micro } })).status, 404)
})

test('T33 动态表情上传只生成一张静态微缩图', async t => {
  const { api, db, plaza } = await sandbox(t)
  const frame = 128 * 128 * 3
  const animation = await sharp(Buffer.concat([Buffer.alloc(frame, 40), Buffer.alloc(frame, 220)]),
    { raw: { width: 128, height: 256, channels: 3, pageHeight: 128 } }).gif({ delay: [100, 100] }).toBuffer()
  const body = new FormData()
  body.set('image', new Blob([animation], { type: 'image/gif' }))
  const { sticker } = await api(1, '/me/stickers', body)
  assert.equal(sticker.animated, true)
  const preview = db.prepare('SELECT data FROM sticker_micro WHERE asset_id=?').get(sticker.id).data
  const info = await sharp(preview).metadata()
  assert.deepEqual([info.width, info.height, info.pages ?? 1], [64, 64, 1])
  const { message } = await api(1, messages(plaza), post('', { stickerId: String(sticker.id) }))
  const response = await api(2, messages(plaza) + '/' + message.id + '/image?size=micro')
  assert.deepEqual(new Uint8Array(response), preview)
})

test('T48 关键词、离散日期、多类型和成员的交集，计数与月份前后游标', async t => {
  const { api, db, plaza } = await sandbox(t)
  const stamp = (month, day) => new Date(2025, month - 1, day).getTime()
  const send = async (sender, text, time, image = false) => {
    const { message } = await api(sender, messages(plaza), post(text, image ? { image: await picture() } : {}))
    db.prepare('UPDATE messages SET created_at=? WHERE id=?').run(time, message.id)
    return message.id
  }
  const a = await send(1, '车站 https://example.org/a', stamp(1, 31))
  const b = await send(2, '海边车站', stamp(2, 1) - 1, true)
  await send(1, '车站 https://example.org/b', stamp(2, 1))
  await send(3, '车站 https://example.org/c', stamp(3, 1))
  await send(1, '车站', stamp(3, 1))
  await send(1, '其他 https://example.org', stamp(3, 1))
  const c = await send(2, '车站 https://example.org/d', stamp(3, 2), true)
  const path = room(plaza) + '/search'
  const filters = { q: '车站', count: true, limit: 1, senders: [1, 2], types: ['image', 'link'],
    ranges: [[stamp(1, 31), stamp(2, 1)], [stamp(3, 1), stamp(3, 3)]] }
  const find = options => api(1, path, { ...filters, ...options })
  const first = await find()
  assert.equal(first.total, 3)
  assert.equal(first.messages[0].id, c)
  assert.equal((await find({ before: c })).messages[0].id, b)
  assert.equal((await find({ before: b })).more, false)
  assert.equal((await find({ cutoff: a })).total, 2)
  const seek = await find({ seek: [stamp(1, 1), stamp(2, 1)] })
  assert.equal(seek.total, 3)
  assert.equal(seek.messages[0].id, b)
  assert.equal(seek.moreAfter, true)
  assert.equal((await find({ after: b })).messages[0].id, c)
  assert.equal((await find({ order: 'oldest', after: b })).messages[0].id, a)
  assert.deepEqual((await find({ order: 'relevance', after: b, limit: 2 })).messages.map(m => m.id), [c, a])
  assert.deepEqual((await find({ seek: [stamp(2, 1), stamp(3, 1)] })).messages, [])
  await api(1, path, { ...filters, seek: [1, 1] }, 400)
})
