import { stickerLibrary } from './stickers.js'
import { initializeSearch } from './search.js'
import { pinyin } from 'pinyin-pro'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { check, numberId, validateClientId } from './input.js'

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

export function publicUser({ id, name, avatar, avatarVersion }) {
  // Some legacy accounts used their email address as their display name.
  return { id, name: name.includes('@') ? '用户' + id : name, avatar, avatarVersion }
}

const messageSelect = `
  SELECT m.id, m.room_id AS roomId, m.text, m.client_id AS clientId, m.created_at AS createdAt,
    u.id AS userId, u.name, u.avatar, u.avatar_version AS avatarVersion, m.recalled, m.width, m.height, m.bytes,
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

  initializeSearch(db)

  function blockedIds(userId) {
    return new Set(sql('SELECT blocked_id FROM user_blocks WHERE user_id = ?').all(userId).map(row => row.blocked_id))
  }
  function visible(viewerId, subjectId) {
    return !sql('SELECT 1 FROM user_blocks WHERE user_id = ? AND blocked_id = ?').get(viewerId, subjectId)
  }
  function blocks(userId) {
    return sql(`SELECT u.id, u.name, u.avatar, u.avatar_version AS avatarVersion FROM users u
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
    return sql('INSERT INTO user_blocks (user_id, blocked_id) VALUES (?, ?)').run(userId, target).changes
  }
  function erase(userId) {
    sql('DELETE FROM sessions WHERE user_id = ?').run(userId)
    sql('DELETE FROM verified_emails WHERE user_id = ?').run(userId)
    sql('DELETE FROM avatars WHERE user_id = ?').run(userId)
    sql('DELETE FROM presence_preferences WHERE user_id = ?').run(userId)
    sql('DELETE FROM user_stickers WHERE user_id = ?').run(userId)
    sql('DELETE FROM message_stickers WHERE message_id IN (SELECT id FROM messages WHERE user_id = ?)').run(userId)
    sql('DELETE FROM user_blocks WHERE user_id = ? OR blocked_id = ?').run(userId, userId)
    sql('DELETE FROM members WHERE user_id = ?').run(userId)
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
  function requirePlaza(roomId) {
    check(roomId === plazaId, '仅支持公共广场', 403, 'PLAZA_ONLY')
  }
  function toMessage(row, viewerId, blocked) {
    if (!row) return null
    const { id, roomId, text, clientId, createdAt, userId, name, avatar, avatarVersion, width, height, bytes } = row
    return {
      id, roomId, text, clientId, createdAt, user: publicUser({ id: userId, name, avatar, avatarVersion }),
      ...(row.recalled && { recalled: true }),
      image: bytes ? { width, height, bytes } : null,
      ...(row.stickerId && { stickerId: row.stickerId, animated: !!row.animated }),
      ...(row.officialSticker && { officialSticker: row.officialSticker }),
      ...(row.voiceMime && { voice: { duration: row.voiceDuration, mime: row.voiceMime } }),
      ...(row.tags && row.tags !== '[]' && { mentions: JSON.parse(row.tags) }),
      replyTo: row.replyId && (blocked ? !blocked.has(row.authorId) : !viewerId || visible(viewerId, row.authorId)) ? {
        id: row.replyId,
        user: publicUser({ id: row.authorId, name: row.authorName, avatar: row.authorAvatar, avatarVersion: row.authorVersion }),
        text: row.replyText, hasImage: !!row.replyBytes,
        ...(row.replyVoice && { hasVoice: true }),
        ...(row.replyOfficial && { officialSticker: row.replyOfficial }),
        ...(row.replySticker && { stickerId: row.replySticker }),
        ...(row.replyRecalled && { recalled: true }),
      } : null,
    }
  }
  const visibleMessages = ' AND m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?)'
  function requireMember(roomId, userId) {
    requirePlaza(roomId)
    const membership = sql(`SELECT r.id, r.name, r.owner_id AS ownerId, r.code, r.cover,
      r.created_at AS createdAt, m.last_read_id AS lastRead
      FROM rooms r JOIN members m ON m.room_id = r.id WHERE r.id = ? AND m.user_id = ?`).get(roomId, userId)
    check(membership, '你未加入这个房间或房间已解散', 403, 'NOT_MEMBER')
    return membership
  }

  function room(roomId, userId, onlineCount) {
    const { lastRead, ...details } = requireMember(roomId, userId)
    const last = sql(messageSelect + ' WHERE m.room_id = ?' + visibleMessages + ' ORDER BY m.id DESC LIMIT 1')
      .get(roomId, userId)
    const unread = sql('SELECT COUNT(*) AS total FROM messages m WHERE room_id = ? AND id > ? AND user_id <> ? AND recalled = 0' + visibleMessages)
      .get(roomId, lastRead, userId, userId).total
    return {
      ...details, isPlaza: true, memberCount: onlineCount, onlineCount,
      lastMessage: toMessage(last, userId), unread,
    }
  }

  function page(rows, viewerId, more) {
    const blocked = rows.some(row => row.replyId) ? blockedIds(viewerId) : undefined
    return { messages: rows.map(row => toMessage(row, viewerId, blocked)), more }
  }

  function history(roomId, params, viewerId = 0) {
    requirePlaza(roomId)
    const { before, after, limit = '40', q = '', images, ids, around, repliesTo } = Object.fromEntries(params)
    if (params.has?.('clientId')) {
      check(params.size === 1, '按发送编号查询不能同时使用其他条件')
      const found = existing(roomId, viewerId, validateClientId(params.get('clientId')))
      return { messages: found ? [found] : [], more: false }
    }
    if (ids !== undefined) {
      const keys = ids.split(',')
      check(keys.length <= 100 && [...params].length === 1, '按编号查询仅支持 1 至 100 条消息')
      const rows = sql(messageSelect + ' WHERE m.room_id = ?' + visibleMessages + ` AND m.id IN (SELECT value FROM json_each(?))
        ORDER BY m.id`).all(roomId, viewerId, JSON.stringify(keys.map(numberId)))
      return page(rows, viewerId, false)
    }
    check(!(before && after), '翻页方向冲突')
    check([...q].length <= 100 && !q.includes('\0'), '搜索词最多 100 字符')
    const size = Math.min(numberId(limit), 80)
    if (around !== undefined) {
      check([...params].every(([key]) => key === 'around' || key === 'limit'), '定位不能同时使用其他条件')
      const target = numberId(around)
      const base = messageSelect + ' WHERE m.room_id = ?' + visibleMessages
      const first = Math.floor(size / 2)
      const left = sql(base + ' AND m.id < ? ORDER BY m.id DESC LIMIT ?').all(roomId, viewerId, target, first + 1)
      const right = sql(base + ' AND m.id >= ? ORDER BY m.id LIMIT ?').all(roomId, viewerId, target, size - first + 1)
      check(right[0]?.id === target, '该消息不存在', 404, 'MESSAGE_MISSING')
      const rows = left.slice(0, first).reverse().concat(right.slice(0, size - first))
      return { ...page(rows, viewerId, left.length > first), moreAfter: right.length > size - first }
    }
    const args = [roomId, viewerId]
    let query = messageSelect + ' WHERE m.room_id = ?' + visibleMessages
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
    return page(rows, viewerId, more)
  }

  function existing(roomId, userId, clientId) {
    requirePlaza(roomId)
    return toMessage(sql(messageSelect + ' WHERE m.room_id = ? AND m.user_id = ? AND m.client_id = ?')
      .get(roomId, userId, clientId), userId)
  }
  function requireMessage(roomId, id, viewerId) {
    check(sql('SELECT 1 FROM messages m WHERE room_id = ? AND id = ?' + visibleMessages).get(roomId, id, viewerId),
      '该消息不存在', 404, 'MESSAGE_MISSING')
  }

  const stickers = stickerLibrary({ sql, transaction, plazaId, image, requireMember })
  function append(roomId, userId, { clientId, text, replyTo, mentions = [], stickerId, officialSticker }, image, voice) {
    requirePlaza(roomId)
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
      if (image) sql('INSERT INTO images (message_id, thumb, full) VALUES (?, ?, ?)').run(id, image.thumb, image.full)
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
    requirePlaza(roomId)
    return transaction(() => {
      const row = sql('SELECT user_id, recalled FROM messages WHERE id = ? AND room_id = ?').get(messageId, roomId)
      check(row, '该消息不存在', 404, 'MESSAGE_MISSING')
      check(row.user_id === userId, '只能撤回自己的消息', 403, 'AUTHOR_ONLY')
      if (!row.recalled) {
        sql('DELETE FROM images WHERE message_id = ?').run(messageId)
        sql('DELETE FROM message_stickers WHERE message_id = ?').run(messageId)
        sql('DELETE FROM voices WHERE message_id = ?').run(messageId)
        sql('DELETE FROM mentions WHERE message_id = ?').run(messageId)
        sql(`UPDATE messages SET recalled = 1, text = '', reply_to = NULL, width = NULL, height = NULL, bytes = NULL
          WHERE id = ?`).run(messageId)
      }
      const message = toMessage(sql(messageSelect + ' WHERE m.id = ?').get(messageId))
      return { message, changed: !row.recalled }
    })
  }

  function read(roomId, userId, messageId) {
    requirePlaza(roomId)
    const id = numberId(messageId)
    requireMessage(roomId, id, userId)
    return sql(`UPDATE members SET last_read_id = ? WHERE room_id = ? AND user_id = ? AND last_read_id < ?`)
      .run(id, roomId, userId, id).changes > 0
  }
  function image(roomId, messageId, size, viewerId) {
    requirePlaza(roomId)
    check(size === 'thumb' || size === 'full', '图片尺寸无效')
    const result = sql(`SELECT coalesce(i.${size}, a.${size}) AS data FROM messages m
      LEFT JOIN images i ON m.id = i.message_id
      LEFT JOIN message_stickers s ON m.id = s.message_id
      LEFT JOIN sticker_assets a ON a.id = s.asset_id
      WHERE m.id = ? AND m.room_id = ? AND m.recalled = 0` + visibleMessages).get(messageId, roomId, viewerId)
    check(result?.data, '图片不存在', 404, 'IMAGE_MISSING')
    return result.data
  }

  function voice(roomId, messageId, viewerId) {
    requirePlaza(roomId)
    const result = sql(`SELECT v.mime, v.data FROM voices v JOIN messages m ON m.id = v.message_id
      WHERE v.message_id = ? AND m.room_id = ? AND m.recalled = 0` + visibleMessages).get(messageId, roomId, viewerId)
    check(result, '语音不存在', 404, 'VOICE_MISSING')
    return result
  }

  function inbox(roomId, userId) {
    const source = ` FROM mentions t JOIN messages m ON m.id = t.message_id
      WHERE t.user_id = ? AND t.unread = 1 AND m.room_id = ? AND m.recalled = 0` + visibleMessages
    const count = sql('SELECT count(DISTINCT t.message_id) AS n' + source).get(userId, roomId, userId).n
    const ids = count ? sql('SELECT DISTINCT t.message_id AS id' + source + ' ORDER BY t.message_id LIMIT 40')
      .all(userId, roomId, userId).map(row => row.id) : []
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
    const { q = '', limit = '40', after, ids } = Object.fromEntries(params)
    check(q.length <= 100 && !q.includes('\0'), '搜索词过长')
    const needle = q.trim().toLowerCase()
    const size = Math.min(numberId(limit), 80)
    const members = []
    const args = [roomId, after && after !== '0' ? numberId(after) : 0, viewerId]
    let query = `SELECT u.id, u.name, u.avatar, u.avatar_version AS avatarVersion
      FROM members b JOIN users u ON u.id = b.user_id
      WHERE b.room_id = ? AND b.user_id > ? AND u.deleted = 0
      AND b.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?)`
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

  return { db, sql, transaction, plazaId, ensurePlaza, requireMember, room,
    preferences, stickers, directory, inbox, readMention, voice, messageSelect, visibleMessages, page,
    history, existing, append, recall, read, image, blockedIds, blocks, block, visible, erase }
}
