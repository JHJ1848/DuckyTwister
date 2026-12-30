import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WebSocket } from 'ws'
import { createDuckyTwister } from '../app.js'
import { openStore } from '../store.js'

// Simulate two existing accounts, valid sessions and a private room named 广场.
async function legacy(version = 2) {
  const dataDir = await mkdtemp(join(tmpdir(), 'duckytwister-plaza-'))
  const db = new DatabaseSync(join(dataDir, 'duckytwister.sqlite'))
  const tokens = [1, 2].map(() => randomBytes(32).toString('base64url'))
  try {
    const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8')
    const v3 = schema.replace(/^  deleted .*\r?\n/gm, '')
      .replace(/CREATE TABLE IF NOT EXISTS session_devices [\s\S]*?CREATE INDEX IF NOT EXISTS session_expiry/,
        'CREATE INDEX IF NOT EXISTS session_expiry')
    db.exec(version === 3 ? v3 : v3.replace('avatar BETWEEN 0 AND 35', 'avatar BETWEEN 0 AND 11')
      .replace(/^  (avatar_version|gender|recalled) .*\r?\n/gm, '')
      .replace(/CREATE TABLE IF NOT EXISTS avatars [\s\S]*?STRICT;/, ''))
    db.exec(`INSERT INTO users (name, name_key, avatar, salt, password_hash, created_at)
      VALUES ('old@example.org', 'old@example.org', 0, X'01', X'01', 1), ('晚秋', '晚秋', 1, X'02', X'02', 2);
      INSERT INTO rooms (name, cover, owner_id, code, created_at) VALUES ('广场', 1, 1, 'PRIVATE', 3);
      INSERT INTO members (room_id, user_id) VALUES (1, 1);
      INSERT INTO messages (room_id, user_id, client_id, text, created_at) VALUES (1, 1, 'old', '旧房私信', 4);
      INSERT INTO images VALUES (1, X'01', X'02');
      UPDATE sqlite_sequence SET seq = 80 WHERE name = 'users';`)
    if (version === 3) db.exec(`
      INSERT INTO users (id, name, name_key, avatar, salt, password_hash, created_at)
        VALUES (0, '', '', 0, X'', X'', 1);
      UPDATE users SET avatar = 35, gender = 'private' WHERE id = 2;
      INSERT INTO verified_emails VALUES ('verified', 2);
      INSERT INTO rooms (name, cover, owner_id, code, created_at) VALUES ('广场', 0, 0, '', 1);
      INSERT INTO members(room_id, user_id, last_read_id) VALUES (2, 2, 2);
      INSERT INTO messages(room_id, user_id, client_id, text, created_at)
        VALUES (2, 2, 'earlier', '升级前公开消息', 10);`)
    for (const [index, token] of tokens.entries()) {
      db.prepare('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)')
        .run(createHash('sha256').update(token).digest('hex'), index + 1, Date.now() + 60_000)
    }
  } finally {
    db.close()
  }
  return { dataDir, tokens, cleanup: () => rm(dataDir, { recursive: true, force: true }) }
}

