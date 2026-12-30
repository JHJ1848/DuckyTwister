// Small loopback-only sampling run. Each stage creates a new SQLite database.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, rm, readdir, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createDuckyTwister } from '../server/app.js'
import { seedUsers, openSocket, verifyTemporaryMessages } from '../tests/plaza-bench.mjs'

const round = (n) => +n.toFixed(3)
function stats(values) {
  if (!values.length) return null
  values.sort((a, b) => a - b)
  const pct = (p) => round(values[Math.ceil(values.length * p) - 1])
  return {
    avg: round(values.reduce((a, b) => a + b) / values.length),
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    max: pct(1),
  }
}
async function server(dataDir) {
  const { WebSocket } = createRequire(new URL('../server/package.json', import.meta.url))('ws')
  const original = WebSocket.prototype.send
  let peak = 0
  WebSocket.prototype.send = function (...args) {
    const result = original.apply(this, args)
    peak = Math.max(peak, this.bufferedAmount)
    return result
  }
  // No public listener. Synthetic proxy addresses represent independent clients.
  const app = createDuckyTwister({ dataDir, host: '127.0.0.1', registration: 'closed', trustProxy: true })
  const base = await app.listen(0)
  const roomId = app.db.prepare('SELECT id FROM rooms WHERE owner_id=0').get().id
  const starts = new Map(),
    db = []
  process.on('duckyTrace', (id, step, time) => {
    if (step === 'T3') starts.set(id, time)
    if (step === 'T4' && starts.has(id)) db.push(time - starts.get(id))
  })
  process.on('message', async (cmd) => {
    if (cmd === 'close') {
      await app.close()
      process.disconnect()
      return
    }
    const cpu = process.cpuUsage()
    const disk = (
      await Promise.all((await readdir(dataDir)).map(async (n) => (await stat(join(dataDir, n))).size))
    ).reduce((a, b) => a + b, 0)
    process.send({ rss: process.memoryUsage().rss, cpu: cpu.user + cpu.system, disk, peak, db: stats(db) })
    peak = 0
  })
  process.send({ base, roomId })
}
async function stage(count) {
  const dir = await mkdtemp(join(tmpdir(), 'ducky-ws-'))
  let child
  const clients = []
  try {
    const users = await seedUsers(dir, count, count)
    child = fork(new URL(import.meta.url), ['--loopback', dir], { windowsHide: true })
    const [{ base, roomId }] = await once(child, 'message', { signal: AbortSignal.timeout(10000) })
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('Not local')
    const sample = async () => {
      child.send('sample')
      return (await once(child, 'message', { signal: AbortSignal.timeout(5000) }))[0]
    }
    const logs = new Map(),
      elapsed = []
    let duplicate = 0,
      unordered = 0,
      errors = 0
    for (let i = 0; i < count; i += 25) {
      await Promise.all(
        users.slice(i, i + 25).map(async ({ token }, j) => {
          const { ws } = await openSocket(base, token, {
            textV1: true,
            headers: { 'X-Real-IP': '192.0.2.' + (i + j + 1) },
          })
          clients.push(ws)
          let last = 0
          ws.on('message', (raw) => {
            const frame = JSON.parse(raw)
            if (frame.type === 'postError') errors++
            if (frame.type !== 'message') return
            const log = logs.get(frame.message.clientId)
            if (!log) return
            if (log.arrivals.has(ws)) {
              duplicate++
              return
            }
            if (last > frame.message.id) unordered++
            last = frame.message.id
            log.arrivals.add(ws)
            elapsed.push(performance.now() - log.start)
            if (elapsed.length === count * count) finish()
          })
        }),
      )
    }
    await delay(320)
    const total = (k) => clients.reduce((v, c) => v + c._socket[k], 0)
    const up = total('bytesWritten'),
      down = total('bytesRead')
    const before = await sample()
    let finish
    const received = new Promise((r) => (finish = r))
    const start = performance.now()
    for (const [i, ws] of clients.entries()) {
      const clientId = randomUUID()
      logs.set(clientId, { clientId, accepted: false, arrivals: new Set(), start: performance.now() })
      ws.send(
        JSON.stringify({
          type: 'post',
          roomId,
          clientId,
          text: '今天晚上一起去散步吗？' + String(i).padStart(3, '0'),
        }),
      )
    }
    await Promise.race([received, delay(5000, null, { ref: false })])
    const ms = performance.now() - start
    const after = await sample()
    const upstream = total('bytesWritten') - up,
      downstream = total('bytesRead') - down
    const records = [...logs.values()]
    records.forEach((row, i) => (row.accepted = row.arrivals.has(clients[i])))
    const verified = verifyTemporaryMessages(dir, records)
    if (verified.verification !== 'complete') throw new Error('SQLite verification failed')
    const persisted = verified.matchedBenchmarkRows
    const lost = records.reduce((sum, r) => sum + (r.databasePersisted ? count - r.arrivals.size : 0), 0)
    return {
      count,
      ms: round(ms),
      persisted,
      errors,
      lost,
      duplicate,
      unordered,
      receipts: elapsed.length,
      missingAck: records.filter((r) => !r.accepted).length,
      latency: stats(elapsed),
      postsSec: round((persisted * 1000) / ms),
      deliveriesSec: round((elapsed.length * 1000) / ms),
      serverCpuMs: (after.cpu - before.cpu) / 1000,
      rssMiB: round(after.rss / 1048576),
      diskDelta: after.disk - before.disk,
      upstream,
      downstream,
      peakBuffered: after.peak,
      validationWrite: after.db,
    }
  } finally {
    for (const ws of clients) ws.terminate()
    if (child?.connected) {
      child.send('close')
      await once(child, 'exit', { signal: AbortSignal.timeout(5000) }).catch(() => child.kill())
    }
    await rm(dir, { force: true, recursive: true, maxRetries: 3 })
  }
}
if (process.send && process.argv[2] === '--loopback') await server(process.argv[3])
else {
  const rows = []
  for (const count of [2, 10, 50, 100, 200]) {
    const row = await stage(count)
    rows.push(row)
    console.log(row.count, row.persisted, row.receipts, row.latency?.p95)
    if (row.persisted !== count || row.lost || row.errors || row.unordered || row.duplicate || row.missingAck) {
      process.exitCode = 1
      break
    }
  }
  await mkdir('output', { recursive: true })
  await writeFile('output/latency-load.json', JSON.stringify(rows, null, 2))
}
