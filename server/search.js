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

export function search(store, uid, body) {
  check(body && typeof body === 'object')
  const { db, plazaId, messageSelect, visibleMessages, page } = store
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
  const clauses = ['m.room_id=?', 'u.deleted=0', 'm.recalled=0', '1=1' + visibleMessages]
  const args = [plazaId, uid]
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
  if (body.saved !== undefined) {
    clauses.push('m.id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(list(body.saved, 5000, positive)))
  }
  const hasMention = 'EXISTS(SELECT 1 FROM mentions t WHERE t.message_id=m.id)'
  const quote =
    'r.id IS NOT NULL AND a.deleted=0 AND r.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id=?)'
  const filters = {
    types: {
      text: "m.text<>''",
      image: 'm.bytes IS NOT NULL',
      voice: 'v.message_id IS NOT NULL',
      link: "(instr(lower(m.text),'https://') OR instr(lower(m.text),'http://') OR instr(lower(m.text),'www.'))",
      reply: quote,
      mention: hasMention,
    },
    relations: {
      mentionsMe: 'EXISTS(SELECT 1 FROM mentions t WHERE t.message_id=m.id AND t.user_id=?)',
      iMentioned: 'm.user_id=? AND ' + hasMention,
      repliesToMe: 'r.user_id=?',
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
            for (const _ of map[v].matchAll(/\?/g)) args.push(uid)
            return '(' + map[v] + ')'
          })
          .join(' OR ') +
        ')',
    )
  }
  if (terms.length && indexed.has(db) && terms.every((t) => Array.from(t).length >= 3)) {
    clauses.push('m.id IN (SELECT rowid FROM chat_fts WHERE chat_fts MATCH ?)')
    args.push(terms.map((t) => '"' + t.replaceAll('"', '""') + '"').join(' OR '))
  }
  // One score per distinct matched word, with bonuses for exact/prefix hits.
  const score = terms.length
    ? terms.map(() => 'CASE instr(lower(m.text),lower(?)) WHEN 0 THEN 0 WHEN 1 THEN 3 ELSE 1 END').join('+')
    : '1'
  const asc = order === 'oldest'
  const ranked = order === 'relevance' && terms.length
  const query =
    messageSelect.replace('SELECT m.id', 'SELECT (' + score + ') AS points,m.id') +
    ' WHERE ' +
    clauses.join(' AND ')
  let cursor = ''
  const params = [...terms, ...args]
  if (before) {
    if (ranked) {
      const prior = positive(body.beforeScore)
        ? { points: body.beforeScore }
        : db.prepare('SELECT points FROM (' + query + ' AND m.id=?)').get(...params, before)
      check(prior, '搜索结果已变化，请重新搜索')
      cursor = ' AND (points,id)<(?,?)'
      params.push(prior.points, before)
    } else {
      cursor = asc ? ' AND id>?' : ' AND id<?'
      params.push(before)
    }
  }
  const rows = db
    .prepare(
      'SELECT * FROM (' +
        query +
        ') WHERE points>0' +
        cursor +
        ' ORDER BY ' +
        (ranked ? 'points DESC,' : '') +
        'id ' +
        (asc ? 'ASC' : 'DESC') +
        ' LIMIT ?',
    )
    .all(...params, limit + 1)
  const result = page(rows.slice(0, limit), uid, rows.length > limit)
  if (ranked && result.more) result.nextScore = rows[limit - 1].points
  return result
}
