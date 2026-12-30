import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { parse, validEvent, priorities, states, followup } from './policy.mjs'
import { route } from './behavior.mjs'
import { classify, converse, safeText } from './model.mjs'

export function openQueue(cfg) {
  const db = new DatabaseSync(cfg.data === ':memory:' ? cfg.data : join(cfg.data, 'feedback.sqlite'))
  db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;')
  db.exec(
    'CREATE TABLE IF NOT EXISTS control(id INTEGER PRIMARY KEY CHECK(id=1),paused INTEGER DEFAULT 0,heartbeat INTEGER DEFAULT 0);' +
      'INSERT OR IGNORE INTO control(id) VALUES(1);' +
      "CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT UNIQUE, kind TEXT, category TEXT,priority TEXT, status TEXT DEFAULT 'pending',title TEXT, description TEXT, private INTEGER, claimedBy TEXT,version TEXT, duplicateOf INTEGER, created INTEGER,updated INTEGER);" +
      'CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,userId INTEGER NOT NULL,ticket INTEGER REFERENCES tickets(id),received INTEGER,occurred INTEGER,details TEXT,screenshot INTEGER,risk TEXT,reply TEXT,delivered INTEGER DEFAULT 0);' +
      'CREATE INDEX IF NOT EXISTS rate ON events(received,userId);CREATE INDEX IF NOT EXISTS reporters ON events(ticket,userId);' +
      'CREATE TABLE IF NOT EXISTS turns(event INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,userId INTEGER,private INTEGER,ticket INTEGER REFERENCES tickets(id) ON DELETE CASCADE,intent TEXT,at INTEGER);' +
      'CREATE INDEX IF NOT EXISTS recent_turn ON turns(userId,private,event DESC);' +
      'CREATE TABLE IF NOT EXISTS updates(id INTEGER PRIMARY KEY AUTOINCREMENT, ticket INTEGER,event INTEGER REFERENCES events(id) ON DELETE CASCADE, text TEXT, created INTEGER, delivered INTEGER DEFAULT 0);' +
      'CREATE INDEX IF NOT EXISTS undelivered ON updates(delivered,id);' +
      'CREATE TABLE IF NOT EXISTS usage(day TEXT PRIMARY KEY,tokens INTEGER DEFAULT 0,micros INTEGER DEFAULT 0,calls INTEGER DEFAULT 0);' +
      'CREATE TABLE IF NOT EXISTS classifications(key TEXT PRIMARY KEY,result TEXT,expires INTEGER);',
  )
  return db
}
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
export const paused = (db) => Boolean(db.prepare('SELECT paused FROM control').get().paused)
export const existing = (db, id) =>
  db.prepare('SELECT id,reply,delivered,ticket FROM events WHERE id=?').get(id)
