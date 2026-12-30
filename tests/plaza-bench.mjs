import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { request as httpRequest, Agent } from 'node:http'
import { createRequire } from 'node:module'
import { cpus, availableParallelism, arch, platform, release, totalmem, tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { createDuckyTwister } from '../server/app.js'

const requireServer = createRequire(new URL('../server/package.json', import.meta.url))
const { WebSocket } = requireServer('ws')
const scriptPath = fileURLToPath(import.meta.url)
const repoRoot = dirname(dirname(scriptPath))
const defaults = { sizes: [10, 40, 80], rounds: 1, stableMs: 10_000, fanoutTimeoutMs: 10_000 }

function parseArgs(args) {
  const options = { ...defaults }
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') return { help: true }
    const match = /^--(sizes|rounds|stable-ms|fanout-timeout-ms)=(.+)$/.exec(arg)
    if (!match) throw new Error('参数无效；使用 --help 查看用法')
    if (match[1] === 'sizes') {
      options.sizes = match[2].split(',').map(value => Number(value.trim()))
    } else if (match[1] === 'rounds') {
      options.rounds = Number(match[2])
    } else if (match[1] === 'stable-ms') {
      options.stableMs = Number(match[2])
    } else {
      options.fanoutTimeoutMs = Number(match[2])
    }
  }
  if (!options.sizes.length || options.sizes.some(size => !Number.isInteger(size) || size < 1 || size > 90)) {
    throw new Error('场景人数必须是 1 至 90 的整数')
  }
  if (new Set(options.sizes).size !== options.sizes.length) throw new Error('场景人数不能重复')
  if (!Number.isInteger(options.rounds) || options.rounds < 1 || options.rounds > 60) {
    throw new Error('--rounds 需要是 1 至 60 之间的整数')
  }
  if (!Number.isInteger(options.stableMs) || options.stableMs < 1000 || options.stableMs > 120_000) {
    throw new Error('--stable-ms 需要是 1000 至 120000 之间的整数')
  }
  if (!Number.isInteger(options.fanoutTimeoutMs) || options.fanoutTimeoutMs < 1000 || options.fanoutTimeoutMs > 60_000) {
    throw new Error('--fanout-timeout-ms 需要是 1000 至 60000 之间的整数')
  }
  return options
}

function help() {
  return [
    'Ducky Twister 本机广场真实 fanout 压测（需要 Node 24）',
    'node tests/plaza-bench.mjs [--sizes=10,40,80] [--rounds=1] [--stable-ms=10000] [--fanout-timeout-ms=10000]',
    'node tests/plaza-bench.mjs --sizes=80 --rounds=60 --stable-ms=60000',
    '每个人数场景使用独立临时 DB 和本机服务进程；只连接 127.0.0.1。',
  ].join('\n')
}

