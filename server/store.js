import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomInt } from 'node:crypto'
import { check, choice, label, numberId } from './input.js'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function inviteCode() {
  return Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('')
}

const messageSelect = `
  SELECT m.id, m.room_id AS roomId, m.text, m.client_id AS clientId, m.created_at AS createdAt,
    u.id AS userId, u.name, u.avatar, m.width, m.height, m.bytes,
    r.id AS replyId, r.text AS replyText, r.bytes AS replyBytes,
    a.id AS authorId, a.name AS authorName, a.avatar AS authorAvatar
  FROM messages m JOIN users u ON u.id = m.user_id
  LEFT JOIN messages r ON r.id = m.reply_to AND r.room_id = m.room_id
  LEFT JOIN users a ON a.id = r.user_id
`

function toMessage(row) {
  if (!row) return null
  const { id, roomId, text, clientId, createdAt, userId, name, avatar, width, height, bytes } = row
  return {
    id, roomId, text, clientId, createdAt, user: { id: userId, name, avatar },
    image: bytes ? { width, height, bytes } : null,
    replyTo: row.replyId ? {
      id: row.replyId, user: { id: row.authorId, name: row.authorName, avatar: row.authorAvatar },
      text: row.replyText, hasImage: !!row.replyBytes,
    } : null,
  }
}

