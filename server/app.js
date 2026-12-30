import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat, realpath } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { openStore } from './store.js'
import { verification } from './verification.js'
import { createMailer } from './mailer.js'
import { createAuth } from './auth.js'
import { createLifecycle } from './lifecycle.js'
import { createModeration } from './moderation.js'
import { monitoring } from './metrics.js'
import { publishedUpdates } from './updates.js'
import { compatibility } from './compatibility.js'
import { search } from './search.js'
import { convertSticker } from './stickers.js'
import { createBot } from './bot.js'
import { realtime } from './realtime.js'
import { HttpError, publicError, check, numberId, validateClientId, jsonBody, multipart, messageBody, textPost, parseVoice, parseDocument, convertImage, concurrency, rateLimiter } from './input.js'

const profileLimit = 368 * 1024 // 256 KiB JPEG as base64 plus JSON fields
const nativeOrigins = new Set(['https://localhost', 'https://app.duckytwister.local', 'duckytwister://localhost'])
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
}

function missing() {
  throw new HttpError(404, 'NOT_FOUND', '未找到请求的资源')
}

function acceptsGzip(req) {
  return req.headers['accept-encoding']?.split(',').some(value => value.trim() === 'gzip')
}

async function serveWeb(req, res, root, path, origin) {
  if (path === '/') path = '/index.html'
  const mime = types[extname(path)]
  if (!mime || !/^\/[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.includes('/.')) missing()
  const [base, file] = await Promise.all([realpath(root), realpath(resolve(root, '.' + path))]).catch(missing)
  if (!file.startsWith(base + sep)) missing()
  const item = await stat(file).catch(missing)
  if (!item.isFile()) missing()
  const sockets = origin?.startsWith('https:') ? origin.replace(/^https:/, 'wss:') : 'ws: wss:'
  res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' " + sockets + "; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Content-Type', mime)
  const etag = 'W/"' + item.size + '-' + item.mtimeMs + '"'
  res.setHeader('ETag', etag)
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304).end()
    return
  }
  const compress = item.size >= 1024 && /^(text\/|application\/|image\/svg)/.test(mime) && acceptsGzip(req)
  if (compress) res.setHeader('Content-Encoding', 'gzip')
  else res.setHeader('Content-Length', item.size)
  if (req.method === 'HEAD') res.end()
  else if (compress) await pipeline(createReadStream(file), createGzip({ level: 4 }), res)
  else await pipeline(createReadStream(file), res)
}

