import { check } from './input.js'

// External content keeps full message bodies in one place. Only enable trigram
// where the runtime actually supports it. Short Chinese terms use instr().
const indexed = new WeakSet()
export function initializeSearch(db) {
  db.exec(
    'CREATE INDEX IF NOT EXISTS message_date ON messages(room_id,created_at); CREATE INDEX IF NOT EXISTS message_author ON messages(room_id,user_id,id)',
  )
  if (!db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS ok").get().ok) return
  db.exec('SAVEPOINT build_search')
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name='chat_fts'").get()
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS chat_fts USING fts5(text,content='messages',content_rowid='id',tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS chat_added AFTER INSERT ON messages BEGIN
        INSERT INTO chat_fts(rowid,text) VALUES(new.id,new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS chat_removed AFTER DELETE ON messages BEGIN
        INSERT INTO chat_fts(chat_fts,rowid,text) VALUES('delete',old.id,old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS chat_edited AFTER UPDATE OF text ON messages WHEN old.text<>new.text BEGIN
        INSERT INTO chat_fts(chat_fts,rowid,text) VALUES('delete',old.id,old.text);
        INSERT INTO chat_fts(rowid,text) VALUES(new.id,new.text);
      END;`)
    if (!exists) db.exec("INSERT INTO chat_fts(chat_fts) VALUES('rebuild')")
    db.exec('RELEASE build_search')
    indexed.add(db)
  } catch (error) {
    db.exec('ROLLBACK TO build_search; RELEASE build_search')
    if (!/no such (module|tokenizer)/i.test(error.message)) throw error
  }
}

const positive = (x) => Number.isSafeInteger(x) && x > 0
function list(value = [], max, valid) {
  check(Array.isArray(value) && value.length <= max && value.every(valid), '搜索条件无效或过多')
  return value
}

export function search(store, uid, body, roomId = store.plazaId) {
  check(body && typeof body === 'object')
  const { db, messageSelect, visibleMessages, page } = store
  const { floor } = store.requireMember(roomId, uid)
  const { cutoff = 0, seek, after } = body
  check(Number.isSafeInteger(cutoff) && cutoff >= 0)
  check(after === undefined || (positive(after) && !body.before))
  check(seek === undefined || (!after && !body.before && Array.isArray(seek) && seek.length === 2 && seek.every(Number.isSafeInteger) && seek[0] < seek[1]))
  check(Number.isSafeInteger(floor) && floor >= 0)
  const { q = '', order = 'newest', before, limit = 30 } = body
  check(
    typeof q === 'string' &&
      q.length <= 160 &&
      !q.includes('\0') &&
      ['newest', 'oldest', 'relevance'].includes(order),
  )
  check(positive(limit) && limit <= 80 && (before === undefined || positive(before)))
  const terms = [...new Set(q.trim().split(/\s+/u).filter(Boolean))]
  check(terms.length <= 12, '请减少关键词数量')
  const clauses = ['m.room_id=?', 'm.id>?', 'u.deleted=0', 'm.recalled=0', '1=1' + visibleMessages]
  const args = [roomId, Math.max(floor, cutoff), uid]
  const ranges = list(
    body.ranges,
    32,
    (r) => Array.isArray(r) && r.length === 2 && r.every(Number.isSafeInteger) && r[0] < r[1],
  )
  if (ranges.length) {
    clauses.push('(' + ranges.map(() => '(m.created_at>=? AND m.created_at<?)').join(' OR ') + ')')
    args.push(...ranges.flat())
  }
  if (list(body.senders, 128, positive).length) {
    clauses.push('m.user_id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(body.senders))
  }
  const extensions = list(body.extensions, 32, v => typeof v === 'string' && /^[a-z0-9]{1,20}$/i.test(v))
  if (extensions.length && !(Array.isArray(body.types) && body.types.includes('file'))) {
    clauses.push("f.kind='file' AND f.extension IN (SELECT value FROM json_each(?))")
    args.push(JSON.stringify(extensions.map(v => v.toLowerCase())))
  }
  if (body.saved !== undefined) {
    clauses.push('m.id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(list(body.saved, 5000, positive)))
  }
  const hasMention = 'EXISTS(SELECT 1 FROM mentions t WHERE t.message_id=m.id)'
  const quote =
    `r.id>${floor} AND a.deleted=0 AND r.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id=?)`
  const filters = {
    types: {
      text: "m.text<>''",
      image: 'm.bytes IS NOT NULL AND ms.asset_id IS NULL AND ms.official IS NULL',
      file: "f.kind='file'" + (extensions.length ? ' AND f.extension IN (SELECT value FROM json_each(?))' : ''),
      voice: 'v.message_id IS NOT NULL',
      link: "(instr(lower(m.text),'https://') OR instr(lower(m.text),'http://') OR instr(lower(m.text),'www.'))",
      reply: quote,
      mention: hasMention,
    },
    relations: {
      mentionsMe: 'EXISTS(SELECT 1 FROM mentions t WHERE t.message_id=m.id AND t.user_id=?)',
      iMentioned: 'm.user_id=? AND ' + hasMention,
      repliesToMe: `r.id>${floor} AND r.user_id=?`,
      iReplied: 'm.user_id=? AND ' + quote,
    },
  }
  for (const [key, map] of Object.entries(filters)) {
    const values = list(body[key], 10, (v) => typeof v === 'string' && Object.hasOwn(map, v))
    if (!values.length) continue
    clauses.push(
      '(' +
        values
          .map((v) => {
            if (v === 'file' && extensions.length) args.push(JSON.stringify(extensions.map(v => v.toLowerCase())))
            else for (const _ of map[v].matchAll(/\?/g)) args.push(uid)
            return '(' + map[v] + ')'
          })
          .join(' OR ') +
        ')',
    )
  }
  if (terms.length && indexed.has(db) && terms.every((t) => Array.from(t).length >= 3)) {
    clauses.push(`m.id IN (SELECT rowid FROM chat_fts WHERE chat_fts MATCH ? UNION ALL SELECT message_id FROM attachments WHERE kind='file')`)
    args.push(terms.map((t) => '"' + t.replaceAll('"', '""') + '"').join(' OR '))
  }
  // One score per distinct matched word, with bonuses for exact/prefix hits.
  const score = terms.length
    ? terms.map(() => `CASE instr(lower(CASE WHEN f.kind='file' THEN m.text||char(10)||f.name ELSE m.text END),lower(?)) WHEN 0 THEN 0 WHEN 1 THEN 3 ELSE 1 END`).join('+')
    : '1'
  const asc = order === 'oldest'
  const ranked = order === 'relevance' && terms.length
  const query =
    messageSelect.replace('SELECT m.id', 'SELECT (' + score + ') AS points,m.id') +
    ' WHERE ' +
    clauses.join(' AND ')
  const params = [...terms, ...args]
  const matches = ' FROM (' + query + ') WHERE points>0'
  const ordering = (reverse = false) => ' ORDER BY ' +
    (ranked ? (reverse ? 'points ASC,' : 'points DESC,') : '') + 'id ' + (asc !== reverse ? 'ASC' : 'DESC')
  // A seek changes the cursor, never the applied date ranges or their count.
  const total = body.count === true && !before && !after
    ? db.prepare('SELECT count(*) AS total' + matches).get(...params).total
    : undefined
  let cursor = ''
  let hasPrevious = false
  if (before || after || seek) {
    const id = before || after
    const anchor = seek
      ? db.prepare('SELECT id,points' + matches + ' AND createdAt>=? AND createdAt<?' + ordering() + ' LIMIT 1').get(...params, ...seek)
      : ranked && !positive(body.beforeScore)
        ? db.prepare('SELECT id,points' + matches + ' AND id=?').get(...params, id)
        : { id, points: body.beforeScore }
    if (seek && !anchor) return { messages: [], more: false, total }
    check(anchor, '搜索结果已变化，请重新搜索')
    const tuple = ranked ? '(points,id)' : 'id'
    const placeholders = ranked ? '(?,?)' : '?'
    const values = ranked ? [anchor.points, anchor.id] : [anchor.id]
    const forward = asc ? '>' : '<'
    const backward = asc ? '<' : '>'
    if (seek) {
      hasPrevious = !!db.prepare('SELECT 1' + matches + ' AND ' + tuple + backward + placeholders + ' LIMIT 1').get(...params, ...values)
    }
    cursor = ' AND ' + tuple + (after ? backward : forward) + (seek ? '=' : '') + placeholders
    params.push(...values)
  }
  const rows = db.prepare('SELECT *' + matches + cursor + ordering(!!after) + ' LIMIT ?').all(...params, limit + 1)
  const selected = rows.slice(0, limit)
  if (after) selected.reverse()
  const result = page(selected, uid, rows.length > limit, floor)
  if (total !== undefined) result.total = total
  if (seek || after) result.moreAfter = after ? rows.length > limit : hasPrevious
  if (ranked && result.moreAfter) result.previousScore = selected[0].points
  if (ranked && result.more && !after) result.nextScore = selected.at(-1).points
  return result
}
