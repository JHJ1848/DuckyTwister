import { WebSocketServer, WebSocket } from 'ws'
import { publicUser } from './store.js'
import { numberId, publicError } from './input.js'

export function realtime(server, store, auth, { allowedOrigin, clientIp, rate, moderation, postText }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false })
  const sockets = new Map()
  let stopping = false
  let plazaTimer
  const online = userId => sockets.has(userId)
  // Only connected accounts occupy the block cache. The usual unfiltered
  // broadcast can still encode the event once for the entire plaza.
  const filters = new Map()
  function refreshBlocks(id) {
    if (!online(id)) return
    const blocked = store.blockedIds(id)
    if (blocked.size) filters.set(id, blocked)
    else filters.delete(id)
  }
  // Socket ownership is independent of published status and notification settings.
  const profiles = new Map()
  const preferences = new Map()
  const roster = new Map()
  const grace = new Map()
  let cachedMembers
  function onlineCount(id) {
    if (id === undefined) return roster.size
    const blocked = filters.get(id) ?? (!online(id) && store.blockedIds(id))
    let count = roster.size
    if (blocked) for (const target of blocked) if (roster.has(target)) count--
    return count
  }
  function state(id) {
    const entry = roster.get(id)
    if (!entry) return { online: false, status: 'offline' }
    return { online: true, status: entry.status ?? 'online', dnd: !!entry.dnd }
  }
  function members(id) {
    cachedMembers ??= [...roster.values()].sort((a, b) => a.id - b.id)
    const blocked = filters.get(id) ?? (!online(id) && store.blockedIds(id))
    return blocked ? cachedMembers.filter(u => !blocked.has(u.id)) : cachedMembers
  }
  function refresh(id) {
    const current = roster.get(id)
    const prefs = preferences.get(id)
    if (!prefs || prefs.status === 'invisible') {
      if (roster.delete(id) && !stopping) presence()
      return
    }
    const profile = profiles.get(id)
    let status = prefs.status
    if (status === 'online') {
      const now = Date.now()
      const active = [...sockets.get(id)].some(ws => ws.activeUntil > now)
      if (!active) status = 'away'
    }
    if (current && (current.status ?? 'online') === status && !!current.dnd === prefs.dnd &&
      current.name === profile.name && current.avatar === profile.avatar && current.avatarVersion === profile.avatarVersion) return
    roster.set(id, { ...profile, online: true, ...(status !== 'online' && { status }), ...(prefs.dnd && { dnd: true }) })
    presence()
  }
  function activity(ws, away) {
    const wasActive = ws.activeUntil > Date.now()
    ws.activeUntil = away ? 0 : Date.now() + 300_000
    if (wasActive === away) refresh(ws.auth.user.id)
  }
  function setPreferences(id, value) {
    if (online(id)) {
      preferences.set(id, value)
      refresh(id)
      notify(id, { type: 'myPresence', ...value })
    } else clearGrace(id)
  }
  function profile(account) {
    const user = publicUser(account)
    if (online(user.id)) {
      profiles.set(user.id, user)
      refresh(user.id)
    } else clearGrace(user.id)
    broadcast({ type: 'profile', user })
  }
  function clearGrace(id) {
    const pending = grace.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    grace.delete(id)
    if (!online(id)) refresh(id)
  }
  function detach(ws, transient = false) {
    clearTimeout(ws.timer)
    if (!ws.auth) return
    const id = ws.auth.user.id
    const set = sockets.get(id)
    if (!set?.delete(ws)) return
    if (set.size) return refresh(id)
    sockets.delete(id)
    profiles.delete(id)
    filters.delete(id)
    preferences.delete(id)
    // Only smooth unexpected network breaks. Never retain an expired session,
    // accept deliveries to a dead socket, or delay an explicit sign-out.
    const delay = Math.min(3000, ws.auth.expires - Date.now())
    if (transient && !stopping && delay > 0 && roster.has(id)) {
      const timer = setTimeout(() => clearGrace(id), delay)
      timer.unref()
      grace.set(id, { timer, key: ws.auth.key })
    } else refresh(id)
  }
  function terminate(ws, transient = false) {
    detach(ws, transient)
    ws.terminate()
  }
  function revoke(ws) {
    detach(ws)
    ws.close(4401)
  }
  function scheduleExpiry(ws) {
    const remaining = ws.auth.expires - Date.now()
    if (remaining <= 0) return revoke(ws)
    // Session lifetimes can exceed the maximum Node.js timer delay.
    ws.timer = setTimeout(() => scheduleExpiry(ws), Math.min(remaining, 2 ** 31 - 1))
    ws.timer.unref()
  }

  // Aggregate writes from the same event-loop turn. Keep each message as a
  // separate, ordered WS frame without changing the client protocol.
  const buffered = new Set()
  function flush() {
    for (const socket of buffered) socket.uncork()
    buffered.clear()
  }
  function deliver(userId, encoded) {
    for (const ws of sockets.get(userId) ?? []) {
      if (ws.readyState !== WebSocket.OPEN) continue
      if (ws.auth.expires <= Date.now()) revoke(ws)
      else if (ws.bufferedAmount > 512 * 1024) terminate(ws)
      else {
        if (!buffered.has(ws.transport)) {
          if (!buffered.size) setImmediate(flush)
          ws.transport.cork()
          buffered.add(ws.transport)
        }
        ws.send(encoded)
      }
    }
  }
  function broadcast(event, except) {
    const encoded = JSON.stringify(event)
    const author = event.user?.id ?? event.message?.user.id
    const quoted = event.message?.replyTo?.user.id
    let redacted
    for (const id of sockets.keys()) {
      if (id === except) continue
      const blocked = filters.get(id)
      if (!blocked) deliver(id, encoded)
      else if (blocked.has(author)) continue
      else if (blocked.has(quoted)) {
        redacted ??= JSON.stringify({ ...event, message: { ...event.message, replyTo: null } })
        deliver(id, redacted)
      } else if (event.type === 'presence') {
        notify(id, { ...event, onlineCount: onlineCount(id) })
      } else deliver(id, encoded)
    }
  }
  function presence() {
    // Invalidate immediately, then coalesce changes. A swap of two users still
    // needs an event even when the final count is unchanged.
    cachedMembers = undefined
    plazaTimer ??= setTimeout(() => {
      plazaTimer = undefined
      broadcast({ type: 'presence', roomId: store.plazaId, onlineCount: roster.size })
    }, 250)
  }
  function changed(roomId, userId, readThrough) {
    deliver(userId, JSON.stringify({ type: 'rooms', roomId, readThrough }))
  }
  function notify(id, event) {
    if (online(id)) deliver(id, JSON.stringify(event))
  }
  function blocksChanged(id) {
    refreshBlocks(id)
    notify(id, { type: 'blocks' })
    notify(id, { type: 'presence', roomId: store.plazaId, onlineCount: onlineCount(id) })
  }
  function deleted(id) {
    for (const [viewer, blocked] of filters) {
      if (blocked.has(id)) blocksChanged(viewer)
    }
    broadcast({ type: 'accountDeleted', userId: id })
  }
  function logoutOthers(id, keepKey) {
    if (grace.get(id)?.key !== keepKey) clearGrace(id)
    for (const ws of sockets.get(id) ?? []) if (ws.auth.key !== keepKey) revoke(ws)
  }
  function logout(userId, key) {
    if (grace.get(userId)?.key === key) clearGrace(userId)
    for (const ws of sockets.get(userId) ?? []) if (ws.auth.key === key) revoke(ws)
  }

  function handlePost(ws, frame, received) {
    if (ws.bufferedAmount > 512 * 1024) return terminate(ws)
    let admitted = false
    try {
      rate('requests:' + ws.auth.user.id, 600)
      admitted = true
      const { message, replay } = postText(ws.auth.textToken, frame, received)
      // New messages already reach this socket through the broadcast.
      if (replay) ws.send(JSON.stringify({ type: 'message', message }))
    } catch (error) {
      const { status, code, message, retryAfter } = publicError(error)
      const clientId = typeof frame.clientId === 'string' && frame.clientId.length <= 36 ? frame.clientId : null
      ws.send(JSON.stringify({ type: 'postError', clientId, status, code, error: message, retryAfter }))
      if (status === 401) revoke(ws)
      // Keep normal posting limits recoverable, close only on request floods.
      else if (!admitted) ws.close(4429)
    }
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (stopping || req.url !== '/ws' || !allowedOrigin(req) || wss.clients.size >= 512) {
      return socket.destroy()
    }
    try { rate('connect:' + clientIp(req), 90) } catch { return socket.destroy() }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.transport = socket
      wss.emit('connection', ws)
    })
  })

  wss.on('connection', ws => {
    ws.alive = true
    ws.on('pong', () => { ws.alive = true })
    ws.on('error', () => terminate(ws, true))
    ws.timer = setTimeout(() => ws.close(4401), 7000)
    ws.on('close', code => detach(ws, code === 1006))
    ws.on('message', (data, binary) => {
      if (stopping || ws.readyState !== WebSocket.OPEN) return
      const received = process.listenerCount('duckyTrace') ? performance.timeOrigin + performance.now() : undefined
      if (binary) return ws.close(1003)
      if (!ws.auth?.textToken && data.length > 2048) return ws.close(1009)
      try {
        const frame = JSON.parse(data.toString())
        if (!ws.auth) {
          if (frame.type !== 'auth') return ws.close(4401)
          const session = auth.session(frame.token)
          auth.requireProfile(session.user)
          const id = session.user.id
          store.requireMember(store.plazaId, id)
          const first = !online(id)
          if (first) {
            const prefs = store.preferences(id)
            sockets.set(id, new Set())
            clearGrace(id)
            preferences.set(id, prefs)
            profiles.set(id, publicUser(session.user))
            refreshBlocks(id)
          }
          if (sockets.get(id).size >= 12) return ws.close(4429)
          clearTimeout(ws.timer)
          ws.auth = { user: { id }, key: session.key, expires: session.expires }
          ws.activeUntil = Date.now() + 300_000
          sockets.get(id).add(ws)
          scheduleExpiry(ws)
          if (ws.readyState !== WebSocket.OPEN) return
          if (frame.textV1 === true) ws.auth.textToken = frame.token
          ws.send(ws.auth.textToken ? '{"type":"ready","textV1":true,"imV2":true,"imV3":true}' : '{"type":"ready"}')
          refresh(id)
          return
        }
        if (ws.auth.expires <= Date.now()) return revoke(ws)
        const { id } = ws.auth.user
        if (frame.type === 'post' && ws.auth.textToken) {
          activity(ws, false)
          return handlePost(ws, frame, received)
        }
        if (frame.type === 'activity' && typeof frame.away === 'boolean') {
          rate('activity:' + id, 120)
          return activity(ws, frame.away)
        }
        rate('events:' + id, 120)
        if (frame.type !== 'typing') return
        const roomId = numberId(frame.roomId)
        if (Date.now() - (ws.lastTyping ?? 0) < 1000) return
        ws.lastTyping = Date.now()
        activity(ws, false)
        if (!roster.has(id)) return
        moderation.checkMuted(id)
        if (roomId === store.plazaId) broadcast({ type: 'typing', roomId, user: profiles.get(id) }, id)
      } catch (error) {
        if (!ws.auth) ws.close(error.status === 403 ? 4403 : 4401)
        else if (error.status !== 403) ws.close(1008)
      }
    })
  })

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) terminate(ws)
      else if (ws.auth?.expires <= Date.now()) revoke(ws)
      else {
        ws.alive = false
        ws.ping()
      }
    }
    for (const id of sockets.keys()) refresh(id)
  }, 25_000)
  heartbeat.unref()

  function close() {
    stopping = true
    clearInterval(heartbeat)
    clearTimeout(plazaTimer)
    for (const id of grace.keys()) clearGrace(id)
    for (const ws of wss.clients) ws.terminate()
    wss.close()
  }
  return { state, setPreferences, onlineCount, members, profile, broadcast, changed, logout, logoutOthers, notify, blocksChanged, deleted, close }
}
