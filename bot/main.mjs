import { config } from './config.mjs'
import { openQueue, paused, receive, cleanup } from './queue.mjs'
import { gateway } from './gateway.mjs'
import { validEvent } from './policy.mjs'
process.umask(0o077)
const cfg = config()
cfg.token()
const db = openQueue(cfg),
  api = gateway(cfg)
let closing = false,
  running = false,
  again = false,
  socket,
  delay = 1000,
  reconnect,
  retryTimer,
  retryDelay = 1500,
  lastWarning = 0
const heartbeat = db.prepare('UPDATE control SET heartbeat=?')
const delivered = db.prepare('UPDATE events SET delivered=1,reply=NULL WHERE id=?')
const sent = db.prepare('UPDATE updates SET delivered=1 WHERE id=?')
const ready = () => !closing && !paused(db)
function warn() {
  if (Date.now() - lastWarning > 60000) {
    lastWarning = Date.now()
    console.warn('Tibo: chat service unavailable or credential rejected. Retrying with backoff.')
  }
}
async function drain() {
  if (!ready() || retryTimer) return
  if (running) {
    again = true
    return
  }
  running = true
  try {
    const events = await api.events()
    for (const event of events) {
      if (!ready()) return
      if (!validEvent(event)) {
        if (Number.isSafeInteger(event?.id) && event.id > 0) await api.answer(event.id, '')
        continue
      }
      const row = await receive(db, cfg, event)
      if (!ready()) return
      const ack = await api.answer(event.id, row.delivered ? '' : row.reply)
      heartbeat.run(Date.now())
      delivered.run(event.id)
      if (!ack) db.prepare('DELETE FROM events WHERE id=?').run(event.id)
    }
    const rows = db
      .prepare(
        'SELECT u.* FROM updates u JOIN events e ON u.event=e.id WHERE u.delivered=0 AND e.delivered=1 ORDER BY u.id LIMIT 20',
      )
      .all()
    for (const row of rows) {
      if (!ready()) return
      await api.progress(row.event, 'tibo:' + row.event + ':' + row.id, row.text)
      heartbeat.run(Date.now())
      sent.run(row.id)
    }
    retryDelay = 1500
    again ||= events.length === 20 || rows.length === 20
    heartbeat.run(Date.now())
  } catch {
    if (!closing) {
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void drain()
      }, retryDelay)
      retryDelay = Math.min(15000, retryDelay * 2)
    }
    warn()
  } finally {
    running = false
    if (closing) db.close()
    else if (again) {
      again = false
      setTimeout(drain, 200)
    }
  }
}
function connect() {
  if (!ready() || socket) return
  const url = new URL('/ws', cfg.server)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const ws = (socket = new WebSocket(url))
  const timeout = setTimeout(() => ws.close(), 12000)
  ws.onopen = () => {
    try {
      ws.send(JSON.stringify({ type: 'botAuth', token: cfg.token() }))
    } catch {
      ws.close()
    }
  }
  ws.onmessage = ({ data }) => {
    if (typeof data !== 'string' || data.length > 512) return
    try {
      const { type } = JSON.parse(data)
      if (type === 'botReady') {
        clearTimeout(timeout)
        delay = 1000
        // The first HTTP poll can race service startup. A successful handshake
        // means we can recover any missed events immediately.
        clearTimeout(retryTimer)
        retryTimer = undefined
        void drain()
      }
      if (type === 'botPending') void drain()
    } catch {
      ws.close()
    }
  }
  ws.onerror = () => ws.close()
  ws.onclose = () => {
    clearTimeout(timeout)
    clearTimeout(timeout)
    socket = undefined
    if (closing) return
    reconnect = setTimeout(
      () => {
        reconnect = undefined
        connect()
      },
      delay + Math.round(Math.random() * 400),
    )
    delay = Math.min(delay * 2, 30000)
  }
}
function tick() {
  if (!ready()) {
    socket?.close()
    heartbeat.run(Date.now())
    return
  }
  if (!socket && !reconnect) connect()
  void drain()
}
cleanup(db, cfg)
tick()
// Wakes immediately on botPending. Poll only as a missed-event safety net.
const poll = setInterval(tick, 30000)
const sweep = setInterval(() => cleanup(db, cfg), 3600000)
function shutdown() {
  if (closing) return
  closing = true
  clearTimeout(reconnect)
  clearTimeout(retryTimer)
  clearInterval(poll)
  clearInterval(sweep)
  socket?.close()
  if (!running) db.close()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
