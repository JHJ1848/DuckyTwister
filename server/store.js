import { createSocial } from './social.js'
import { stickerLibrary } from './stickers.js'
import { initializeSearch } from './search.js'
import { pinyin } from 'pinyin-pro'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { check, numberId, validateClientId, microPreview } from './input.js'

// Existing databases restrict avatar to 0..11. Rebuild only users, retaining
// primary keys, the AUTOINCREMENT high-water mark and all referencing tables.
function upgrade(db, schema, transaction) {
  const oldUsers = !db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'gender')
  const oldMessages = !db.prepare('PRAGMA table_info(messages)').all().some(c => c.name === 'recalled')
  if (!oldUsers && !oldMessages) return
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    transaction(() => {
      if (oldUsers) {
        const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get()?.seq ?? 0
        const definition = schema.match(/CREATE TABLE IF NOT EXISTS users (\([\s\S]*?\) STRICT;)/)[1]
        db.exec('CREATE TABLE users_v3 ' + definition)
        const columns = 'id, name, name_key, avatar, salt, password_hash, created_at'
        db.exec(`INSERT INTO users_v3 (${columns}) SELECT ${columns} FROM users;
          DROP TABLE users;
          ALTER TABLE users_v3 RENAME TO users`)
        db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'users'").run(seq)
      }
      if (oldMessages) db.exec('ALTER TABLE messages ADD COLUMN recalled INTEGER NOT NULL DEFAULT 0 CHECK (recalled IN (0, 1))')
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('升级失败，存在失效的数据关联')
    })
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

export function publicUser({ id, name, avatar, avatarVersion, bot }) {
  // Some legacy accounts used their email address as their display name.
  return { id, name: name.includes('@') ? '用户' + id : name, avatar, avatarVersion, ...(bot && { bot: true }) }
}

const messageSelect = `
  SELECT m.id, m.room_id AS roomId, m.text, m.client_id AS clientId, m.created_at AS createdAt,
    u.id AS userId, u.name, u.avatar, u.avatar_version AS avatarVersion, m.recalled, m.width, m.height, m.bytes,
    expired.expired_at AS expiredAt, xp.post_id AS xId, xp.created_at AS xCreatedAt,
    bu.user_id AS bot, ba.user_id AS replyBot, f.name AS fileName, f.kind AS fileKind,
    f.bytes AS fileBytes, f.mime AS fileMime, rf.name AS replyFile,
    ms.asset_id AS stickerId, ms.official AS officialSticker, sa.animated, rs.official AS replyOfficial, rs.asset_id AS replySticker,
    v.mime AS voiceMime, v.duration AS voiceDuration, rv.message_id AS replyVoice,
    (SELECT json_group_array(json_object('userId', t.user_id, 'start', t.start, 'end', t.end) ORDER BY t.start)
      FROM mentions t WHERE t.message_id = m.id) AS tags,
    r.id AS replyId, r.text AS replyText, r.recalled AS replyRecalled, r.bytes AS replyBytes,
    a.id AS authorId, a.name AS authorName, a.avatar AS authorAvatar, a.avatar_version AS authorVersion
  FROM messages m JOIN users u ON u.id = m.user_id
  LEFT JOIN messages r ON r.id = m.reply_to AND r.room_id = m.room_id
  LEFT JOIN users a ON a.id = r.user_id
  LEFT JOIN voices v ON v.message_id = m.id
  LEFT JOIN voices rv ON rv.message_id = r.id
  LEFT JOIN message_stickers ms ON ms.message_id = m.id
  LEFT JOIN sticker_assets sa ON sa.id = ms.asset_id
  LEFT JOIN message_stickers rs ON rs.message_id = r.id
  LEFT JOIN message_expiry expired ON expired.message_id = m.id
  LEFT JOIN x_relay_posts xp ON xp.message_id = m.id
  LEFT JOIN bot_identity bu ON bu.user_id = u.id
  LEFT JOIN bot_identity ba ON ba.user_id = a.id
  LEFT JOIN attachments f ON f.message_id = m.id
  LEFT JOIN attachments rf ON rf.message_id = r.id AND rf.kind = 'file'
`

export function openStore(dataDir, maxMiB) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dataDir, 'duckytwister.sqlite'))
  try {
    return initialize(db, maxMiB)
  } catch (error) {
    db.close()
    throw error
  }
}

