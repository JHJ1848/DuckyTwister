import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat, realpath } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { openStore } from './store.js'
import { createAuth } from './auth.js'
import { realtime } from './realtime.js'
import { HttpError, check, numberId, jsonBody, messageBody, convertImage, concurrency, rateLimiter } from './input.js'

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

async function serveWeb(req, res, root, path) {
  if (path === '/') path = '/index.html'
  const mime = types[extname(path)]
  if (!mime || !/^\/[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.includes('/.')) missing()
  const [base, file] = await Promise.all([realpath(root), realpath(resolve(root, '.' + path))]).catch(missing)
  if (!file.startsWith(base + sep)) missing()
  const item = await stat(file).catch(missing)
  if (!item.isFile()) missing()
  res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' https: wss: ws:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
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

function send(res, value) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  const json = JSON.stringify(value)
  // Only compress history. Authentication and invitation responses contain secrets.
  if (value.messages && json.length >= 1024 && acceptsGzip(res.req)) {
    res.setHeader('Content-Encoding', 'gzip')
    return pipeline([json], createGzip({ level: 4 }), res)
  }
  res.end(json)
}

export function createDuckyTwister({
  host = '127.0.0.1', publicOrigin = '', trustProxy = false, registration = 'open', invite = '',
  dataDir = resolve(import.meta.dirname, 'data'), webDir = resolve(import.meta.dirname, '../dist'),
  maxMiB = 2048, sessionMs = 30 * 86400_000,
} = {}) {
  if (!['open', 'closed'].includes(registration)) throw new Error('REGISTRATION 必须是 open 或 closed')
  if (!Number.isSafeInteger(maxMiB) || maxMiB < 1) throw new Error('MAX_DB_MIB 需要是正整数')
  const origin = publicOrigin ? new URL(publicOrigin).origin : ''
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

  const store = openStore(dataDir, maxMiB)
  const auth = createAuth(store, { registration, invite, sessionMs })
  const rate = rateLimiter()
  const uploading = concurrency(8)
  const processing = concurrency(2)
  const active = new Set()
  const sockets = new Set()
  let shutdown
  const server = createServer({ requestTimeout: 45_000, headersTimeout: 15_000 }, (req, res) => {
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
      if (error.errcode === 13) error = new HttpError(507, 'STORAGE_FULL', '服务存储已满，请联系管理员')
      if (!(error instanceof HttpError)) {
        console.error('请求失败', error.code ?? error.name)
        error = new HttpError(500, 'INTERNAL', '服务暂时不可用，请稍后再试')
      }
      res.statusCode = error.status
      send(res, { code: error.code, error: error.message })
    }).finally(() => active.delete(task))
    active.add(task)
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  const live = realtime(server, store, auth, { allowedOrigin, clientIp, rate })
  const room = (id, userId) => store.room(id, userId, live.online)

  async function route(req, res) {
    check(allowedOrigin(req), '请求来源不受支持', 403, 'ORIGIN')
    if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
    const method = req.method
    const { pathname: path, searchParams } = new URL(req.url, 'http://localhost')
    if (!path.startsWith('/api/')) {
      if (method === 'GET' || method === 'HEAD') return serveWeb(req, res, webDir, path)
      missing()
    }
    if (method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      res.setHeader('Access-Control-Max-Age', '600')
      return res.writeHead(204).end()
    }
    if (path === '/api/health' && method === 'GET') {
      const mode = registration === 'closed' ? 'closed' : invite ? 'invite' : 'open'
      return send(res, { ok: true, registration: mode })
    }
    const ip = clientIp(req)
    if (method === 'POST' && ['/api/register', '/api/login'].includes(path)) {
      rate('account:' + ip, 30)
      return send(res, await auth.enter(path === '/api/register', await jsonBody(req)))
    }

    const token = /^Bearer ([\w-]+)$/i.exec(req.headers.authorization)?.[1]
    const { user, key } = auth.session(token)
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
    if (method === 'PATCH' && path === '/api/me') {
      rate('avatar:' + uid, 12)
      const updated = auth.avatar(user, (await readJson()).avatar)
      for (const id of store.roomIds(uid)) live.broadcast(id)
      return send(res, { user: updated })
    }
    if (method === 'GET' && path === '/api/rooms') {
      const rooms = store.roomIds(uid).map(id => room(id, uid))
      rooms.sort((a, b) => (b.lastMessage?.createdAt ?? b.createdAt) - (a.lastMessage?.createdAt ?? a.createdAt))
      return send(res, { rooms })
    }
    if (method === 'POST' && (path === '/api/rooms' || path === '/api/join')) {
      rate('rooms:' + uid, 30)
      const body = await readJson()
      const id = path === '/api/rooms' ? store.createRoom(uid, body) : store.joinRoom(uid, body.code)
      live.broadcast(id)
      return send(res, { room: room(id, uid) })
    }

    const match = /^\/api\/rooms\/(\d+)(?:\/(rotate|read|messages)(?:\/(\d+)\/image)?)?$/.exec(path)
    if (!match) missing()
    const [, roomValue, action, messageValue] = match
    const id = numberId(roomValue)
    store.requireMember(id, uid)
    if (messageValue) {
      if (action !== 'messages' || method !== 'GET') missing()
      rate('image-read:' + uid, 300)
      const data = store.image(id, numberId(messageValue), searchParams.get('size') ?? 'thumb')
      res.setHeader('Content-Type', 'image/webp')
      res.setHeader('Content-Length', data.length)
      return res.end(data)
    }
    if (!action && method === 'GET') {
      const members = store.members(id).map(m => ({ ...m, online: live.online(m.id) }))
      return send(res, { room: room(id, uid), members })
    }
    if (!action && method === 'DELETE') {
      store.leave(id, uid)
      live.broadcast(id)
      live.changed(id, uid)
      return send(res, { ok: true })
    }
    if (action === 'rotate' && method === 'POST') {
      rate('rotate:' + uid, 10)
      store.rotate(id, uid)
      live.broadcast(id)
      return send(res, { room: room(id, uid) })
    }
    if (action === 'read' && method === 'POST') {
      const { messageId } = await readJson()
      store.requireMember(id, uid)
      if (store.read(id, uid, messageId)) live.changed(id, uid, Number(messageId))
      return send(res, { ok: true })
    }
    if (action === 'messages' && method === 'GET') {
      if (searchParams.get('q')) rate('search:' + uid, 60)
      return send(res, store.history(id, searchParams))
    }
    if (action === 'messages' && method === 'POST') {
      rate('post:' + uid, 120)
      return uploading(async () => {
        const body = await messageBody(req)
        function replay() {
          auth.session(token)
          store.requireMember(id, uid)
          return store.existing(id, uid, body.clientId)
        }
        const prior = replay()
        if (prior) return send(res, { message: prior })
        let image
        if (body.image) {
          rate('image-write:' + uid, 15)
          image = await processing(() => convertImage(body.image))
          const concurrent = replay()
          if (concurrent) return send(res, { message: concurrent })
        }
        const message = store.append(id, uid, body, image)
        live.broadcast(id, { type: 'message', message })
        return send(res, { message })
      })
    }
    missing()
  }

  return {
    db: store.db,
    async listen(port = 47831) {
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
        await Promise.allSettled([...active])
        store.db.close()
      })()
      return shutdown
    },
  }
}