test('旧库升级保留同名私房、原图与主键序列，仅开放系统广场，重启保留历史和已读', async t => {
  const { dataDir, cleanup } = await legacy()
  let store = openStore(dataDir, 10)
  t.after(() => store.db.close())
  t.after(cleanup)
  const id = store.plazaId
  assert.notEqual(id, 1)
  assert.equal(store.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1)
  assert.equal(store.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get().seq, 80)
  assert.equal(store.db.prepare('SELECT code FROM rooms WHERE id = 1').get().code, 'PRIVATE')
  assert.equal(store.db.prepare('SELECT text FROM messages WHERE id = 1').get().text, '旧房私信')
  assert.equal(store.db.prepare('SELECT full FROM images WHERE message_id = 1').get().full[0], 2)
  assert.throws(() => store.requireMember(1, 1), { code: 'PLAZA_ONLY' })
  assert.throws(() => store.requireMember(1, 2), { code: 'PLAZA_ONLY' })
  assert.throws(() => store.db.exec("INSERT INTO sessions VALUES ('test', 0, 1)"), /cannot sign in/)
  store.db.exec('UPDATE users SET avatar=35 WHERE id = 2')
  assert.throws(() => store.db.exec('UPDATE users SET avatar=36 WHERE id = 2'), /CHECK/)
  const message = store.append(id, 1, { clientId: randomUUID(), text: '早上好', replyTo: null })
  store.read(id, 2, message.id)
  store.db.close()
  store = openStore(dataDir, 10)
  store.ensurePlaza(2)
  assert.equal(store.plazaId, id)
  assert.equal(store.requireMember(id, 2).lastRead, message.id)
  assert.deepEqual(store.history(id, []).messages, [message])
  assert.throws(() => store.history(1, []), { code: 'PLAZA_ONLY' })
  assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('广场消息、重试、引用和预览掩盖历史邮箱昵称', async t => {
  const { dataDir, cleanup } = await legacy()
  const store = openStore(dataDir, 10)
  t.after(() => store.db.close())
  t.after(cleanup)
  const id = store.plazaId
  const name = '用户1'
  const clientId = randomUUID()
  const first = store.append(id, 1, { clientId, text: '早上好', replyTo: null })
  assert.equal(first.user.name, name)
  assert.equal(store.existing(id, 1, clientId).user.name, name)
  const reply = store.append(id, 1, { clientId: randomUUID(), text: '收到', replyTo: first.id })
  assert.equal(reply.replyTo.user.name, name)
  assert.deepEqual(store.history(id, []).messages, [first, reply])
  assert.deepEqual(store.room(id, 1, 1).lastMessage, reply)
})

test('广场仅统计已认证账号，多端去重、广播到每个设备并在末端离线后移除', { timeout: 10_000 }, async t => {
  const { dataDir, tokens, cleanup } = await legacy()
  const app = createDuckyTwister({ dataDir })
  app.db.exec(`UPDATE users SET name='春风', name_key='春风' WHERE id = 1;
    UPDATE users SET gender='female' WHERE id > 0;
    INSERT INTO verified_emails VALUES ('one',1), ('two',2)`)
  const base = await app.listen(0)
  t.after(() => app.close())
  t.after(cleanup)
  async function request(path, body) {
    const res = await fetch(base + '/api/rooms' + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + tokens[1] }, body,
    })
    assert.equal(res.status, 200)
    return res.json()
  }
  async function connect(token) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws')
    await once(ws, 'open')
    if (token) {
      ws.send(JSON.stringify({ type: 'auth', token }))
      assert.equal(JSON.parse((await once(ws, 'message'))[0]).type, 'ready')
    }
    return ws
  }
  async function frame(ws, type, count) {
    for await (const [bytes] of on(ws, 'message', { close: ['close'] })) {
      const data = JSON.parse(bytes)
      if (data.type === type && (count === undefined || data.onlineCount === count)) return data
    }
    assert.fail('连接提前关闭，未收到 ' + type)
  }

  const guest = await connect()
  const { rooms } = await request('')
  assert.equal(rooms.length, 1)
  const [{ id, name, isPlaza, code, ownerId, memberCount, onlineCount }] = rooms
  assert.deepEqual({ name, isPlaza, code, ownerId, memberCount, onlineCount },
    { name: '广场', isPlaza: true, code: '', ownerId: 0, memberCount: 0, onlineCount: 0 })
  guest.close()
  const a = await connect(tokens[0])
  const online = frame(a, 'presence', 2)
  const [another, b] = await Promise.all(tokens.map(connect))
  assert.equal((await online).roomId, id)
  const path = '/' + id
  const detail = await request(path)
  assert.equal(detail.room.memberCount, 2)
  assert.equal(detail.room.onlineCount, 2)
  assert.deepEqual(detail.members.map(m => [m.id, m.online]), [[1, true], [2, true]])
  assert.deepEqual(detail.members.map(m => m.name), ['春风', '晚秋'])
  const me = await fetch(base + '/api/me', { headers: { Authorization: 'Bearer ' + tokens[0] } })
  assert.equal((await me.json()).user.name, '春风')
  assert.ok(detail.members.every(m => !('gender' in m) && !('needsEmail' in m)))
  const typing = frame(b, 'typing')
  a.send(JSON.stringify({ type: 'typing', roomId: id }))
  assert.equal((await typing).user.name, '春风')
  const delivered = Promise.all([a, another, b].map(ws => frame(ws, 'message')))
  const form = new FormData()
  form.set('clientId', randomUUID())
  form.set('text', '大家好')
  const { message } = await request(path + '/messages', form)
  for (const event of await delivered) assert.deepEqual(event.message, message)
  a.close()
  await once(a, 'close')
  assert.equal((await request(path)).room.onlineCount, 2)
  const offline = frame(b, 'presence', 1)
  another.close()
  await offline
  assert.deepEqual((await request(path)).members.map(m => m.id), [2])
  // Swap the sole online account inside one presence aggregation window.
  const c = await connect(tokens[0])
  const swap = frame(c, 'presence', 1)
  b.close()
  await swap
  assert.deepEqual((await request(path)).members.map(m => m.id), [1])
})

test('0.3 旧库沿用广场编号、有效会话及已读记录，管理员配置错误会释放资源', async t => {
  const { dataDir, tokens, cleanup } = await legacy(3)
  const close = t.mock.fn()
  assert.throws(() => createDuckyTwister({ dataDir, mailer: { close }, moderatorIds: [500] }), /已注册/)
  assert.equal(close.mock.callCount(), 1)
  const app = createDuckyTwister({ dataDir, moderatorIds: [2] })
  t.after(async () => { await app.close(); await cleanup() })
  const base = await app.listen(0)
  async function get(path) {
    const res = await fetch(base + '/api/' + path, { headers: { Authorization: 'Bearer ' + tokens[1] } })
    assert.equal(res.status, 200)
    return res.json()
  }
  const { user } = await get('me')
  assert.equal(user.avatar, 35)
  assert.equal(user.moderator, true)
  assert.equal(user.needsEmail, false)
  assert.equal(user.gender, 'private')
  const { sessions } = await get('me/sessions')
  assert.equal(sessions[0].createdAt, null)
  assert.equal(sessions[0].current, true)
  const { rooms } = await get('rooms')
  assert.equal(rooms.length, 1)
  assert.equal(rooms[0].id, 2)
  assert.equal(rooms[0].lastMessage.text, '升级前公开消息')
  assert.equal(app.db.prepare('SELECT last_read_id FROM members WHERE room_id=2 AND user_id=2').get().last_read_id, 2)
  assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), [])
})