function initialize(db, maxMiB) {
  const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')
  db.exec(schema)
  const pageSize = db.prepare('PRAGMA page_size').get().page_size
  db.exec('PRAGMA max_page_count = ' + Math.floor(maxMiB * 1024 ** 2 / pageSize))

  // All SQL below uses fixed statements or a bounded set of query variants.
  const statements = new Map()
  function sql(query) {
    if (!statements.has(query)) statements.set(query, db.prepare(query))
    return statements.get(query)
  }

  function transaction(task) {
    if (db.isTransaction) return task()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = task()
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }

  upgrade(db, schema, transaction)
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'deleted')) {
    db.exec('ALTER TABLE users ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))')
  }

  db.exec(`CREATE TABLE IF NOT EXISTS message_expiry (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    expired_at INTEGER NOT NULL
  ) STRICT`)
  initializeSearch(db)
  // Pre-release relays embedded the timestamp in the text. Only rewrite rows
  // anchored in the relay ledger, never user-authored lookalikes.
  if (!db.prepare('PRAGMA table_info(x_relay_posts)').all().some(c => c.name === 'created_at')) {
    transaction(() => {
      db.exec("ALTER TABLE x_relay_posts ADD COLUMN created_at TEXT NOT NULL DEFAULT ''")
      const rows = sql(`SELECT m.id, m.created_at, substr(m.text,1,80) AS prefix FROM x_relay_posts x
        JOIN messages m ON x.message_id=m.id`).all()
      for (const row of rows) {
        const match = /^转发自 X · @thsottiaux · (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\n/.exec(row.prefix)
        sql('UPDATE x_relay_posts SET created_at=? WHERE message_id=?').run(
          match?.[1] ?? new Date(row.created_at).toISOString(), row.id)
        if (match) sql('UPDATE messages SET text=substr(text,?) WHERE id=?').run(match[0].length + 1, row.id)
      }
    })
  }

  function blockedIds(userId) {
    return new Set(sql('SELECT blocked_id FROM user_blocks WHERE user_id = ?').all(userId).map(row => row.blocked_id))
  }
  function visible(viewerId, subjectId) {
    return !sql('SELECT 1 FROM user_blocks WHERE user_id = ? AND blocked_id = ?').get(viewerId, subjectId)
  }
  function blocks(userId) {
    return sql(`SELECT u.id, u.name, u.avatar, u.avatar_version AS avatarVersion,
      EXISTS(SELECT 1 FROM bot_identity WHERE user_id = u.id) AS bot FROM users u
      JOIN user_blocks b ON u.id = b.blocked_id WHERE b.user_id = ? ORDER BY u.id`).all(userId).map(publicUser)
  }
  function block(userId, target, enabled) {
    check(target !== userId, '不能屏蔽自己')
    if (!enabled) {
      return sql('DELETE FROM user_blocks WHERE user_id = ? AND blocked_id = ?').run(userId, target).changes
    }
    check(sql('SELECT 1 FROM users WHERE id = ? AND deleted = 0').get(target), '用户不存在', 404, 'USER_MISSING')
    if (!visible(userId, target)) return 0
    check(sql('SELECT count(*) AS n FROM user_blocks WHERE user_id = ?').get(userId).n < 1000,
      '屏蔽人数已达上限', 409, 'BLOCK_LIMIT')
    return transaction(() => {
      const changed = sql('INSERT INTO user_blocks (user_id, blocked_id) VALUES (?, ?)').run(userId, target).changes
      if (changed) social.onBlock(userId, target)
      return changed
    })
  }
  function erase(userId) {
    social.erase(userId)
    sql('DELETE FROM sessions WHERE user_id = ?').run(userId)
    sql('DELETE FROM verified_emails WHERE user_id = ?').run(userId)
    sql('DELETE FROM avatars WHERE user_id = ?').run(userId)
    sql('DELETE FROM presence_preferences WHERE user_id = ?').run(userId)
    sql('DELETE FROM user_stickers WHERE user_id = ?').run(userId)
    sql('DELETE FROM message_stickers WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)').run(userId)
    sql('DELETE FROM user_blocks WHERE user_id = ? OR blocked_id = ?').run(userId, userId)
    sql('DELETE FROM members WHERE user_id = ?').run(userId)
    sql('DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)').run(userId)
    sql('DELETE FROM feedback_events WHERE user_id = ?').run(userId)
    sql('DELETE FROM images WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)').run(userId)
    sql('DELETE FROM voices WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)').run(userId)
    sql('DELETE FROM mentions WHERE user_id = ?').run(userId)
    sql('DELETE FROM mentions WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)').run(userId)
    sql(`UPDATE messages SET text = '', reply_to = NULL, recalled = 1, width = NULL, height = NULL,
      bytes = NULL WHERE user_id = ?`).run(userId)
    // Keep an inert foreign-key target for anonymous tombstones and old room ownership.
    sql(`UPDATE users SET name = '已注销用户', name_key = char(1) || id, deleted = 1, avatar = 0,
      avatar_version = NULL, gender = NULL, salt = X'', password_hash = X'', created_at = 0 WHERE id = ?`).run(userId)
  }

  // Reserve a non-account owner without rebuilding rooms or its foreign keys.
  // An empty name key cannot be registered or used to sign in.
  const plazaId = transaction(() => {
    const system = sql('SELECT name_key FROM users WHERE id = 0').get()
    if (system && system.name_key !== '') throw new Error('系统保留编号已被占用')
    const existing = sql('SELECT id FROM rooms WHERE owner_id = 0').get()
    if (existing) return existing.id
    const now = Date.now()
    if (!system) sql(`INSERT INTO users (id, name, name_key, avatar, salt, password_hash, created_at)
      VALUES (0, '', '', 0, X'', X'', ?)`).run(now)
    const id = sql(`INSERT INTO rooms (name, cover, owner_id, code, created_at)
      VALUES ('广场', 0, 0, '', ?)`).run(now).lastInsertRowid
    // Include existing sessions on upgrade, even before the next login.
    sql('INSERT INTO members (room_id, user_id) SELECT ?, id FROM users WHERE id > 0').run(id)
    return id
  })

  function ensurePlaza(userId) {
    sql(`INSERT INTO members (room_id, user_id, last_read_id)
      SELECT ?, ?, COALESCE(MAX(id), 0) FROM messages WHERE room_id = ?
      ON CONFLICT(room_id, user_id) DO NOTHING`).run(plazaId, userId, plazaId)
  }
  function access(roomId, uid, write = false) {
    if (roomId === plazaId) return { kind: 'plaza', floor: 0 }
    return social.access(roomId, uid, write)
  }
  function toMessage(row, viewerId, blocked, floor = 0) {
    if (!row) return null
    const { id, roomId, text, clientId, createdAt, userId, name, avatar, avatarVersion, width, height, bytes } = row
    return {
      id, roomId, text, clientId, createdAt, user: publicUser({ id: userId, name, avatar, avatarVersion, bot: row.bot }),
      ...(row.recalled && { recalled: true }),
      ...(row.expiredAt && { expired: true }),
      ...(row.xId && !row.recalled && { xPost: { id: row.xId, createdAt: row.xCreatedAt } }),
      image: bytes ? { width, height, bytes, ...(row.fileKind === 'original' && {
        original: { bytes: row.fileBytes, mime: row.fileMime },
      }) } : null,
      ...(row.fileKind === 'file' && { document: { name: row.fileName, bytes: row.fileBytes, mime: row.fileMime } }),
      ...(row.stickerId && { stickerId: row.stickerId, animated: !!row.animated }),
      ...(row.officialSticker && { officialSticker: row.officialSticker }),
      ...(row.voiceMime && { voice: { duration: row.voiceDuration, mime: row.voiceMime } }),
      ...(row.tags && row.tags !== '[]' && { mentions: JSON.parse(row.tags) }),
      replyTo: row.replyId > floor && (blocked ? !blocked.has(row.authorId) : !viewerId || visible(viewerId, row.authorId)) ? {
        id: row.replyId,
        user: publicUser({ id: row.authorId, name: row.authorName, avatar: row.authorAvatar, avatarVersion: row.authorVersion, bot: row.replyBot }),
        text: row.replyText, hasImage: !!row.replyBytes,
        ...(row.replyVoice && { hasVoice: true }),
        ...(row.replyFile && { fileName: row.replyFile }),
        ...(row.replyOfficial && { officialSticker: row.replyOfficial }),
        ...(row.replySticker && { stickerId: row.replySticker }),
        ...(row.replyRecalled && { recalled: true }),
      } : null,
    }
  }
  const visibleMessages = ' AND m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?)'
  function requireMember(roomId, userId, write = false) {
    const permission = access(roomId, userId, write)
    const membership = sql(`SELECT r.id, r.name, r.owner_id AS ownerId, r.code, r.cover,
      r.created_at AS createdAt, m.last_read_id AS lastRead
      FROM rooms r JOIN members m ON m.room_id = r.id WHERE r.id = ? AND m.user_id = ?`).get(roomId, userId)
    check(membership, '你未加入这个房间或房间已解散', 403, 'NOT_MEMBER')
    return { ...membership, kind: permission.kind, floor: permission.floor }
  }

  function receipts(roomId, userId) {
    const row = sql(`SELECT m.last_read_id AS readThrough, coalesce(d.delivered_id,0) AS deliveredThrough
      FROM members m LEFT JOIN room_delivery d ON d.room_id=m.room_id AND d.user_id=m.user_id
      WHERE m.room_id=? AND m.user_id=?`).get(roomId, userId)
    return row && { readThrough: row.readThrough, deliveredThrough: Math.max(row.readThrough, row.deliveredThrough) }
  }

  function room(roomId, userId, onlineCount, memberCount = onlineCount) {
    const { lastRead, floor, ...details } = requireMember(roomId, userId)
    const last = sql(messageSelect + ' WHERE m.room_id = ? AND m.id > ?' + visibleMessages + ' ORDER BY m.id DESC LIMIT 1')
      .get(roomId, floor, userId)
    const unread = sql('SELECT COUNT(*) AS total FROM messages m WHERE room_id = ? AND id > ? AND user_id <> ? AND recalled = 0' + visibleMessages)
      .get(roomId, Math.max(floor, lastRead), userId, userId).total
    const description = social.describe(roomId, userId)
    const peer = description.kind === 'direct' && description.peer && receipts(roomId, description.peer.id)
    return {
      ...details, ...description, isPlaza: roomId === plazaId, code: '', floor, memberCount, onlineCount,
      ...(peer && { peerDeliveredThrough: peer.deliveredThrough, peerReadThrough: peer.readThrough }),
      lastMessage: toMessage(last, userId, undefined, floor), unread, readThrough: lastRead,
    }
  }

  function page(rows, viewerId, more, floor = 0) {
    const blocked = rows.some(row => row.replyId) ? blockedIds(viewerId) : undefined
    return { messages: rows.map(row => toMessage(row, viewerId, blocked, floor)), more }
  }

  function history(roomId, params, viewerId = 0) {
    const { floor } = access(roomId, viewerId)
    const { before, after, limit = '40', q = '', images, ids, around, repliesTo } = Object.fromEntries(params)
    if (params.has?.('clientId')) {
      check(params.size === 1, '按发送编号查询不能同时使用其他条件')
      const found = existing(roomId, viewerId, validateClientId(params.get('clientId')))
      return { messages: found ? [found] : [], more: false }
    }
    if (ids !== undefined) {
      const keys = ids.split(',')
      check(keys.length <= 100 && [...params].length === 1, '按编号查询仅支持 1 至 100 条消息')
      const rows = sql(messageSelect + ' WHERE m.room_id = ? AND m.id > ?' + visibleMessages + ` AND m.id IN (SELECT value FROM json_each(?))
        ORDER BY m.id`).all(roomId, floor, viewerId, JSON.stringify(keys.map(numberId)))
      return page(rows, viewerId, false, floor)
    }
    check(!(before && after), '翻页方向冲突')
    check([...q].length <= 100 && !q.includes('\0'), '搜索词最多 100 字符')
    const size = Math.min(numberId(limit), 80)
    if (around !== undefined) {
      check([...params].every(([key]) => key === 'around' || key === 'limit'), '定位不能同时使用其他条件')
      const target = numberId(around)
      const base = messageSelect + ' WHERE m.room_id = ? AND m.id > ?' + visibleMessages
      const first = Math.floor(size / 2)
      const left = sql(base + ' AND m.id < ? ORDER BY m.id DESC LIMIT ?').all(roomId, floor, viewerId, target, first + 1)
      const right = sql(base + ' AND m.id >= ? ORDER BY m.id LIMIT ?').all(roomId, floor, viewerId, target, size - first + 1)
      check(right[0]?.id === target, '该消息不存在', 404, 'MESSAGE_MISSING')
      const rows = left.slice(0, first).reverse().concat(right.slice(0, size - first))
      return { ...page(rows, viewerId, left.length > first, floor), moreAfter: right.length > size - first }
    }
    const args = [roomId, floor, viewerId]
    let query = messageSelect + ' WHERE m.room_id = ? AND m.id > ?' + visibleMessages
    if (repliesTo !== undefined) {
      const parent = numberId(repliesTo)
      requireMessage(roomId, parent, viewerId)
      query += ' AND m.reply_to = ? AND m.recalled = 0'
      args.push(parent)
    }
    if (before || after) {
      query += after ? ' AND m.id > ?' : ' AND m.id < ?'
      args.push(after === '0' ? 0 : numberId(before || after))
    }
    if (images === '1') query += ' AND m.bytes IS NOT NULL'
    if (q) {
      query += ' AND instr(lower(m.text), lower(?)) > 0'
      args.push(q)
    }
    query += after ? ' ORDER BY m.id ASC LIMIT ?' : ' ORDER BY m.id DESC LIMIT ?'
    const rows = sql(query).all(...args, size + 1)
    const more = rows.length > size
    if (more) rows.pop()
    if (!after) rows.reverse()
    return page(rows, viewerId, more, floor)
  }

  function existing(roomId, userId, clientId) {
    const { floor } = access(roomId, userId)
    const row = sql(messageSelect + ' WHERE m.room_id = ? AND m.user_id = ? AND m.client_id = ?')
      .get(roomId, userId, clientId)
    check(!row || row.id > floor, '此消息已超出可见历史范围', 409, 'STALE_MESSAGE')
    return toMessage(row, userId, undefined, floor)
  }
  function requireMessage(roomId, id, viewerId, tombstone = false) {
    const { floor } = access(roomId, viewerId)
    const row = id > floor && sql('SELECT m.user_id AS userId,m.recalled FROM messages m WHERE m.room_id = ? AND m.id = ?' +
      visibleMessages).get(roomId, id, viewerId)
    check(row && (tombstone || !row.recalled), '该消息不存在', 404, 'MESSAGE_MISSING')
    return row
  }

  const stickers = stickerLibrary({ sql, transaction, image, requireMessage })
  function append(roomId, userId, { clientId, text, replyTo, mentions = [], stickerId, officialSticker }, image, voice, attachment) {
    access(roomId, userId, true)
    if (replyTo) requireMessage(roomId, replyTo, userId)
    for (const tag of mentions) {
      const target = sql(`SELECT u.id, u.name FROM users u JOIN members b ON b.user_id = u.id
        WHERE b.room_id = ? AND u.id = ? AND u.deleted = 0`).get(roomId, tag.userId)
      check(target && visible(userId, target.id) && text.slice(tag.start, tag.end) === '@' + publicUser(target).name,
        '提及的用户不可用或已改名，请重新选择', 400, 'MENTION_INVALID')
    }
    return transaction(() => {
      const dimensions = stickerId ? stickers.get(userId, stickerId) : image
      const id = sql(`INSERT INTO messages
        (room_id, user_id, client_id, text, created_at, reply_to, width, height, bytes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(roomId, userId, clientId, text, Date.now(), replyTo,
          dimensions?.width ?? null, dimensions?.height ?? null, dimensions?.bytes ?? null).lastInsertRowid
      if (stickerId || officialSticker) sql('INSERT INTO message_stickers (message_id,asset_id,official) VALUES (?,?,?)')
        .run(id, stickerId ?? null, officialSticker ?? null)
      if (image) {
        sql('INSERT INTO images (message_id, thumb, full) VALUES (?, ?, ?)').run(id, image.thumb, image.full)
        if (image.micro !== undefined) sql('INSERT INTO image_micro(message_id,data) VALUES(?,?)').run(id, image.micro)
      }
      if (attachment) {
        const { kind, name, extension, mime, data } = attachment
        sql('INSERT INTO attachments(message_id,kind,name,extension,mime,bytes,data) VALUES (?,?,?,?,?,?,?)')
          .run(id, kind, name, extension, mime, data.length, data)
      }
      if (voice) sql('INSERT INTO voices (message_id, mime, duration, data) VALUES (?, ?, ?, ?)')
        .run(id, voice.mime, voice.duration, voice.data)
      for (const tag of mentions) {
        const unread = tag.userId !== userId && visible(tag.userId, userId)
        sql('INSERT INTO mentions (message_id, user_id, start, end, unread) VALUES (?, ?, ?, ?, ?)')
          .run(id, tag.userId, tag.start, tag.end, Number(unread))
      }
      return toMessage(sql(messageSelect + ' WHERE m.id = ?').get(id))
    })
  }

  function recall(roomId, userId, messageId) {
    const { kind, floor } = access(roomId, userId)
    return retire(roomId, userId, messageId, kind, floor)
  }
  // Lifecycle jobs must still be able to expire a departed author's media.
  function expire(roomId, authorId, messageId, mediaOnly = false) {
    return retire(roomId, authorId, messageId, 'expiry', 0, mediaOnly)
  }
  function retire(roomId, userId, messageId, kind, floor, mediaOnly = false) {
    return transaction(() => {
      const row = sql('SELECT user_id, recalled FROM messages WHERE id = ? AND room_id = ?').get(messageId, roomId)
      check(row && messageId > floor && visible(userId, row.user_id), '该消息不存在', 404, 'MESSAGE_MISSING')
      check(row.user_id === userId || (kind === 'group' && social.canModerate(roomId, userId, row.user_id)),
        '只能撤回自己的消息', 403, 'AUTHOR_ONLY')
      if (!row.recalled) {
        if (kind === 'group' && row.user_id !== userId) social.audit(roomId, userId, 'recall', row.user_id)
        sql('DELETE FROM images WHERE message_id = ?').run(messageId)
        sql('DELETE FROM message_stickers WHERE message_id = ?').run(messageId)
        sql('DELETE FROM attachments WHERE message_id = ?').run(messageId)
        if (kind === 'expiry') sql('INSERT OR IGNORE INTO message_expiry VALUES(?,?)').run(messageId, Date.now())
        else sql('DELETE FROM message_expiry WHERE message_id=?').run(messageId)
        sql('DELETE FROM voices WHERE message_id = ?').run(messageId)
        if (mediaOnly) {
          sql('UPDATE messages SET width=NULL,height=NULL,bytes=NULL WHERE id=?').run(messageId)
        } else {
          sql('DELETE FROM feedback_events WHERE message_id = ?').run(messageId)
          sql('DELETE FROM mentions WHERE message_id = ?').run(messageId)
          sql(`UPDATE messages SET recalled = 1, text = '', reply_to = NULL, width = NULL, height = NULL, bytes = NULL
            WHERE id = ?`).run(messageId)
        }
      }
      const message = toMessage(sql(messageSelect + ' WHERE m.id = ?').get(messageId), userId, undefined, floor)
      return { message, changed: !row.recalled }
    })
  }

  // Forward only the chosen content. Never carry a source author, quote, real
  // mention ID, EXIF-bearing original, bot instruction, or source-room pointer.
  function shareContent(roomId, userId, messageId) {
    requireMessage(roomId, messageId, userId)
    const row = sql(messageSelect + ' WHERE m.id=? AND m.room_id=?').get(messageId, roomId)
    check(row && !row.bot && !row.expiredAt && !row.stickerId && !row.officialSticker && !row.voiceMime,
      '这条消息无法分享', 403, 'SHARE_RESTRICTED')
    const body = { text: row.text, mentions: [], replyTo: null }
    let image, attachment
    if (row.bytes) {
      const data = sql('SELECT full,thumb FROM images WHERE message_id=?').get(messageId)
      check(data, '图片已失效', 404, 'IMAGE_MISSING')
      image = { ...data, micro: sql('SELECT data FROM image_micro WHERE message_id=?').get(messageId)?.data,
        width: row.width, height: row.height, bytes: row.bytes }
    } else if (row.fileKind === 'file') {
      attachment = sql('SELECT name,kind,extension,mime,data FROM attachments WHERE message_id=?').get(messageId)
      body.file = true
    }
    check(row.text || image || attachment, '该内容不可分享')
    return { body, image, attachment }
  }

  function delivered(roomId, userId, messageId) {
    const id = numberId(messageId)
    check(access(roomId, userId).kind === 'direct')
    const row = requireMessage(roomId, id, userId, true)
    check(row.userId !== userId, '只能确认收到对方的消息')
    return sql(`INSERT INTO room_delivery(room_id,user_id,delivered_id) VALUES(?,?,?)
      ON CONFLICT(room_id,user_id) DO UPDATE SET delivered_id=excluded.delivered_id
      WHERE delivered_id < excluded.delivered_id`).run(roomId, userId, id).changes > 0
  }

  function read(roomId, userId, messageId) {
    const id = numberId(messageId)
    requireMessage(roomId, id, userId, true)
    return sql(`UPDATE members SET last_read_id = ? WHERE room_id = ? AND user_id = ? AND last_read_id < ?`)
      .run(id, roomId, userId, id).changes > 0
  }
  // Message IDs and sticker asset IDs are immutable AUTOINCREMENT keys. Never
  // select the binary columns while checking visibility or conditional requests.
  function imageInfo(roomId, messageId, size, viewerId) {
    check(['thumb', 'full', 'micro'].includes(size), '图片尺寸无效')
    check(messageId > access(roomId, viewerId).floor, '资源不可访问', 404, 'MESSAGE_MISSING')
    const row = sql(`SELECT m.client_id AS version, s.asset_id AS asset FROM messages m
      LEFT JOIN message_stickers s ON m.id=s.message_id
      WHERE m.id=? AND m.room_id=? AND m.recalled=0 AND m.bytes IS NOT NULL
      AND (s.asset_id IS NOT NULL OR EXISTS(SELECT 1 FROM images i WHERE i.message_id=m.id))` +
      visibleMessages).get(messageId, roomId, viewerId)
    check(row, '图片不存在', 404, 'IMAGE_MISSING')
    return row
  }

  // One bounded queue per database, no eager scan or startup rewrite. Only
  // missing previews enter this queue. A busy queue is retryable by one cell.
  const preparing = new Map()
  let tail = Promise.resolve()
  let nextStart = 0
  async function micro(roomId, messageId, viewerId) {
    const { asset } = imageInfo(roomId, messageId, 'micro', viewerId)
    const key = asset ? 's' + asset : 'm' + messageId
    const cached = asset ? sql('SELECT data FROM sticker_micro WHERE asset_id=?').get(asset)
      : sql('SELECT data FROM image_micro WHERE message_id=?').get(messageId)
    if (cached) return cached.data ?? image(roomId, messageId, 'thumb', viewerId)
    if (!preparing.has(key)) {
      check(preparing.size < 32, '预览生成繁忙，请重试', 429, 'RATE_LIMIT')
      const work = tail.then(async () => {
        const delay = nextStart - performance.now()
        if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
        nextStart = performance.now() + 50
        const thumb = image(roomId, messageId, 'thumb', viewerId)
        const preview = await microPreview(thumb)
        imageInfo(roomId, messageId, 'micro', viewerId)
        if (asset) sql('INSERT OR IGNORE INTO sticker_micro(asset_id,data) VALUES(?,?)').run(asset, preview)
        else sql('INSERT OR IGNORE INTO image_micro(message_id,data) VALUES(?,?)').run(messageId, preview)
        return preview ?? thumb
      }).finally(() => preparing.delete(key))
      preparing.set(key, work)
      tail = work.then(() => {}, () => {})
    }
    const result = await preparing.get(key)
    imageInfo(roomId, messageId, 'micro', viewerId)
    return result
  }

  function image(roomId, messageId, size, viewerId) {
    check(messageId > access(roomId, viewerId).floor, '资源不可访问', 404, 'MESSAGE_MISSING')
    check(size === 'thumb' || size === 'full', '图片尺寸无效')
    const result = sql(`SELECT coalesce(i.${size}, a.${size}) AS data FROM messages m
      LEFT JOIN images i ON m.id = i.message_id
      LEFT JOIN message_stickers s ON m.id = s.message_id
      LEFT JOIN sticker_assets a ON a.id = s.asset_id
      WHERE m.id = ? AND m.room_id = ? AND m.recalled = 0` + visibleMessages).get(messageId, roomId, viewerId)
    check(result?.data, '图片不存在', 404, 'IMAGE_MISSING')
    return result.data
  }

  function attachment(roomId, messageId, viewerId, kind, metadataOnly = false) {
    check(messageId > access(roomId, viewerId).floor, '资源不可访问', 404, 'MESSAGE_MISSING')
    const result = sql(`SELECT f.name, f.mime, ${metadataOnly ? 'm.client_id AS version' : 'f.data'} FROM attachments f JOIN messages m ON m.id = f.message_id
      WHERE f.message_id = ? AND f.kind = ? AND m.room_id = ? AND m.recalled = 0` + visibleMessages)
      .get(messageId, kind, roomId, viewerId)
    check(result, '文件已失效或不可访问', 404, 'FILE_MISSING')
    return result
  }

  function voice(roomId, messageId, viewerId) {
    check(messageId > access(roomId, viewerId).floor, '资源不可访问', 404, 'MESSAGE_MISSING')
    const result = sql(`SELECT v.mime, v.data FROM voices v JOIN messages m ON m.id = v.message_id
      WHERE v.message_id = ? AND m.room_id = ? AND m.recalled = 0` + visibleMessages).get(messageId, roomId, viewerId)
    check(result, '语音不存在', 404, 'VOICE_MISSING')
    return result
  }

  function inbox(roomId, userId) {
    const { floor } = access(roomId, userId)
    const source = ` FROM mentions t JOIN messages m ON m.id = t.message_id
      WHERE t.user_id = ? AND t.unread = 1 AND m.room_id = ? AND m.id > ? AND m.recalled = 0` + visibleMessages
    const count = sql('SELECT count(DISTINCT t.message_id) AS n' + source).get(userId, roomId, floor, userId).n
    const ids = count ? sql('SELECT DISTINCT t.message_id AS id' + source + ' ORDER BY t.message_id LIMIT 40')
      .all(userId, roomId, floor, userId).map(row => row.id) : []
    return { count, ids }
  }

  function readMention(roomId, userId, messageId) {
    const id = numberId(messageId)
    requireMessage(roomId, id, userId)
    return sql('UPDATE mentions SET unread = 0 WHERE message_id = ? AND user_id = ? AND unread = 1')
      .run(id, userId).changes > 0
  }

  const phonetics = new Map()
  function matches(user, q) {
    if (!q || user.name.toLowerCase().includes(q)) return true
    if (!/^[a-z0-9]+$/.test(q)) return false
    let keys = phonetics.get(user.id)
    if (keys?.name !== user.name) {
      const parts = pinyin(user.name.toLowerCase(), { type: 'array', toneType: 'none' })
      keys = { name: user.name, full: parts.join(''), initials: parts.map(s => s[0]).join('') }
      if (phonetics.size >= 10000) phonetics.delete(phonetics.keys().next().value)
      phonetics.set(user.id, keys)
    }
    return keys.full.includes(q) || keys.initials.includes(q)
  }

  function preferences(uid, patch) {
    const row = sql('SELECT status, dnd FROM presence_preferences WHERE user_id = ?').get(uid)
    const value = { status: row?.status ?? 'online', dnd: !!row?.dnd }
    if (patch) {
      const { status = value.status, dnd = value.dnd } = patch
      check(['online', 'away', 'busy', 'invisible'].includes(status) && typeof dnd === 'boolean')
      if (value.status === status && value.dnd === dnd) return value
      sql(`INSERT INTO presence_preferences (user_id,status,dnd) VALUES (?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET status=excluded.status, dnd=excluded.dnd`).run(uid, status, Number(dnd))
      return { status, dnd }
    }
    return value
  }

  function directory(roomId, viewerId, params, state) {
    access(roomId, viewerId)
    const { q = '', limit = '40', after, ids } = Object.fromEntries(params)
    check(q.length <= 100 && !q.includes('\0'), '搜索词过长')
    const needle = q.trim().toLowerCase()
    const size = Math.min(numberId(limit), 80)
    const members = []
    const args = [roomId, after && after !== '0' ? numberId(after) : 0, viewerId]
    let query = `SELECT u.id, u.name, u.avatar, u.avatar_version AS avatarVersion,
      EXISTS(SELECT 1 FROM bot_identity WHERE user_id = u.id) AS bot
      FROM members b JOIN users u ON u.id = b.user_id
      WHERE b.room_id = ? AND b.user_id > ? AND u.deleted = 0
      AND b.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?)`
    if (roomId === plazaId) {
      query += ` AND (u.id = ? OR EXISTS(SELECT 1 FROM friends WHERE user_id=? AND friend_id=u.id)
        OR NOT EXISTS (SELECT 1 FROM social_settings ss WHERE ss.user_id=u.id
          AND json_extract(ss.settings, '$.discoverable')=0))`
      args.push(viewerId, viewerId)
    }
    if (ids !== undefined) {
      const keys = ids.split(',')
      check(keys.length <= 80)
      query += ' AND b.user_id IN (SELECT value FROM json_each(?))'
      args.push(JSON.stringify(keys.map(numberId)))
    }
    for (const row of sql(query + ' ORDER BY b.user_id').iterate(...args)) {
      const user = publicUser(row)
      if (!matches(user, needle)) continue
      if (members.length === size) return { members, more: true }
      members.push({ ...user, ...state(user.id) })
    }
    return { members, more: false }
  }

  const store = { db, sql, transaction, plazaId, ensurePlaza, requireMember, requireMessage, room, delivered, receipts,
    attachment, shareContent, expire, preferences, stickers, directory, inbox, readMention, voice, messageSelect, visibleMessages, page,
    history, existing, append, recall, read, image, imageInfo, micro, blockedIds, blocks, block, visible, erase }
  const social = createSocial(store)
  store.social = social
  return store
}