function childMode(dataDir) {
  let app
  let stopping = false
  try {
    app = createDuckyTwister({ dataDir, host: '127.0.0.1', registration: 'closed' })
    app.listen(0).then(base => {
      process.send?.({ type: 'ready', base })
    }).catch(() => {
      process.send?.({ type: 'start-error' })
      process.exitCode = 1
    })
  } catch {
    process.send?.({ type: 'start-error' })
    process.exitCode = 1
  }
  process.on('message', message => {
    if (message?.type === 'cpu' && typeof message.id === 'string') {
      process.send?.({ type: 'cpu', id: message.id, cpu: process.cpuUsage(), rss: process.memoryUsage().rss })
      return
    }
    if (message?.type === 'shutdown' && !stopping) {
      stopping = true
      Promise.resolve(app?.close()).finally(() => {
        process.disconnect?.()
        process.exit(0)
      })
    }
  })
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function seedUsers(dataDir, count, scenario) {
  const app = createDuckyTwister({ dataDir, host: '127.0.0.1', registration: 'closed' })
  try {
    const insertUser = app.db.prepare(`INSERT INTO users (name, name_key, gender, avatar, salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
    const insertSession = app.db.prepare('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)')
    const insertVerifiedEmail = app.db.prepare('INSERT INTO verified_emails (email_hash, user_id) VALUES (?, ?)')
    const tokens = []
    const expiry = Date.now() + 60 * 60_000
    for (let index = 0; index < count; index++) {
      const name = `bench-${scenario}-${index}`
      const userId = Number(insertUser.run(name, name, 'private', 12, randomBytes(16), randomBytes(32), Date.now()).lastInsertRowid)
      const token = randomBytes(32).toString('base64url')
      const digest = createHash('sha256').update(token).digest('hex')
      insertSession.run(digest, userId, expiry)
      const fakeEmailHash = createHash('sha256').update(`${name}@benchmark.invalid`).digest('hex')
      insertVerifiedEmail.run(fakeEmailHash, userId)
      tokens.push({ token, userId })
    }
    const plazaCount = app.db.prepare('SELECT COUNT(*) AS count FROM rooms WHERE owner_id = 0').get().count
    if (plazaCount !== 1) throw new Error('临时库未创建唯一广场')
    app.db.prepare(`INSERT INTO members (room_id, user_id)
      SELECT r.id, u.id FROM rooms r CROSS JOIN users u
      WHERE r.owner_id = 0 AND u.id > 0
      ON CONFLICT(room_id, user_id) DO NOTHING`).run()
    return tokens
  } finally {
    await app.close()
  }
}

function waitForChildReady(child, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('本机服务启动超时')), timeoutMs)
    const onMessage = message => {
      if (message?.type === 'ready') finish(null, message.base)
      else if (message?.type === 'start-error') finish(new Error('本机服务启动失败'))
    }
    const onExit = () => finish(new Error('本机服务启动前退出'))
    const onError = () => finish(new Error('无法启动本机服务子进程'))
    function finish(error, base) {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('exit', onExit)
      child.off('error', onError)
      if (error) reject(error)
      else resolve(base)
    }
    child.on('message', onMessage)
    child.once('exit', onExit)
    child.once('error', onError)
  })
}

async function startService(dataDir) {
  const child = spawn(process.execPath, [scriptPath, '--server-child', dataDir], {
    cwd: repoRoot,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  try {
    const base = await waitForChildReady(child)
    const url = new URL(base)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !Number(url.port)) {
      throw new Error('服务未绑定至本机动态端口')
    }
    return { child, base }
  } catch (error) {
    await stopService(child)
    throw error
  }
}

async function stopService(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise(resolve => {
    const timer = setTimeout(() => child.kill(), 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.send({ type: 'shutdown' })
  })
}

function childCpuSnapshot(child) {
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('读取服务进程指标超时')), 3000)
    const onMessage = message => {
      if (message?.type === 'cpu' && message.id === id) finish(null, message)
    }
    function finish(error, value) {
      clearTimeout(timer)
      child.off('message', onMessage)
      if (error) reject(error)
      else resolve(value)
    }
    child.on('message', onMessage)
    child.send({ type: 'cpu', id })
  })
}

function requestRooms(base, token) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(new URL('/api/rooms', base), {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, connection: 'close' },
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        } catch {
          reject(new Error('广场预检响应格式无效'))
        }
      })
    })
    req.setTimeout(5000, () => req.destroy(new Error('广场预检超时')))
    req.on('error', reject)
    req.end()
  })
}

function openSocket(base, token, { textV1, headers } = {}) {
  const started = performance.now()
  const ws = new WebSocket(base.replace(/^http:/, 'ws:') + '/ws', { origin: base, headers })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('WebSocket 认证超时')), 15_000)
    let authenticated = false
    const onOpen = () => {
      authenticated = true
      ws.send(JSON.stringify({ type: 'auth', token, textV1 }))
    }
    const onMessage = bytes => {
      let frame
      try { frame = JSON.parse(bytes.toString()) } catch { return finish(new Error('WebSocket 响应格式无效')) }
      if (frame.type === 'ready') finish(null, { ws, latencyMs: performance.now() - started })
      else if (!authenticated) finish(new Error('WebSocket 未通过真实会话认证'))
    }
    const onError = () => finish(new Error('WebSocket 连接失败'))
    const onClose = () => finish(new Error('WebSocket 在认证完成前关闭'))
    function finish(error, value) {
      clearTimeout(timer)
      ws.off('open', onOpen)
      ws.off('message', onMessage)
      ws.off('error', onError)
      ws.off('close', onClose)
      if (error) {
        ws.terminate()
        reject(error)
      } else resolve(value)
    }
    ws.on('open', onOpen)
    ws.on('message', onMessage)
    ws.once('error', onError)
    ws.once('close', onClose)
  })
}

function multipart(clientId, text) {
  const boundary = `----plaza-bench-${randomUUID()}`
  const body = Buffer.from([
    `--${boundary}\r\nContent-Disposition: form-data; name="clientId"\r\n\r\n${clientId}\r\n`,
    `--${boundary}\r\nContent-Disposition: form-data; name="text"\r\n\r\n${text}\r\n`,
    `--${boundary}--\r\n`,
  ].join(''))
  return { boundary, body }
}

function postMessage(base, agent, token, roomId, clientId, text) {
  const { boundary, body } = multipart(clientId, text)
  return new Promise((resolve, reject) => {
    let responseStatus = null
    const req = httpRequest(new URL(`/api/rooms/${roomId}/messages`, base), {
      method: 'POST',
      agent,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': body.length,
      },
    }, response => {
      responseStatus = response.statusCode ?? null
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const status = response.statusCode ?? 0
        try {
          const responseBody = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          const retryAfter = Number(response.headers['retry-after'] ?? responseBody.retryAfter)
          resolve({
            status,
            body: responseBody,
            retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
          })
        } catch {
          resolve({ status, body: null, retryAfterSeconds: null })
        }
      })
      response.on('error', error => {
        error.httpStatus = responseStatus
        reject(error)
      })
      response.on('aborted', () => {
        const error = new Error('HTTP response aborted')
        error.code = 'ECONNRESET'
        error.httpStatus = responseStatus
        reject(error)
      })
    })
    req.setTimeout(20_000, () => req.destroy(new Error('消息请求超时')))
    req.on('error', error => {
      error.httpStatus = responseStatus
      reject(error)
    })
    req.end(body)
  })
}

function safeErrorCode(error) {
  if (typeof error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code)) return error.code
  if (typeof error?.name === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(error.name)) return error.name
  return 'UnknownError'
}

function verifyTemporaryMessages(dataDir, records) {
  let db
  try {
    db = new DatabaseSync(join(dataDir, 'duckytwister.sqlite'), { readOnly: true })
    const totalMessages = db.prepare('SELECT COUNT(*) AS count FROM messages').get().count
    const persistedClientIds = new Set()
    for (let offset = 0; offset < records.length; offset += 400) {
      const batch = records.slice(offset, offset + 400)
      const placeholders = batch.map(() => '?').join(',')
      const rows = db.prepare(`SELECT client_id FROM messages WHERE client_id IN (${placeholders})`)
        .all(...batch.map(record => record.clientId))
      for (const row of rows) persistedClientIds.add(row.client_id)
    }
    for (const record of records) record.databasePersisted = persistedClientIds.has(record.clientId)
    const persistedCount = records.filter(record => record.databasePersisted).length
    const unacceptedRecords = records.filter(record => !record.accepted)
    const unacceptedButPersisted = unacceptedRecords.filter(record => record.databasePersisted).length
    const transportErrors = records.filter(record => record.transportErrorCode)
    const transportErrorsPersisted = transportErrors.filter(record => record.databasePersisted).length
    return {
      verification: 'complete',
      benchmarkRequests: records.length,
      finalMessageRows: totalMessages,
      matchedBenchmarkRows: persistedCount,
      otherMessageRows: totalMessages - persistedCount,
      unacceptedRequestsPersisted: unacceptedButPersisted,
      transportErrors: transportErrors.length,
      transportErrorsPersisted: transportErrorsPersisted,
    }
  } catch (error) {
    for (const record of records) record.databasePersisted = null
    return {
      verification: 'failed',
      verificationErrorCode: safeErrorCode(error),
      benchmarkRequests: records.length,
      finalMessageRows: null,
      matchedBenchmarkRows: null,
      otherMessageRows: null,
      unacceptedRequestsPersisted: null,
      transportErrors: records.filter(record => record.transportErrorCode).length,
      transportErrorsPersisted: null,
    }
  } finally {
    db?.close()
  }
}

function percentile(values, percent) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.max(0, Math.ceil(percent / 100 * sorted.length) - 1)
  return Number(sorted[index].toFixed(2))
}

function percentiles(values) {
  return { p50Ms: percentile(values, 50), p95Ms: percentile(values, 95), p99Ms: percentile(values, 99) }
}

function waitForFanout(records, expectedRecipients, timeoutMs) {
  const accepted = records.filter(record => record.accepted)
  const complete = () => accepted.every(record => record.arrivals.size >= expectedRecipients)
  if (complete()) return Promise.resolve(true)
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      clearInterval(poll)
      resolve(false)
    }, timeoutMs)
    const poll = setInterval(() => {
      if (!complete()) return
      clearTimeout(timer)
      clearInterval(poll)
      resolve(true)
    }, 5)
  })
}

function installFanoutListeners(sockets, pending, duplicateCounter, eventCounter) {
  for (let recipient = 0; recipient < sockets.length; recipient++) {
    sockets[recipient].on('message', bytes => {
      eventCounter.total++
      let frame
      try { frame = JSON.parse(bytes.toString()) } catch { return }
      if (frame.type !== 'message' || typeof frame.message?.clientId !== 'string') return
      const record = pending.get(frame.message.clientId)
      if (!record) return
      eventCounter.messageEvents++
      if (record.arrivals.has(recipient)) {
        duplicateCounter.count++
        record.duplicateReceipts++
      }
      else record.arrivals.set(recipient, performance.now())
    })
  }
}

function finalizePhase(phase, records, expectedRecipients) {
  const verificationComplete = records.every(record => typeof record.databasePersisted === 'boolean')
  const persisted = records.filter(record => record.databasePersisted)
  const recipientLatencies = []
  const remoteLatencies = []
  const completeLatencies = []
  let received = 0
  let duplicates = 0
  for (const record of persisted) {
    for (const [recipient, arrivedAt] of record.arrivals) {
      received++
      const latency = arrivedAt - record.started
      recipientLatencies.push(latency)
      if (recipient !== record.senderIndex) remoteLatencies.push(latency)
    }
    duplicates += record.duplicateReceipts
    if (record.arrivals.size === expectedRecipients) {
      completeLatencies.push(Math.max(...record.arrivals.values()) - record.started)
    }
  }
  const expected = verificationComplete ? persisted.length * expectedRecipients : null
  phase.fanout = {
    expectedRecipientsPerPersistedMessage: expectedRecipients,
    persistedMessages: persisted.length,
    expectedReceipts: expected,
    uniqueReceipts: received,
    verificationComplete,
    receivedPercent: expected ? Number((received / expected * 100).toFixed(2)) : expected === 0 ? 100 : null,
    lostReceipts: expected === null ? null : Math.max(0, expected - received),
    duplicateReceipts: duplicates,
    unconfirmedButPersistedMessages: persisted.filter(record => !record.accepted).length,
    completeMessages: persisted.filter(record => record.arrivals.size === expectedRecipients).length,
    incompleteMessages: persisted.filter(record => record.arrivals.size !== expectedRecipients).length,
    sendToRecipient: percentiles(recipientLatencies),
    sendToOtherRecipients: percentiles(remoteLatencies),
    sendToAllRecipients: percentiles(completeLatencies),
  }
  phase.requestDiagnostics = records.map(record => {
    const expectedForMessage = record.databasePersisted === true
      ? expectedRecipients : record.databasePersisted === false ? 0 : null
    const missingRecipientOrdinals = []
    if (expectedForMessage !== null && expectedForMessage > 0) {
      for (let recipient = 0; recipient < expectedRecipients; recipient++) {
        if (!record.arrivals.has(recipient)) missingRecipientOrdinals.push(recipient + 1)
      }
    }
    const outcome = record.transportErrorCode
      ? 'network_error'
      : record.responseStatus === 429
        ? 'http_429'
        : record.accepted
          ? 'http_200_ack'
          : record.responseStatus === 200
            ? 'http_200_ack_mismatch'
            : `http_${record.responseStatus ?? 'unknown'}_error`
    return {
      phase: record.phaseName,
      round: record.roundIndex + 1,
      senderOrdinal: record.senderIndex + 1,
      outcome,
      httpStatus: record.responseStatus,
      responseCode: record.responseCode,
      transportErrorCode: record.transportErrorCode ?? null,
      retryAfterSeconds: record.retryAfterSeconds,
      databasePersisted: record.databasePersisted,
      expectedReceivers: expectedForMessage,
      receivedReceivers: record.arrivals.size,
      missingRecipientOrdinals,
      duplicateReceipts: record.duplicateReceipts,
    }
  })
  delete phase._records
}

async function runPhase({ name, users, sockets, roomId, base, agent, pending, fanoutTimeoutMs, stableMs, rounds, textForSend }) {
  const records = []
  let active = 0
  let phaseMaxActive = 0
  let accepted = 0
  let failed = 0
  const statuses = Object.create(null)
  const responseCodes = Object.create(null)
  const rateLimitCodes = Object.create(null)
  const outcomes = Object.create(null)
  const networkErrorCodes = Object.create(null)
  const networkErrorHttpStatuses = Object.create(null)
  let networkErrorStatusUnknown = 0
  const roundResults = []
  const loadStarted = performance.now()

  async function sendOne(user, senderIndex, roundIndex) {
    const clientId = randomUUID()
    const record = {
      clientId, phaseName: name, senderIndex, roundIndex, started: performance.now(), arrivals: new Map(),
      accepted: false, ackMs: null, duplicateReceipts: 0, databasePersisted: false,
      responseStatus: null, responseCode: null, retryAfterSeconds: null, transportErrorCode: null,
    }
    records.push(record)
    pending.set(clientId, record)
    const text = textForSend ? textForSend(senderIndex, roundIndex) : `bench-${name}-${senderIndex}-${roundIndex}`
    active++
    phaseMaxActive = Math.max(phaseMaxActive, active)
    try {
      const response = await postMessage(base, agent, user.token, roomId, clientId, text)
      record.responseStatus = response.status
      record.responseCode = typeof response.body?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(response.body.code)
        ? response.body.code : null
      record.retryAfterSeconds = response.retryAfterSeconds
      statuses[response.status] = (statuses[response.status] ?? 0) + 1
      if (response.status === 200 && response.body?.message?.clientId === clientId) {
        record.accepted = true
        record.ackMs = performance.now() - record.started
        accepted++
        outcomes.http200Ack = (outcomes.http200Ack ?? 0) + 1
      } else if (response.status === 429) {
        outcomes.http429 = (outcomes.http429 ?? 0) + 1
        if (record.responseCode) rateLimitCodes[record.responseCode] = (rateLimitCodes[record.responseCode] ?? 0) + 1
        failed++
      } else if (response.status === 200) {
        outcomes.http200AckMismatch = (outcomes.http200AckMismatch ?? 0) + 1
        if (record.responseCode) responseCodes[record.responseCode] = (responseCodes[record.responseCode] ?? 0) + 1
        failed++
      } else failed++
      if (response.status >= 400 && response.status !== 429) {
        outcomes.otherHttpError = (outcomes.otherHttpError ?? 0) + 1
        if (record.responseCode) responseCodes[record.responseCode] = (responseCodes[record.responseCode] ?? 0) + 1
      }
    } catch (error) {
      statuses.networkError = (statuses.networkError ?? 0) + 1
      record.transportErrorCode = safeErrorCode(error)
      record.responseStatus = Number.isInteger(error?.httpStatus) ? error.httpStatus : null
      networkErrorCodes[record.transportErrorCode] = (networkErrorCodes[record.transportErrorCode] ?? 0) + 1
      outcomes.networkError = (outcomes.networkError ?? 0) + 1
      if (record.responseStatus === null) networkErrorStatusUnknown++
      else networkErrorHttpStatuses[record.responseStatus] = (networkErrorHttpStatuses[record.responseStatus] ?? 0) + 1
      failed++
    } finally {
      active--
    }
  }

  if (name === 'stable') {
    const total = users.length * rounds
    const tasks = []
    for (let round = 0; round < rounds; round++) {
      for (let index = 0; index < users.length; index++) {
        const order = round * users.length + index
        tasks.push(wait(Math.floor(stableMs * order / total))
          .then(() => sendOne(users[index], index, round)))
      }
    }
    await Promise.all(tasks)
    await wait(Math.max(0, loadStarted + stableMs - performance.now()))
  } else {
    for (let round = 0; round < rounds; round++) {
      const firstRecord = records.length
      await Promise.all(users.map((user, index) => sendOne(user, index, round)))
      const roundRecords = records.slice(firstRecord)
      const fanoutComplete = await waitForFanout(roundRecords, sockets.length, fanoutTimeoutMs)
      const acceptedInRound = roundRecords.filter(record => record.accepted)
      roundResults.push({
        round: round + 1,
        attempted: roundRecords.length,
        accepted: acceptedInRound.length,
        allAcceptedMessagesComplete: acceptedInRound.length === users.length
          && acceptedInRound.every(record => record.arrivals.size === sockets.length),
        waitTimedOut: !fanoutComplete,
      })
    }
  }
  const loadFinished = performance.now()
  const fanoutComplete = name === 'stable'
    ? await waitForFanout(records, sockets.length, fanoutTimeoutMs)
    : roundResults.every(round => !round.waitTimedOut)

  if (name === 'stable') {
    for (let round = 0; round < rounds; round++) {
      const roundRecords = records.filter(record => record.roundIndex === round)
      const acceptedInRound = roundRecords.filter(record => record.accepted)
      roundResults.push({
        round: round + 1,
        attempted: roundRecords.length,
        accepted: acceptedInRound.length,
        allAcceptedMessagesComplete: acceptedInRound.length === users.length
          && acceptedInRound.every(record => record.arrivals.size === sockets.length),
        waitTimedOut: !fanoutComplete,
      })
    }
  }

  const acceptedRecords = records.filter(record => record.accepted)
  const deliveryLatencies = []
  const remoteDeliveryLatencies = []
  const completeLatencies = []
  let acceptedUniqueReceipts = 0
  let acceptedDuplicateReceipts = 0
  for (const record of acceptedRecords) {
    for (const [recipient, arrivedAt] of record.arrivals) {
      acceptedUniqueReceipts++
      const latency = arrivedAt - record.started
      deliveryLatencies.push(latency)
      if (recipient !== record.senderIndex) remoteDeliveryLatencies.push(latency)
    }
    acceptedDuplicateReceipts += record.duplicateReceipts
    if (record.arrivals.size === sockets.length) {
      completeLatencies.push(Math.max(...record.arrivals.values()) - record.started)
    }
  }
  const expectedReceipts = accepted * sockets.length
  const fanoutReceivedAll = records.reduce((sum, record) => sum + record.arrivals.size, 0)
  const elapsedSeconds = Math.max((loadFinished - loadStarted) / 1000, 0.001)
  return {
    name,
    rounds,
    attempted: records.length,
    accepted,
    failed,
    statusCounts: statuses,
    responseCodeCounts: responseCodes,
    rateLimitCodeCounts: rateLimitCodes,
    outcomeCounts: outcomes,
    networkErrors: {
      responseStatusUnknown: networkErrorStatusUnknown,
      responseStatusCounts: networkErrorHttpStatuses,
      errorCodeCounts: networkErrorCodes,
    },
    requestConcurrency: { scheduledMax: name === 'burst' ? users.length : 1, measuredMax: phaseMaxActive },
    completedRounds: roundResults.filter(round => round.allAcceptedMessagesComplete).length,
    roundResults,
    loadDurationMs: Number((loadFinished - loadStarted).toFixed(2)),
    attemptedPerSecond: Number((records.length / elapsedSeconds).toFixed(2)),
    acceptedPerSecond: Number((accepted / elapsedSeconds).toFixed(2)),
    sendToAck: percentiles(acceptedRecords.map(record => record.ackMs)),
    _records: records,
    fanout: {
      expectedRecipientsPerAcceptedMessage: sockets.length,
      expectedReceipts,
      uniqueAcceptedReceipts: acceptedUniqueReceipts,
      uniqueReceiptsForUnconfirmedMessages: Math.max(0, fanoutReceivedAll - acceptedUniqueReceipts),
      receivedPercent: expectedReceipts ? Number((acceptedUniqueReceipts / expectedReceipts * 100).toFixed(2)) : null,
      lostReceipts: Math.max(0, expectedReceipts - acceptedUniqueReceipts),
      duplicateReceipts: acceptedDuplicateReceipts,
      allExpectedMessagesComplete: acceptedRecords.filter(record => record.arrivals.size === sockets.length).length,
      allExpectedMessagesIncomplete: acceptedRecords.filter(record => record.arrivals.size !== sockets.length).length,
      waitTimedOut: !fanoutComplete,
      sendToRecipient: percentiles(deliveryLatencies),
      sendToOtherRecipients: percentiles(remoteDeliveryLatencies),
      sendToAllRecipients: percentiles(completeLatencies),
    },
  }
}

async function runScenario(size, options) {
  const dataDir = await mkdtemp(join(tmpdir(), 'ducky-plaza-bench-'))
  let service
  let sockets = []
  let agent
  let serviceStopped = false
  try {
    const users = await seedUsers(dataDir, size, size)
    service = await startService(dataDir)
    const roomChecks = await Promise.all(users.map(user => requestRooms(service.base, user.token)))
    const plazaIds = roomChecks.map(check => {
      if (check.status !== 200 || !Array.isArray(check.body?.rooms)) throw new Error('GET /api/rooms 预检失败')
      const plaza = check.body.rooms.filter(room => room.isPlaza === true)
      if (plaza.length !== 1) throw new Error('测试用户未看到唯一 isPlaza=true 的房间')
      return plaza[0].id
    })
    if (!plazaIds.every(id => id === plazaIds[0])) throw new Error('临时用户返回了不同的广场')
    const connected = await Promise.all(users.map(user => openSocket(service.base, user.token)))
    sockets = connected.map(result => result.ws)
    const pending = new Map()
    const duplicateCounter = { count: 0 }
    const eventCounter = { total: 0, messageEvents: 0 }
    installFanoutListeners(sockets, pending, duplicateCounter, eventCounter)
    agent = new Agent({ keepAlive: true, maxSockets: size, maxTotalSockets: size })

    const cpuStartedAt = performance.now()
    const cpuStart = await childCpuSnapshot(service.child)
    const stable = await runPhase({
      name: 'stable', users, sockets, roomId: plazaIds[0], base: service.base, agent, pending,
      fanoutTimeoutMs: options.fanoutTimeoutMs, stableMs: options.stableMs, rounds: options.rounds,
    })
    const burst = await runPhase({
      name: 'burst', users, sockets, roomId: plazaIds[0], base: service.base, agent, pending,
      fanoutTimeoutMs: options.fanoutTimeoutMs, stableMs: options.stableMs, rounds: options.rounds,
    })
    const cpuEnd = await childCpuSnapshot(service.child)
    const cpuSampleWindowMs = Math.max(performance.now() - cpuStartedAt, 0.01)
    const cpuDurationMs = (cpuEnd.cpu.user - cpuStart.cpu.user + cpuEnd.cpu.system - cpuStart.cpu.system) / 1000
    const cpuPercentOneCore = Number((cpuDurationMs / cpuSampleWindowMs * 100).toFixed(2))
    const repeatText = 'synthetic-repeat-content-probe-' + 'x'.repeat(256)
    const probeCooldownMs = 2100
    await wait(probeCooldownMs)
    const repeatProbe = await runPhase({
      name: 'same-long-text-probe', users, sockets, roomId: plazaIds[0], base: service.base, agent, pending,
      fanoutTimeoutMs: options.fanoutTimeoutMs, stableMs: options.stableMs, rounds: 3,
      textForSend: () => repeatText,
    })
    const allRecords = [...pending.values()]
    agent.destroy()
    await stopService(service.child)
    serviceStopped = true
    const databaseVerification = verifyTemporaryMessages(dataDir, allRecords)
    for (const phase of [stable, burst, repeatProbe]) finalizePhase(phase, phase._records, sockets.length)
    const databaseFullyVerified = allRecords.every(record => typeof record.databasePersisted === 'boolean')
    const persistedRecords = allRecords.filter(record => record.databasePersisted)
    const totalExpected = databaseFullyVerified ? persistedRecords.length * sockets.length : null
    const totalUnique = persistedRecords.reduce((sum, record) => sum + record.arrivals.size, 0)
    const totalDuplicates = duplicateCounter.count
    const probeRecords = repeatProbe.requestDiagnostics
    const thirdSpamRejections = probeRecords.filter(record => record.round === 3
      && record.httpStatus === 429 && record.responseCode === 'SPAM').length
    const probeBySender = new Map()
    for (const record of probeRecords) {
      if (!probeBySender.has(record.senderOrdinal)) probeBySender.set(record.senderOrdinal, new Map())
      probeBySender.get(record.senderOrdinal).set(record.round, record)
    }
    const usersWithExpectedRepeatOutcome = [...probeBySender.values()].filter(attempts =>
      attempts.get(1)?.outcome === 'http_200_ack'
      && attempts.get(2)?.outcome === 'http_200_ack'
      && attempts.get(3)?.httpStatus === 429
      && attempts.get(3)?.responseCode === 'SPAM').length
    return {
      users: size,
      temporaryDatabase: true,
      plazaVerifiedByGetRooms: true,
      webSocketAuthenticated: sockets.length,
      connectionLatency: percentiles(connected.map(result => result.latencyMs)),
      phases: [stable, burst],
      sameLongTextProbe: {
        textCharacters: [...repeatText].length,
        attemptsPerUser: 3,
        expectedAcceptedPerUser: 2,
        loadCooldownMs: probeCooldownMs,
        accepted: repeatProbe.accepted,
        attempted: repeatProbe.attempted,
        http429: repeatProbe.outcomeCounts.http429 ?? 0,
        spamCode429: thirdSpamRejections,
        usersWithTwoAcceptedThenSpam: usersWithExpectedRepeatOutcome,
        expectedUsers: size,
        unexpectedFailures: repeatProbe.failed - thirdSpamRejections,
        fanout: repeatProbe.fanout,
        requestDiagnostics: repeatProbe.requestDiagnostics,
      },
      fanoutOverall: {
        expectedReceipts: totalExpected,
        uniquePersistedMessageReceipts: totalUnique,
        verificationComplete: databaseFullyVerified,
        lostReceipts: totalExpected === null ? null : Math.max(0, totalExpected - totalUnique),
        duplicateReceipts: totalDuplicates,
        allWsFramesReceived: eventCounter.total,
        observedMatchingMessageFrames: eventCounter.messageEvents,
      },
      databaseVerification,
      limits: {
        maxPostsPerUserPerTwoSeconds: 12,
        maxPostsPerUserPerSixtySeconds: 120,
        postedPerUserPerLoad: options.rounds * 2,
        repeatProbeAttemptsPerUser: 3,
      },
      serviceProcess: {
        cpuSampleScope: 'stable and burst phases; repeat-content probe excluded',
        cpuSampleWindowMs: Number(cpuSampleWindowMs.toFixed(2)),
        cpuUserMs: Number(((cpuEnd.cpu.user - cpuStart.cpu.user) / 1000).toFixed(2)),
        cpuSystemMs: Number(((cpuEnd.cpu.system - cpuStart.cpu.system) / 1000).toFixed(2)),
        measuredOneCorePercent: cpuPercentOneCore,
        rssBeforeBytes: cpuStart.rss,
        rssAfterBytes: cpuEnd.rss,
        rssDeltaBytes: cpuEnd.rss - cpuStart.rss,
      },
    }
  } finally {
    agent?.destroy()
    await Promise.all(sockets.map(async ws => {
      if (ws.readyState === WebSocket.CLOSED) return
      const closed = once(ws, 'close').catch(() => {})
      ws.close(1000)
      await Promise.race([closed, wait(1000).then(() => ws.terminate())])
    }))
    if (service && !serviceStopped) await stopService(service.child)
    await rm(dataDir, { recursive: true, force: true })
  }
}

function environment() {
  const models = [...new Set(cpus().map(cpu => cpu.model))]
  return {
    node: process.version,
    platform: `${platform()} ${release()}`,
    architecture: arch(),
    logicalCpuCount: cpus().length,
    availableParallelism: availableParallelism(),
    cpuModels: models,
    totalMemoryBytes: totalmem(),
    target: '127.0.0.1, port 0, ephemeral loopback service child process',
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(help())
    return
  }
  if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('此基准脚本要求 Node 24')
  const results = []
  let failedScenarios = 0
  for (const size of options.sizes) {
    try {
      results.push(await runScenario(size, options))
    } catch (error) {
      failedScenarios++
      results.push({ users: size, scenarioFailure: safeErrorCode(error) })
    }
  }
  console.log(JSON.stringify({
    benchmark: 'Ducky Twister plaza real localhost WebSocket fanout',
    completedAt: new Date().toISOString(),
    environment: environment(),
    scenarioRules: {
      connectionLimitPerIpPer60Seconds: 90,
      messagePostLimitPerUserPer60Seconds: 120,
      moderationPostLimitPerUserPerTwoSeconds: 12,
      maxWebSocketConnectionsPerProcess: 512,
      maxWebSocketConnectionsPerUser: 12,
      temporaryUsersPerScenario: 'one synthetic local account and one pre-seeded session per connected socket',
      loadPostsPerUserPerScenario: 2 * options.rounds,
      sameLongTextProbePostsPerUser: 3,
      totalAttemptedPostsPerUser: 2 * options.rounds + 3,
      database: 'fresh temporary local SQLite DB per scenario; deleted after run',
      externalAddressesUsed: false,
    },
    options,
    results,
  }, null, 2))
  if (failedScenarios) process.exitCode = 1
}

export { seedUsers, openSocket, verifyTemporaryMessages }

if (process.argv[2] === '--server-child' && process.argv[1] === scriptPath) childMode(process.argv[3])
else if (process.argv[1] === scriptPath) main().catch(error => {
  console.error(error instanceof Error ? error.message : '压测失败')
  process.exitCode = 1
})
