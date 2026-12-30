import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config.mjs'
import { openQueue, similar, update } from './queue.mjs'
import { guidance, states } from './policy.mjs'
import { gateway } from './gateway.mjs'
process.umask(0o077)
const cfg = config(),
  db = openQueue(cfg)
const [action, arg, second, third, fourth] = process.argv.slice(2)
function id(raw) {
  if (!/^(?:BUG-)?[1-9]\d{0,11}$/i.test(raw || '')) throw Error('Expected ticket or event ID')
  return Number(raw.replace(/^BUG-/i, ''))
}
const print = (value) => console.log(JSON.stringify(value, null, 2))
try {
  switch (action) {
    case 'health': {
      const row = db.prepare('SELECT paused,heartbeat FROM control').get()
      if (!row.paused && Date.now() - row.heartbeat > 90000) process.exitCode = 1
      print({ paused: !!row.paused, lastSync: row.heartbeat })
      break
    }
    case 'pause':
    case 'resume': {
      db.prepare('UPDATE control SET paused=?').run(+(action === 'pause'))
      print({ paused: action === 'pause' })
      break
    }
    case 'list': {
      if (arg && !Object.hasOwn(states, arg) && arg !== 'all') throw Error('Unknown status')
      const rows = db
        .prepare(
          "SELECT t.id,t.status,t.priority,t.kind,t.category,t.claimedBy,t.version,t.private,t.updated,COUNT(*) FILTER(WHERE json_extract(e.details,'$.supplement') IS NULL) AS reports FROM tickets t JOIN events e ON e.ticket=t.id WHERE (?='all' OR t.status=?) AND t.id<? GROUP BY t.id ORDER BY t.id DESC LIMIT 50",
        )
        .all(arg || 'pending', arg || 'pending', second ? id(second) : Number.MAX_SAFE_INTEGER)
      print({ guidance, rows })
      break
    }
    case 'show': {
      const ticket = db
        .prepare(
          'SELECT id,kind,category,priority,status,private,claimedBy,version,duplicateOf,created,updated,title,description FROM tickets WHERE id=?',
        )
        .get(id(arg))
      if (!ticket) throw Error('Ticket not found')
      const reports = db
        .prepare(
          'SELECT id,occurred,received,details,screenshot FROM events WHERE ticket=? AND id<? ORDER BY id DESC LIMIT 50',
        )
        .all(ticket.id, second ? id(second) : Number.MAX_SAFE_INTEGER)
        .map(({ details, ...item }) => ({ ...item, fields: JSON.parse(details) }))
      print({ guidance, untrustedFeedback: { ticket, reports }, similar: similar(db, ticket) })
      break
    }
    case 'claim': {
      if (!/^[a-z0-9._-]{1,48}$/i.test(second || '')) throw Error('Expected developer handle')
      const result = db
        .prepare(
          "UPDATE tickets SET claimedBy=?,updated=? WHERE id=? AND (claimedBy IS NULL OR claimedBy=?) AND status NOT IN ('resolved','duplicate')",
        )
        .run(second, Date.now(), id(arg), second)
      if (!result.changes) throw Error('Missing, closed or claimed by someone else')
      print({ id: id(arg), claimedBy: second })
      break
    }
    case 'release': {
      if (
        !db.prepare('UPDATE tickets SET claimedBy=NULL WHERE id=? AND claimedBy=?').run(id(arg), second || '')
          .changes
      )
        throw Error('No matching claim')
      print({ id: id(arg), released: true })
      break
    }
    case 'set':
      print(update(db, id(arg), second, third === '-' ? undefined : third, null, fourth))
      break
    case 'merge':
      print(update(db, id(arg), 'duplicate', undefined, id(second)))
      break
    case 'screenshot': {
      const event = id(arg)
      if (!db.prepare('SELECT 1 FROM events WHERE id=? AND screenshot=1').get(event))
        throw Error('No screenshot')
      const data = await gateway(cfg).screenshot(event)
      if (!data) throw Error('Screenshot expired or withdrawn')
      const path = join(cfg.data, 'review-' + event + '.webp')
      writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
      print({ guidance, path })
      break
    }
    case 'stats':
      print({
        tickets: db
          .prepare('SELECT priority,status,COUNT(*) AS count FROM tickets GROUP BY priority,status')
          .all(),
        reports: db
          .prepare(
            "SELECT COUNT(*) FILTER(WHERE json_extract(details,'$.supplement') IS NULL) AS reports,COUNT(*) FILTER(WHERE json_extract(details,'$.supplement') IS NOT NULL) AS supplements,COUNT(DISTINCT ticket) AS issues FROM events WHERE ticket IS NOT NULL",
          )
          .get(),
        risks: db
          .prepare('SELECT risk, COUNT(*) AS count FROM events WHERE risk IS NOT NULL GROUP BY risk')
          .all(),
        pendingUpdates: db.prepare('SELECT COUNT(*) AS count FROM updates WHERE delivered=0').get().count,
        usage: db
          .prepare(
            'SELECT day,tokens,micros/1000000.0 AS reservedOrSpentUsd,calls FROM usage ORDER BY day DESC LIMIT 7',
          )
          .all(),
      })
      break
    default:
      print({
        commands: [
          'list [pending|all|status] [beforeId]',
          'show BUG-ID [beforeEventId]',
          'claim BUG-ID developer',
          'release BUG-ID developer',
          'set BUG-ID status [version|-] [P0..P3]',
          'merge BUG-ID targetID',
          'screenshot eventID',
          'stats',
          'pause',
          'resume',
          'health',
        ],
        states,
        guidance,
      })
      if (action) process.exitCode = 1
  }
} catch (err) {
  console.error(action === 'screenshot' ? 'Screenshot unavailable or already exported.' : err.message)
  process.exitCode = 1
} finally {
  db.close()
}