export function openStore(dataDir, maxMiB) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dataDir, 'duckytwister.sqlite'))
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
  const pageSize = db.prepare('PRAGMA page_size').get().page_size
  db.exec('PRAGMA max_page_count = ' + Math.floor(maxMiB * 1024 ** 2 / pageSize))

  // All SQL below uses fixed statements or a bounded set of query variants.
  const statements = new Map()
  function sql(query) {
    if (!statements.has(query)) statements.set(query, db.prepare(query))
    return statements.get(query)
  }

  function transaction(task) {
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

  function roomIds(userId) {
    return sql('SELECT room_id FROM members WHERE user_id = ?').all(userId).map(m => m.room_id)
  }
  function members(roomId) {
    return sql(`SELECT u.id, u.name, u.avatar FROM members m
      JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY u.id`).all(roomId)
  }
  function requireMember(roomId, userId) {
    const membership = sql(`SELECT r.id, r.name, r.owner_id AS ownerId, r.code, r.cover,
      r.created_at AS createdAt, m.last_read_id AS lastRead
      FROM rooms r JOIN members m ON m.room_id = r.id WHERE r.id = ? AND m.user_id = ?`).get(roomId, userId)
    check(membership, '你未加入这个房间或房间已解散', 403, 'NOT_MEMBER')
    return membership
  }

  function room(roomId, userId, online) {
    const { lastRead, ...details } = requireMember(roomId, userId)
    const list = members(roomId)
    const last = sql(messageSelect + ' WHERE m.room_id = ? ORDER BY m.id DESC LIMIT 1').get(roomId)
    const unread = sql('SELECT COUNT(*) AS total FROM messages WHERE room_id = ? AND id > ? AND user_id <> ?')
      .get(roomId, lastRead, userId).total
    return {
      ...details, memberCount: list.length, onlineCount: list.filter(u => online(u.id)).length,
      lastMessage: toMessage(last), unread,
    }
  }

  function capacity(userId) {
    check(roomIds(userId).length < 64, '每人最多加入 64 个房间', 409, 'ROOM_LIMIT')
  }

  function createRoom(userId, body) {
    capacity(userId)
    const name = label(body.name, 1, 32, '房间名需要 1 至 32 个字符')
    const cover = choice(body.cover ?? 0, 9)
    return transaction(() => {
      const id = sql('INSERT INTO rooms (name, cover, owner_id, code, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(name, cover, userId, inviteCode(), Date.now()).lastInsertRowid
      sql('INSERT INTO members (room_id, user_id) VALUES (?, ?)').run(id, userId)
      return id
    })
  }

  function joinRoom(userId, code) {
    check(typeof code === 'string', '请输入房间邀请码')
    const found = sql('SELECT id FROM rooms WHERE code = ?').get(code.replace(/[\s-]/g, '').toUpperCase())
    check(found, '房间邀请码无效或已更换', 404, 'INVALID_CODE')
    const { id } = found
    if (roomIds(userId).includes(id)) return id
    capacity(userId)
    check(members(id).length < 100, '房间人数已满', 409, 'MEMBER_LIMIT')
    sql(`INSERT INTO members (room_id, user_id, last_read_id)
      SELECT ?, ?, COALESCE(MAX(id), 0) FROM messages WHERE room_id = ?`).run(id, userId, id)
    return id
  }

  function rotate(roomId, userId) {
    check(requireMember(roomId, userId).ownerId === userId, '仅房主可更换邀请码', 403, 'OWNER_ONLY')
    sql('UPDATE rooms SET code = ? WHERE id = ?').run(inviteCode(), roomId)
  }

  function leave(roomId, userId) {
    if (requireMember(roomId, userId).ownerId === userId) {
      check(members(roomId).length === 1, '房间内还有其他成员，房主暂时不能离开', 409, 'OWNER_REQUIRED')
      sql('DELETE FROM rooms WHERE id = ?').run(roomId)
    } else {
      sql('DELETE FROM members WHERE room_id = ? AND user_id = ?').run(roomId, userId)
    }
  }

  function history(roomId, params) {
    const { before, after, limit = '40', q = '', images } = Object.fromEntries(params)
    check(!(before && after), '翻页方向冲突')
    check([...q].length <= 100 && !q.includes('\0'), '搜索词最多 100 字符')
    const size = Math.min(numberId(limit), 80)
    const args = [roomId]
    let query = messageSelect + ' WHERE m.room_id = ?'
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
    return { messages: rows.map(toMessage), more }
  }

  function existing(roomId, userId, clientId) {
    return toMessage(sql(messageSelect + ' WHERE m.room_id = ? AND m.user_id = ? AND m.client_id = ?')
      .get(roomId, userId, clientId))
  }
  function requireMessage(roomId, id) {
    check(sql('SELECT 1 FROM messages WHERE room_id = ? AND id = ?').get(roomId, id),
      '该消息不存在', 404, 'MESSAGE_MISSING')
  }

  function append(roomId, userId, { clientId, text, replyTo }, image) {
    if (replyTo) requireMessage(roomId, replyTo)
    return transaction(() => {
      const id = sql(`INSERT INTO messages
        (room_id, user_id, client_id, text, created_at, reply_to, width, height, bytes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(roomId, userId, clientId, text, Date.now(), replyTo,
          image?.width ?? null, image?.height ?? null, image?.bytes ?? null).lastInsertRowid
      if (image) sql('INSERT INTO images (message_id, thumb, full) VALUES (?, ?, ?)').run(id, image.thumb, image.full)
      return toMessage(sql(messageSelect + ' WHERE m.id = ?').get(id))
    })
  }

  function read(roomId, userId, messageId) {
    const id = numberId(messageId)
    requireMessage(roomId, id)
    return sql(`UPDATE members SET last_read_id = ? WHERE room_id = ? AND user_id = ? AND last_read_id < ?`)
      .run(id, roomId, userId, id).changes > 0
  }
  function image(roomId, messageId, size) {
    check(size === 'thumb' || size === 'full', '图片尺寸无效')
    const result = sql('SELECT i.' + size + ` AS data FROM images i
      JOIN messages m ON m.id = i.message_id WHERE i.message_id = ? AND m.room_id = ?`).get(messageId, roomId)
    check(result, '图片不存在', 404, 'IMAGE_MISSING')
    return result.data
  }

  return { db, sql, transaction, roomIds, members, requireMember, room, createRoom, joinRoom,
    rotate, leave, history, existing, append, read, image }
}