export function cleanup(db, cfg) {
  const now = Date.now()
  const cutoff = now - cfg.retentionDays * 86400000
  transaction(db, () => {
    db.prepare('DELETE FROM classifications WHERE expires<?').run(now)
    db.prepare('DELETE FROM turns WHERE ticket IS NULL AND at<?').run(now - 1800000)
    db.prepare('DELETE FROM events WHERE received<? OR (delivered=1 AND ticket IS NULL AND received<?)').run(
      cutoff,
      now - 86400000,
    )
    db.prepare(
      'DELETE FROM tickets WHERE updated<? AND NOT EXISTS(SELECT 1 FROM events WHERE ticket=tickets.id)',
    ).run(cutoff)
    db.prepare("DELETE FROM usage WHERE day<date('now','-90 day')").run()
  })
}
function progress(ticket) {
  const summaries = {
    pending: '已经记下了，还在等团队分析。',
    confirmed: '团队已经确认了这件事，还没有最终结果。',
    fixing: '团队正在修，暂时还没有确定的完成时间。',
    verify: '已经到验证阶段了，还得看看实际效果。',
    resolved: '团队已把这件事标为已解决。如果你这边还会遇到，告诉我就好。',
    duplicate: '这件事已和相同的问题一起跟进。',
    need_info: '还缺一点复现线索，方便说说当时具体是怎么操作的吗？',
    deferred: '团队目前暂缓处理这件事，还没有新的安排。',
  }
  return summaries[ticket.status] + (ticket.version ? '关联的版本是 ' + ticket.version + '。' : '')
}
function contextFor(db, e) {
  const direct = e.replyEventId !== undefined
  const row = direct
    ? Number.isSafeInteger(e.replyEventId) &&
      db
        .prepare('SELECT * FROM turns WHERE event=? AND userId=? AND private=? AND event<?')
        .get(e.replyEventId, e.userId, +e.private, e.id)
    : db
        .prepare(
          'SELECT * FROM turns WHERE userId=? AND private=? AND event<? AND at>=? ORDER BY event DESC LIMIT 1',
        )
        .get(e.userId, +e.private, e.id, e.createdAt - 1800000)
  const topic =
    row?.ticket &&
    db.prepare('SELECT category FROM tickets WHERE id=? AND private=?').get(row.ticket, +e.private)
  return { direct, intent: row?.intent, ticket: topic ? row.ticket : null, category: topic?.category }
}
export async function receive(db, cfg, e, transport) {
  if (!validEvent(e)) throw Error('Invalid bot event')
  const found = existing(db, e.id)
  if (found) return found
  const now = Date.now()
  const counts = db
    .prepare('SELECT COUNT(*) AS total,SUM(userId=?) AS personal FROM events WHERE received>?')
    .get(e.userId, now - 60000)
  const context = contextFor(db, e)
  const decision =
    counts.total >= cfg.global || (counts.personal || 0) >= cfg.perUser
      ? { risk: 'rate-limit' }
      : parse(e, context)
  if (decision.dialogue && !e.private && !e.hasScreenshot && safeText(decision.dialogue)) {
    const local = await route(cfg.data, decision.dialogue)
    const answer =
      local ?? (cfg.modelEnabled ? await converse(cfg, db, e, decision.dialogue, transport) : undefined)
    decision.reply = answer || '这句我暂时没接上，稍后再叫我试试。'
  }
  const draft = decision.ticket
  if (
    draft &&
    draft.category === 'other' &&
    draft.kind === 'bug' &&
    !db.prepare('SELECT 1 FROM tickets WHERE fingerprint=?').get(draft.fingerprint)
  ) {
    const result = await classify(cfg, db, e, draft, transport)
    if (result) {
      draft.category = result.category
      draft.question = result.question
    }
  }
  return transaction(db, () => {
    const prior = existing(db, e.id)
    if (prior) return prior
    let reply = decision.reply || '',
      id = null
    let fields = draft?.fields
    let linked = null,
      intent = decision.intent
    if (decision.action) {
      const category = decision.category || 'other'
      const target =
        context.direct || decision.action === 'supplement' || category === 'other' ? context.ticket : null
      const preferBug = /修好|修复|故障|问题/.test(e.text)
      const ticket =
        (target || (!context.direct && decision.action === 'status')) &&
        db
          .prepare(
            "SELECT t.* FROM tickets t JOIN events r ON t.id=r.ticket WHERE r.userId=? AND t.private=? AND r.id<? AND (? IS NULL OR t.id=?) AND (?='other' OR t.category=?) ORDER BY (t.kind=?) DESC, r.id DESC LIMIT 1",
          )
          .get(e.userId, +e.private, e.id, target, target, category, category, preferBug ? 'bug' : '')
      if (!ticket) reply = '我没对上你说的那件事。能说说是哪个功能吗？'
      else if (decision.action === 'supplement') {
        id = ticket.id
        fields = { supplement: decision.extra }
        db.prepare('UPDATE tickets SET updated=? WHERE id=?').run(now, id)
        reply =
          /第二(?:下|次).{0,4}跳/.test(decision.extra) && ticket.category === 'sticker'
            ? '原来是第二下才跳，这个区别很有用。我把它补上了。'
            : '明白了，这条细节也记到刚才的问题里了。'
      } else {
        linked = ticket.id
        intent = 'status:' + ticket.status
        reply =
          context.ticket === ticket.id && context.intent === intent
            ? '我又看了一下，进度还没有变化。'
            : progress(ticket)
      }
    } else if (draft) {
      const result = db
        .prepare(
          'INSERT INTO tickets(fingerprint,kind,category,priority,title,description,private,created,updated) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(fingerprint) DO NOTHING',
        )
        .run(
          draft.fingerprint,
          draft.kind,
          draft.category,
          draft.priority,
          draft.title,
          draft.description,
          +e.private,
          now,
          now,
        )
      const ticket = db.prepare('SELECT * FROM tickets WHERE fingerprint=?').get(draft.fingerprint)
      id = ticket.id
      if (!result.changes) db.prepare('UPDATE tickets SET updated=? WHERE id=?').run(now, id)
      if (result.changes) {
        const next = followup(draft)
        reply = draft.kind === 'suggestion' ? next : '我记下了。' + next
        if (next.includes('？')) intent = 'question'
      } else reply = '这次也记在一起了。' + progress(ticket)
    }
    db.prepare(
      'INSERT INTO events(id,userId,ticket,received,occurred,details,screenshot,risk,reply) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(
      e.id,
      e.userId,
      id,
      now,
      e.createdAt,
      fields ? JSON.stringify(fields) : null,
      +(!!id && e.private && e.hasScreenshot === true),
      decision.risk || null,
      reply,
    )
    if ((intent || id || linked) && !decision.risk) {
      db.prepare('INSERT INTO turns(event,userId,private,ticket,intent,at) VALUES(?,?,?,?,?,?)').run(
        e.id,
        e.userId,
        +e.private,
        id || linked,
        intent || 'topic',
        e.createdAt,
      )
    }
    return existing(db, e.id)
  })
}