// Only call after the current session, room membership and resource visibility
// have been verified. Compare the authorized representation before compression.
function notModified(res, uid, body) {
  const digest = createHash('sha256').update(uid + '\0' + res.req.url + '\0').update(body).digest('base64url')
  const tag = '"' + digest + '"'
  res.setHeader('ETag', 'W/' + tag)
  res.setHeader('Access-Control-Expose-Headers', 'ETag')
  const condition = res.req.headers['if-none-match']
  if (!condition) return false
  const matches = condition.trim() === '*' || condition.split(',').some(v => v.trim().replace(/^W\//, '') === tag)
  if (!matches) return false
  res.writeHead(304).end()
  return true
}

function send(res, value, viewerId) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  const json = JSON.stringify(value)
  if (viewerId !== undefined && notModified(res, viewerId, json)) return
  // Compress only collection responses.
  if ((value.messages || value.members || value.stickers) && json.length >= 1024 && acceptsGzip(res.req)) {
    res.setHeader('Content-Encoding', 'gzip')
    return pipeline([json], createGzip({ level: 4 }), res)
  }
  res.end(json)
}

export function createDuckyTwister({
  host = '127.0.0.1', publicOrigin = '', trustProxy = false, registration = 'open', invite = '',
  dataDir = resolve(import.meta.dirname, 'data'), webDir = resolve(import.meta.dirname, '../dist'), updatesDir,
  botToken, xRelayToken, xAuthorId,
  mail = { mode: 'disabled' }, mailer, moderatorIds = [], maxMiB = 2048, sessionMs = 30 * 86400_000,
} = {}) {
  if (!['open', 'closed'].includes(registration)) throw new Error('REGISTRATION 必须是 open 或 closed')
  if (!Number.isSafeInteger(maxMiB) || maxMiB < 1) throw new Error('MAX_DB_MIB 需要是正整数')
  const origin = publicOrigin ? new URL(publicOrigin).origin : ''
  const updates = publishedUpdates(updatesDir)
  const compat = compatibility(updatesDir, updates)
  if (origin && !/^https?:\/\//.test(origin)) throw new Error('PUBLIC_ORIGIN 需要使用 http 或 https')
  function allowedOrigin(req) {
    const source = req.headers.origin
    if (!source || nativeOrigins.has(source)) return true
    return source === (origin || 'http://' + req.headers.host)
  }
  function clientIp(req) {
    const real = req.headers['x-real-ip']
    return trustProxy && typeof real === 'string' && isIP(real) ? real : req.socket.remoteAddress
  }

  const mailMode = mailer ? 'local' : mail.mode
  if (mailMode === 'local' && !mailer && (!['127.0.0.1', '::1'].includes(host) || trustProxy || (origin && !['127.0.0.1','[::1]'].includes(new URL(origin).hostname))))
    throw new Error('本机收件箱仅可用于回环地址，禁止代理和公网部署')
  const transport = mailer ?? (mailMode === 'disabled' ? null : createMailer(mail))
  const rate = rateLimiter()
  let store, moderation, bot, lifecycle
  try {
    store = openStore(dataDir, maxMiB)
    moderation = createModeration(store, moderatorIds)
    lifecycle = createLifecycle(store, { moderation, dataDir, maxMiB })
    bot = createBot(store, { botToken, xRelayToken, xAuthorId, rate, moderation })
  } catch (error) {
    store?.db.close()
    transport?.close?.()
    throw error
  }
  const codes = verification(transport)
  const auth = createAuth(store, { registration, invite, sessionMs, verification: codes, moderation, lifecycle })
  const uploading = concurrency(8)
  const processing = concurrency(2)
  const largeUploads = concurrency(2)
  // Keep slow readers from pinning an unbounded number of 16 MiB SQLite results.
  const largeDownloads = concurrency(8)
  const active = new Set()
  const sockets = new Set()
  const metrics = monitoring(store.db, dataDir)
  let shutdown
  const server = createServer({ requestTimeout: 45_000, headersTimeout: 15_000 }, (req, res) => {
    metrics.start(res)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Vary', 'Origin, Accept-Encoding')
    const task = route(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return res.destroy()
      if (!req.complete) {
        res.setHeader('Connection', 'close')
        req.resume()
      }
      error = publicError(error)
      res.statusCode = error.status
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter))
      send(res, { code: error.code, error: error.message, retryAfter: error.retryAfter })
    }).finally(() => active.delete(task))
    active.add(task)
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  const live = realtime(server, store, auth, { allowedOrigin, clientIp, rate, moderation, postText, bot, compat })
  bot.attach(live)
  store.social.attach(live)

  function trace(clientId, stage, at) {
    if (process.listenerCount('duckyTrace')) {
      process.emit('duckyTrace', clientId, stage, at ?? performance.timeOrigin + performance.now())
    }
  }

  function postText(token, frame, received, ip) {
    trace(frame.clientId, 'T3', received)
    const { user } = auth.session(token)
    auth.requireProfile(user)
    const id = numberId(frame.roomId)
    store.requireMember(id, user.id)
    return publish(id, user.id, textPost(frame), ip)
  }

  // Keep deduplication and commit synchronous across both transports.
  function publish(id, uid, body, ip, image, voice, attachment, forwarded = false) {
    const prior = store.existing(id, uid, body.clientId)
    if (prior) return { message: prior, replay: true }
    moderation.checkPost(uid, body, image, voice, id)
    rate('post:' + uid, 120)
    const prompt = !forwarded && id === store.plazaId && bot.trigger(uid, body, ip)
    lifecycle.checkUpload(uid, { image, voice, attachment, body })
    const message = store.transaction(() => {
      const item = store.append(id, uid, body, image, voice, attachment)
      if (prompt) bot.enqueue(uid, item.id, prompt)
      return item
    })
    trace(body.clientId, 'T4')
    live.broadcast({ type: 'message', message })
    trace(body.clientId, 'T5')
    if (prompt) bot.notify(uid)
    return { message, replay: false }
  }

  function room(uid, id = store.plazaId) {
    if (id === store.plazaId) return store.room(id, uid, live.onlineCount(uid))
    const { memberCount, onlineCount } = live.audience(id, uid)
    return store.room(id, uid, onlineCount, memberCount)
  }

  function roomMembers(id, uid) {
    if (id === store.plazaId) return live.members(uid)
    const members = []
    const params = new URLSearchParams({ limit: '80' })
    for (;;) {
      const page = store.directory(id, uid, params, live.state)
      members.push(...page.members)
      if (!page.more) return members
      params.set('after', String(members.at(-1).id))
    }
  }

  async function route(req, res) {
    const received = process.listenerCount('duckyTrace') ? performance.timeOrigin + performance.now() : undefined
    check(allowedOrigin(req), '请求来源不受支持', 403, 'ORIGIN')
    if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
    const method = req.method
    const { pathname: path, searchParams } = new URL(req.url, 'http://localhost')
    if (!path.startsWith('/api/')) {
      if (method === 'GET' || method === 'HEAD') return serveWeb(req, res, webDir, path, origin)
      missing()
    }
    if (method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-None-Match, X-Ducky-Client, X-Ducky-Instance')
      res.setHeader('Access-Control-Max-Age', '600')
      return res.writeHead(204).end()
    }
    if (method === 'GET' && path.startsWith('/api/updates/')) {
      return updates.route(path, searchParams, res, send)
    }
    if (path === '/api/ready' && method === 'GET') {
      const ok = metrics.storage(store.plazaId).ok
      if (!ok) res.statusCode = 503
      return send(res, { ok })
    }
    if (path === '/api/health' && method === 'GET') {
      const mode = registration === 'closed' ? 'closed' : invite ? 'invite' : 'open'
      return send(res, { ok: true, registration: mode, emailVerification: mailMode })
    }
    if (method === 'GET' && path === '/api/privacy/policy') return send(res, lifecycle.policy())
    const ip = clientIp(req)
    if (path.startsWith('/api/bot/')) {
      const result = await bot.route(req, path, ip)
      if (result instanceof Uint8Array) {
        res.setHeader('Content-Type', 'image/webp')
        res.setHeader('Content-Length', result.length)
        return res.end(result)
      }
      return send(res, result)
    }
    // Gate before login, credentials, request bodies and business dispatch. Only
    // the read-only repair endpoints and separately authenticated bots bypass it.
    const checking = method === 'GET' && path === '/api/compatibility'
    const client = checking
      ? compat.query(searchParams, ip)
      : compat.identity(req.headers['x-ducky-client'], req.headers['x-ducky-instance'], ip)
    compat.refresh()
    const decision = compat.decide(client)
    if (checking || decision.status !== 'compatible') {
      const result = await compat.resolve(client, decision)
      if (checking) return send(res, result)
      if (result.status !== 'compatible') {
        res.statusCode = 426
        if (!req.complete) req.resume()
        return send(res, { code: 'UPGRADE_REQUIRED', ...result })
      }
    }
    if (method === 'POST' && path === '/api/password/email-code') {
      rate('send:' + ip, 15)
      const result = await auth.resetCode(await jsonBody(req), ip, req.headers['accept-language'])
      res.statusCode = 202
      return send(res, { ...result, delivery: mailMode })
    }
    if (method === 'POST' && path === '/api/password/reset') {
      rate('reset:' + ip, 15)
      const uid = await auth.reset(await jsonBody(req))
      live.logoutOthers(uid)
      return send(res, { ok: true })
    }
    if (method === 'POST' && path === '/api/registration/email-code') {
      rate('send:' + ip, 15)
      const result = await auth.sendCode(await jsonBody(req), ip, undefined, req.headers['accept-language'])
      res.statusCode = 202
      return send(res, { ...result, delivery: mailMode })
    }
    if (method === 'POST' && ['/api/register', '/api/login'].includes(path)) {
      rate('account:' + ip, 30)
      const register = path === '/api/register'
      const body = register ? await uploading(() => jsonBody(req, profileLimit)) : await jsonBody(req)
      return send(res, await auth.enter(register, body, req.headers['user-agent']))
    }

    const token = /^Bearer ([\w-]+)$/i.exec(req.headers.authorization)?.[1]
    const { user, key } = auth.session(token, method === 'GET' && path === '/api/me')
    const uid = user.id
    rate('requests:' + uid, 600)
    // Check the session again after waiting for a request body or a transcode.
    async function readJson() {
      const body = await jsonBody(req)
      auth.session(token)
      return body
    }
    if (method === 'GET' && path === '/api/me') return send(res, { user })
    if (method === 'POST' && path === '/api/logout') {
      auth.logout(key)
      live.logout(uid, key)
      return send(res, { ok: true })
    }
    if (method === 'POST' && path === '/api/me/password') {
      rate('reauth:' + uid, 8)
      await auth.changePassword(token, await readJson())
      live.logoutOthers(uid, key)
      return send(res, { ok: true })
    }
    if (method === 'DELETE' && path === '/api/me') {
      rate('reauth:' + uid, 8)
      await auth.remove(token, await readJson())
      live.logoutOthers(uid)
      live.deleted(uid)
      return send(res, { ok: true })
    }
    if (method === 'GET' && path === '/api/me/sessions') {
      return send(res, { sessions: auth.sessions(uid, key) })
    }
    const device = /^\/api\/me\/sessions(?:\/([\w-]{24}))?$/.exec(path)
    if (method === 'DELETE' && device) {
      const revoked = auth.revoke(uid, key, device[1])
      if (revoked) live.logout(uid, revoked)
      else live.logoutOthers(uid, key)
      return send(res, { ok: true })
    }
    if (method === 'POST' && path === '/api/me/email-code') {
      rate('send:' + ip, 15)
      const body = await jsonBody(req)
      const result = await auth.sendCode(body, ip, auth.session(token).user, req.headers['accept-language'])
      res.statusCode = 202
      return send(res, { ...result, delivery: mailMode })
    }
    if (method === 'PATCH' && path === '/api/me') {
      rate('avatar:' + uid, 12)
      const body = await uploading(() => jsonBody(req, profileLimit))
      const { updated, changed } = await auth.update(token, body)
      if (changed) live.profile(updated)
      return send(res, { user: updated })
    }
    auth.requireProfile(user)
    if (path.startsWith('/api/privacy/')) {
      return send(res, await lifecycle.route({ path, method, uid, readJson, live, rate }))
    }
    if (path === '/api/social' || path.startsWith('/api/social/')) {
      const result = await store.social.route({ method, path, uid, readJson, live, rate, searchParams })
      if (result === undefined) missing()
      return send(res, result)
    }
    if (path === '/api/me/feedback') {
      const task = () => bot.feedback(req, uid, ip, () => auth.session(token))
      return send(res, req.method === 'POST' ? await processing(task) : await task())
    }
    if (path === '/api/me/presence') {
      if (method === 'GET') return send(res, store.preferences(uid))
      if (method === 'PATCH') {
        rate('presence:' + uid, 60)
        const preferences = store.preferences(uid, await readJson())
        live.setPreferences(uid, preferences)
        return send(res, preferences)
      }
    }
    if (path === '/api/me/stickers') {
      const library = store.stickers
      if (method === 'GET') return send(res, { stickers: library.list(uid) })
      if (method === 'PATCH') {
        rate('sticker-edit:' + uid, 120)
        const stickers = library.edit(uid, await readJson())
        live.notify(uid, { type: 'stickers' })
        return send(res, { stickers })
      }
      if (method === 'POST') {
        rate('sticker-add:' + uid, 40)
        let result
        if (/^multipart\/form-data/i.test(req.headers['content-type'])) {
          result = await uploading(async () => {
            const form = await multipart(req)
            auth.session(token)
            const upload = await processing(() => convertSticker(form.get('image')))
            auth.session(token)
            return library.add(uid, form.get('name') ?? '', upload, undefined, lifecycle.checkUpload)
          })
        } else {
          const { name, messageId } = await readJson()
          result = library.add(uid, name, undefined, numberId(messageId), lifecycle.checkUpload)
        }
        if (!result.duplicate) live.notify(uid, { type: 'stickers' })
        return send(res, result)
      }
    }
    const sticker = /^\/api\/me\/stickers\/(\d+)$/.exec(path)
    if (sticker && method === 'GET') {
      rate('sticker-read:' + uid, 600)
      const data = store.stickers.binary(uid, numberId(sticker[1]), searchParams.get('size') ?? 'full')
      res.setHeader('Content-Type', 'image/webp')
      res.setHeader('Content-Length', data.length)
      return res.end(data)
    }
    if (method === 'GET' && path === '/api/me/blocks') return send(res, { users: store.blocks(uid) })
    const block = /^\/api\/me\/blocks\/(\d+)$/.exec(path)
    if (block && (method === 'POST' || method === 'DELETE')) {
      rate('blocks:' + uid, 60)
      if (store.block(uid, numberId(block[1]), method === 'POST')) live.blocksChanged(uid)
      return send(res, { ok: true })
    }
    if (path.startsWith('/api/moderation/') || path.endsWith('/report')) {
      const result = await moderation.route({ method, path, uid, readJson, live, rate })
      if (result !== undefined) return send(res, result)
      missing()
    }
    const avatar = /^\/api\/users\/(\d+)\/avatar$/.exec(path)
    if (method === 'GET' && avatar) {
      const target = numberId(avatar[1])
      check(store.visible(uid, target), '头像不存在', 404, 'AVATAR_MISSING')
      const data = auth.avatar(target)
      res.setHeader('Content-Type', 'image/webp')
      res.setHeader('Content-Length', data.length)
      return res.end(data)
    }
    if (method === 'GET' && path === '/api/rooms') {
      const rooms = [room(uid)]
      if (searchParams.get('imV5') === '1') {
        for (const id of store.social.ids(uid)) rooms.push(room(uid, id))
      }
      return send(res, { rooms })
    }
    if (method === 'POST' && (path === '/api/rooms' || path === '/api/join')) {
      throw new HttpError(403, 'PLAZA_ONLY', '仅支持公共广场')
    }

    const match = /^\/api\/rooms\/(\d+)(?:\/(rotate|read|delivered|share|messages|search|members|mentions)(?:\/(\d+)\/(image|voice|file|recall))?)?$/.exec(path)
    if (!match) missing()
    const [, roomValue, action, messageValue, operation] = match
    const id = numberId(roomValue)
    store.requireMember(id, uid)
    if (messageValue) {
      if (action !== 'messages') missing()
      if (operation === 'recall' && method === 'POST') {
        rate('recall:' + uid, 120)
        const { message, changed } = store.recall(id, uid, numberId(messageValue))
        trace(message.clientId, 'T3', received)
        trace(message.clientId, 'T4')
        if (changed) live.broadcast({ type: 'recall', message })
        trace(message.clientId, 'T5')
        return send(res, { message })
      }
      if (method === 'GET' && (operation === 'file' ||
        (operation === 'image' && searchParams.get('size') === 'original'))) {
        rate('file-read:' + uid, 120)
        return largeDownloads(() => {
          const kind = operation === 'file' ? 'file' : 'original'
          const messageId = numberId(messageValue)
          const { version } = store.attachment(id, messageId, uid, kind, true)
          if (notModified(res, uid, kind + ':1:' + version)) return
          const { name, mime, data } = store.attachment(id, messageId, uid, kind)
          const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
          res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encoded)
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
          res.setHeader('Content-Type', operation === 'file' ? 'application/octet-stream' : mime)
          res.setHeader('Content-Length', data.length)
          return pipeline([data], res)
        })
      }
      if (operation === 'voice' && method === 'GET') {
        rate('voice-read:' + uid, 300)
        const { data, mime } = store.voice(id, numberId(messageValue), uid)
        if (notModified(res, uid, data)) return
        res.setHeader('Content-Type', mime)
        res.setHeader('Content-Length', data.length)
        return res.end(data)
      }
      if (operation !== 'image' || method !== 'GET') missing()
      const size = searchParams.get('size') ?? 'thumb'
      rate((size === 'micro' ? 'micro-read:' : 'image-read:') + uid, size === 'micro' ? 500 : 300)
      const messageId = numberId(messageValue)
      const { version } = store.imageInfo(id, messageId, size, uid)
      if (notModified(res, uid, size + ':1:' + version)) return
      const data = size === 'micro' ? await store.micro(id, messageId, uid) : store.image(id, messageId, size, uid)
      if (size === 'micro') auth.session(token)
      res.setHeader('Content-Type', 'image/webp')
      res.setHeader('Content-Length', data.length)
      return res.end(data)
    }
    if (!action && method === 'GET') return send(res, { room: room(uid, id), members: roomMembers(id, uid) })
    if ((!action && method === 'DELETE') || (action === 'rotate' && method === 'POST')) {
      throw new HttpError(403, 'PLAZA_LOCKED', '广场不支持退出、解散或改码')
    }
    if (action === 'members' && method === 'GET') {
      rate('directory:' + uid, 120)
      return send(res, store.directory(id, uid, searchParams, live.state))
    }
    if (action === 'search' && method === 'POST') {
      rate('search:' + uid, 60)
      const body = await jsonBody(req, 96 * 1024)
      auth.session(token)
      store.requireMember(id, uid)
      return send(res, { ...search(store, uid, body, id), micro: true })
    }
    if (action === 'mentions' && method === 'GET') return send(res, store.inbox(id, uid))
    if (action === 'mentions' && method === 'POST') {
      const { messageId } = await readJson()
      store.requireMember(id, uid)
      const changed = store.readMention(id, uid, messageId)
      const inbox = store.inbox(id, uid)
      if (changed) live.notify(uid, { type: 'mentions', roomId: id, ...inbox })
      return send(res, inbox)
    }
    if (action === 'delivered' && method === 'POST') {
      const { messageId } = await readJson()
      live.receipt(id, uid, messageId)
      return send(res, { ok: true })
    }
    if (action === 'share' && method === 'POST') {
      const request = await readJson()
      const source = numberId(request.sourceRoomId)
      const clientId = validateClientId(request.clientId)
      check(source !== id, '请选择另一个会话')
      store.requireMember(id, uid, true)
      store.requireMember(source, uid)
      const prior = store.existing(id, uid, clientId)
      if (prior) return send(res, { message: prior })
      rate('share:' + uid, 30)
      const { body, image, attachment } = store.shareContent(source, uid, numberId(request.messageId))
      const { message } = publish(id, uid, { ...body, clientId }, ip, image, undefined, attachment, true)
      return send(res, { message })
    }
    if (action === 'read' && method === 'POST') {
      const { messageId } = await readJson()
      store.requireMember(id, uid)
      if (store.read(id, uid, messageId)) live.changed(id, uid, Number(messageId))
      return send(res, { ok: true })
    }
    if (action === 'messages' && method === 'GET') {
      if (searchParams.get('q')) rate('search:' + uid, 60)
      const result = store.history(id, searchParams, uid)
      if (searchParams.get('images') === '1') result.micro = true
      return send(res, result, uid)
    }
    if (action === 'messages' && method === 'POST') {
      const small = Number(req.headers['content-length']) <= 4 * 1024 * 1024 + 16384
      const schedule = small ? uploading : largeUploads
      return schedule(async () => {
        const body = await messageBody(req)
        trace(body.clientId, 'T3', received)
        auth.session(token)
        store.requireMember(id, uid)
        let image, voice, attachment
        if (body.image || body.voice || body.file) {
          const prior = store.existing(id, uid, body.clientId)
          if (prior) return send(res, { message: prior })
          if (id === store.plazaId) moderation.checkMuted(uid)
          else store.requireMember(id, uid, true)
          if (body.file) {
            rate('file-write:' + uid, 15)
            attachment = await parseDocument(body.file)
          } else if (body.voice) {
            rate('voice-write:' + uid, 30)
            voice = await processing(() => parseVoice(body.voice))
          } else {
            rate('image-write:' + uid, 15)
            image = await processing(() => convertImage(body.image, body.original))
            attachment = image.original
          }
          auth.session(token)
          store.requireMember(id, uid)
        }
        const { message } = publish(id, uid, body, ip, image, voice, attachment)
        return send(res, { message })
      })
    }
    missing()
  }

  return {
    db: store.db,
    metrics: () => metrics.snapshot(store.plazaId, live.onlineCount()),
    async listen(port = 47831) {
      await bot.initialize()
      server.listen(port, host)
      await once(server, 'listening')
      const address = server.address()
      const hostname = address.family === 'IPv6' ? '[' + address.address + ']' : address.address
      return 'http://' + hostname + ':' + address.port
    },
    close() {
      if (shutdown) return shutdown
      shutdown = (async () => {
        live.close()
        const mailClosed = codes.close()
        if (server.listening) {
          const closed = new Promise(resolve => server.close(resolve))
          // Give regular responses a chance to finish. A browser can also leave a
          // preconnection, partial upload or upgrading socket open during a restart.
          const deadline = setTimeout(() => {
            server.closeAllConnections()
            for (const socket of sockets) socket.destroy()
          }, 1500)
          try { await closed } finally { clearTimeout(deadline) }
        }
        // Wait for work already handed off to the image and password workers before
        // releasing SQLite. A retry is deduplicated by the original client id.
        await Promise.allSettled([mailClosed, ...active])
        store.db.close()
      })()
      return shutdown
    },
  }
}
