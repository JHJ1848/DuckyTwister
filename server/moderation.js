import { HttpError, check, label, numberId } from './input.js'
import { publicUser } from './store.js'

function spam(message, until, now) {
  const error = new HttpError(429, 'SPAM', message)
  error.retryAfter = Math.max(1, Math.ceil((until - now) / 1000))
  throw error
}

function comparable(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '')
}

export function createModeration(store, moderatorIds = []) {
  const { db, sql, transaction, plazaId } = store
  // A future registration must never inherit privileges from a mistyped ID.
  // Erased accounts remain as tombstones, so their IDs cannot be reassigned.
  const account = sql('SELECT deleted FROM users WHERE id = ? AND id NOT IN (SELECT user_id FROM bot_identity)')
  const moderators = new Set()
  if (!Array.isArray(moderatorIds)) throw new Error('请先确认管理员配置只包含有效的现有账号编号')
  for (const id of new Set(moderatorIds)) {
    const user = Number.isSafeInteger(id) && id > 0 && account.get(id)
    if (!user) throw new Error('管理员账号不存在或编号无效，请先确认账号已注册')
    if (user.deleted) console.warn('已跳过注销账号的管理员授权，请清理管理员配置')
    else moderators.add(id)
  }
  const isModerator = id => moderators.has(id) && account.get(id)?.deleted === 0
  db.exec(`
    CREATE INDEX IF NOT EXISTS recent_posts ON messages(room_id, user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS plaza_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      reason TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE (reporter_id, message_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS reported_message ON plaza_reports(message_id);
    CREATE INDEX IF NOT EXISTS pending_reports ON plaza_reports(id) WHERE reason IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS forget_recalled_reports AFTER UPDATE OF recalled ON messages
      WHEN NEW.recalled = 1 BEGIN DELETE FROM plaza_reports WHERE message_id = NEW.id; END;
    CREATE TABLE IF NOT EXISTS plaza_mutes (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      until_ms INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS moderation_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL CHECK (action IN ('dismiss', 'remove', 'mute', 'remove_mute', 'unmute')),
      moderator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS action_subject ON moderation_actions(user_id);
    CREATE INDEX IF NOT EXISTS action_moderator ON moderation_actions(moderator_id);
  `)

  function mutedUntil(uid) {
    return sql('SELECT until_ms FROM plaza_mutes WHERE user_id = ? AND until_ms > ?')
      .get(uid, Date.now())?.until_ms ?? null
  }
  function checkMuted(uid) {
    const until = mutedUntil(uid)
    if (!until) return
    const error = new HttpError(403, 'MUTED', '你已被禁言，请在禁言结束后再发言')
    error.retryAfter = Math.max(1, Math.ceil((until - Date.now()) / 1000))
    throw error
  }

  // The caller checks clientId retries first. Only successful writes count across
  // sessions and restarts. Never keep a second copy or fingerprint of a post.
  function checkPost(uid, body, image, voice, roomId = plazaId) {
    if (roomId === plazaId) checkMuted(uid)
    else store.requireMember(roomId, uid, true)
    const now = Date.now()
    const twelfth = sql(`SELECT created_at FROM messages
      WHERE room_id = ? AND user_id = ? AND created_at > ?
      ORDER BY created_at DESC LIMIT 1 OFFSET 11`).get(roomId, uid, now - 2000)
    if (twelfth) spam('发言太快，请稍后再发', twelfth.created_at + 2000, now)

    const text = comparable(body.text)
    check(text || image || voice || body.file || body.stickerId || body.officialSticker, '请填写可见的文字或选择图片')
    if ([...text].length >= 4) {
      const recent = sql(`SELECT text, created_at FROM messages
        WHERE room_id = ? AND user_id = ? AND created_at > ? AND recalled = 0 AND text <> ''
        ORDER BY created_at DESC`).iterate(roomId, uid, now - 20_000)
      let count = 0
      for (const row of recent) {
        if (comparable(row.text) === text && ++count === 2)
          spam('请勿连续发送相同内容', row.created_at + 20_000, now)
      }
    }
    if (voice) {
      const duplicate = sql(`SELECT m.created_at FROM messages m JOIN voices v ON v.message_id = m.id
        WHERE m.room_id = ? AND m.user_id = ? AND m.created_at > ? AND v.data = ?
        ORDER BY m.created_at DESC LIMIT 1 OFFSET 1`).get(roomId, uid, now - 20_000, voice.data)
      if (duplicate) spam('请勿连续发送相同语音', duplicate.created_at + 20_000, now)
    }
    if (image) {
      const duplicate = sql(`SELECT m.created_at FROM messages m JOIN images i ON i.message_id = m.id
        WHERE m.room_id = ? AND m.user_id = ? AND m.created_at > ? AND m.bytes = ? AND i.full = ?
        ORDER BY m.created_at DESC LIMIT 1 OFFSET 1`).get(roomId, uid, now - 20_000, image.bytes, image.full)
      if (duplicate) spam('请勿连续发送相同图片', duplicate.created_at + 20_000, now)
    }
  }

  function erase(uid) {
    sql('DELETE FROM plaza_mutes WHERE user_id = ?').run(uid)
    sql('DELETE FROM plaza_reports WHERE reporter_id = ?').run(uid)
    sql(`DELETE FROM plaza_reports WHERE message_id IN
      (SELECT id FROM messages WHERE room_id = ? AND user_id = ?)`).run(plazaId, uid)
    sql('UPDATE moderation_actions SET user_id = NULL, message_id = NULL WHERE user_id = ?').run(uid)
    sql('UPDATE moderation_actions SET moderator_id = NULL WHERE moderator_id = ?').run(uid)
  }

  function record(uid, action, subject, messageId = null) {
    sql(`INSERT INTO moderation_actions (action, moderator_id, user_id, message_id, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(action, uid, subject, messageId, Date.now())
  }

  function report(uid, messageId, body) {
    const reason = label(body.reason, 2, 200, '请填写 2 至 200 个字符的举报原因')
    const row = sql(`SELECT m.user_id FROM messages m JOIN users u ON u.id = m.user_id
      WHERE m.room_id = ? AND m.id = ? AND m.recalled = 0 AND u.deleted = 0`).get(plazaId, messageId)
    check(row && store.visible(uid, row.user_id), '该消息不存在或已撤回', 404, 'MESSAGE_MISSING')
    check(row.user_id !== uid, '不能举报自己的消息')
    const result = sql(`INSERT INTO plaza_reports (reporter_id, message_id, reason, created_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(reporter_id, message_id) DO NOTHING`).run(uid, messageId, reason, Date.now())
    check(result.changes, '你已举报过这条消息，无需重复提交', 409, 'ALREADY_REPORTED')
    return row.user_id
  }

  function reports(uid) {
    const rows = sql(`SELECT r.id, r.message_id, r.reason, r.created_at FROM plaza_reports r
      JOIN messages m ON m.id = r.message_id JOIN users u ON u.id = m.user_id
      WHERE r.reason IS NOT NULL AND m.room_id = ? AND m.recalled = 0 AND u.deleted = 0
        AND m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?)
      ORDER BY r.id DESC LIMIT 100`).all(plazaId, uid)
    if (!rows.length) return { reports: [] }
    // Reuse the same per-viewer quote filtering as history and favorites.
    const ids = [...new Set(rows.map(row => row.message_id))].join(',')
    const { messages } = store.history(plazaId, new URLSearchParams({ ids }), uid)
    const byId = new Map(messages.map(message => [message.id, message]))
    return { reports: rows.map(row => ({
      id: row.id, message: byId.get(row.message_id), reason: row.reason, createdAt: row.created_at,
    })).filter(report => report.message) }
  }

  function decide(uid, id, { action, minutes }) {
    check(['dismiss', 'remove', 'mute', 'remove_mute'].includes(action), '请选择有效的处理方式')
    const mute = action === 'mute' || action === 'remove_mute'
    if (mute) check(Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080,
      '禁言时长需要是 1 至 10080 分钟的整数')
    const row = sql(`SELECT m.id, m.user_id FROM plaza_reports r
      JOIN messages m ON m.id = r.message_id JOIN users u ON u.id = m.user_id
      WHERE r.id = ? AND r.reason IS NOT NULL AND m.room_id = ? AND m.recalled = 0 AND u.deleted = 0`)
      .get(id, plazaId)
    check(row && store.visible(uid, row.user_id), '举报不存在、已处理或消息已撤回', 404, 'REPORT_MISSING')
    const subject = row.user_id
    let message, until
    if (mute) {
      until = Math.max(mutedUntil(subject) ?? 0, Date.now() + minutes * 60_000)
      sql(`INSERT INTO plaza_mutes (user_id, until_ms) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET until_ms = excluded.until_ms`).run(subject, until)
    }
    if (action === 'remove' || action === 'remove_mute') {
      message = store.recall(plazaId, subject, row.id).message
    } else {
      // Keep the uniqueness constraint but discard the reporter's free-form text.
      sql('UPDATE plaza_reports SET reason = NULL WHERE id = ?').run(id)
    }
    record(uid, action, subject, row.id)
    return { subject, message, until }
  }

  async function route({ method, path, uid, readJson, live, rate }) {
    const match = /^\/api\/rooms\/(\d+)\/messages\/(\d+)\/report$/.exec(path)
    if (!match && !path.startsWith('/api/moderation/')) return
    if (match) check(numberId(match[1]) === plazaId, '请在会话中举报', 403, 'PLAZA_ONLY')
    store.requireMember(plazaId, uid)
    if (!match) check(isModerator(uid), '仅管理员可处理举报和禁言', 403, 'MODERATOR_ONLY')

    function refresh(subject) {
      for (const id of moderators) if (store.visible(id, subject)) live.notify(id, { type: 'reports' })
    }
    if (match) {
      if (method !== 'POST') return
      rate('reports:' + uid, 12)
      const body = await readJson()
      const subject = report(uid, numberId(match[2]), body)
      refresh(subject)
      return { ok: true }
    }
    if (method === 'GET') {
      if (path === '/api/moderation/reports') return reports(uid)
      if (path === '/api/moderation/mutes') {
        const rows = sql(`SELECT u.id, u.name, u.avatar, u.avatar_version AS avatarVersion, pm.until_ms
          FROM plaza_mutes pm JOIN users u ON pm.user_id = u.id
          WHERE pm.until_ms > ? AND u.deleted = 0
            AND u.id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?)
          ORDER BY pm.until_ms DESC`).all(Date.now(), uid)
        return { mutes: rows.map(row => ({ user: publicUser(row), mutedUntil: row.until_ms })) }
      }
      if (path === '/api/moderation/actions') {
        const actions = sql(`SELECT id, action, created_at AS createdAt, moderator_id AS moderatorId,
          user_id AS userId, message_id AS messageId FROM moderation_actions ORDER BY id DESC LIMIT 100`).all()
        const blocked = store.blockedIds(uid)
        for (const row of actions) {
          if (blocked.has(row.userId)) row.userId = row.messageId = null
          if (blocked.has(row.moderatorId)) row.moderatorId = null
        }
        return { actions }
      }
    }
    const decision = /^\/api\/moderation\/reports\/(\d+)$/.exec(path)
    if (decision && method === 'POST') {
      const body = await readJson()
      const { subject, message, until } = transaction(() => decide(uid, numberId(decision[1]), body))
      if (message) live.broadcast({ type: 'recall', message })
      if (until) live.notify(subject, { type: 'mute', mutedUntil: until })
      refresh(subject)
      return { ok: true }
    }
    const unmute = /^\/api\/moderation\/mutes\/(\d+)$/.exec(path)
    if (unmute && method === 'DELETE') {
      const subject = numberId(unmute[1])
      transaction(() => {
        check(store.visible(uid, subject) && mutedUntil(subject), '该用户当前未被禁言', 404, 'MUTE_MISSING')
        sql('DELETE FROM plaza_mutes WHERE user_id = ?').run(subject)
        record(uid, 'unmute', subject)
      })
      live.notify(subject, { type: 'mute', mutedUntil: null })
      refresh(subject)
      return { ok: true }
    }
  }

  return { isModerator, mutedUntil, checkMuted, checkPost, erase, route }
}