export function update(db, id, state, version, duplicateOf, priority) {
  if (
    !Object.hasOwn(states, state) ||
    (version !== undefined && !/^v?\d+(?:\.\d+){1,3}(?:[-+][a-z0-9.-]{1,32})?$/i.test(version)) ||
    (priority && !priorities.includes(priority))
  )
    throw Error('Invalid status, version or priority')
  return transaction(db, () => {
    const ticket = db.prepare('SELECT * FROM tickets WHERE id=?').get(id)
    if (!ticket) throw Error('Ticket not found')
    if (state === 'duplicate') {
      const target = db
        .prepare('SELECT * FROM tickets WHERE id=? AND duplicateOf IS NULL')
        .get(duplicateOf || 0)
      if (!target || target.id === id || db.prepare('SELECT 1 FROM tickets WHERE duplicateOf=?').get(id))
        throw Error('Choose an independent target')
      if (
        target.private !== ticket.private ||
        (ticket.private &&
          !db
            .prepare(
              'SELECT 1 FROM events a JOIN events b ON a.userId=b.userId WHERE a.ticket=? AND b.ticket=?',
            )
            .get(id, target.id))
      )
        throw Error('Cannot merge across privacy boundaries')
    }
    const changed =
      ticket.status !== state ||
      (version && version !== ticket.version) ||
      (duplicateOf || null) !== ticket.duplicateOf
    const row = db
      .prepare(
        'UPDATE tickets SET status=?,version=?,duplicateOf=?,priority=?,updated=? WHERE id=? RETURNING *',
      )
      .get(state, version || ticket.version, duplicateOf || null, priority || ticket.priority, Date.now(), id)
    if (changed) {
      db.prepare(
        'INSERT INTO updates(ticket,event,text,created) SELECT ?,MAX(id),?,? FROM events WHERE ticket=? GROUP BY userId',
      ).run(id, progress(row), Date.now(), id)
      // Followers of a merged report see only their own ticket number and the new state.
      db.prepare(
        'INSERT INTO updates(ticket,event,text,created) SELECT e.ticket,MAX(e.id),?,? FROM events e JOIN tickets t ON e.ticket=t.id WHERE t.duplicateOf=? GROUP BY e.ticket,e.userId',
      ).run(progress(row), Date.now(), id)
    }
    return { id, status: state, version: row.version, priority: row.priority, queued: !!changed }
  })
}
export function similar(db, ticket) {
  const grams = (text) => {
    const x = text.toLowerCase().replace(/[\s\p{P}]/gu, '')
    return new Set(Array.from({ length: Math.max(0, x.length - 1) }, (_, i) => x.slice(i, i + 2)))
  }
  const source = grams(ticket.title)
  const rows = db
    .prepare(
      'SELECT id,title FROM tickets WHERE category=? AND id<>? AND kind=? AND private=? ORDER BY updated DESC LIMIT 300',
    )
    .all(ticket.category, ticket.id, ticket.kind, ticket.private)
  return rows
    .map((row) => {
      const other = grams(row.title)
      const common = [...other].filter((n) => source.has(n)).length
      return { id: row.id, score: Math.round((200 * common) / (source.size + other.size || 1)) }
    })
    .filter((item) => item.score >= 45)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
}
