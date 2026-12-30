import { WebSocketServer, WebSocket } from 'ws'
import { publicUser } from './store.js'
import { numberId, publicError, check } from './input.js'

export function realtime(server, store, auth, { allowedOrigin, clientIp, rate, moderation, postText, bot, compat }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false })
  const sockets = new Map()
  // Workers never join the chat broadcast map. Wakeups contain no chat data.
  const workers = new Set()
  function pending() {
    for (const ws of workers) {
      if (ws.readyState !== WebSocket.OPEN) continue
      if (ws.bufferedAmount > 65536) ws.terminate()
      else ws.send('{"type":"botPending"}')
    }
  }
  function worker(ws, token) {
    if (!bot.authorize(token) || workers.size >= 4) return ws.close(4401)
    clearTimeout(ws.timer)
    workers.add(ws)
    ws.send('{"type":"botReady"}')
    if (workers.size === 1) {
      roster.set(bot.identity.id, { ...bot.identity, online: true })
      presence(bot.identity.id)
    }
    ws.once('close', () => {
      workers.delete(ws)
      if (!workers.size && roster.delete(bot.identity.id) && !stopping) presence(bot.identity.id)
    })
  }
  let stopping = false
  let plazaTimer
  const changedUsers = new Set()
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
      if (roster.delete(id) && !stopping) presence(id)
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
    presence(id)
  }
  function activity(ws, away) {
    const wasActive = ws.activeUntil > Date.now()
    ws.activeUntil = away ? 0 : Date.now() + 300_000
    if (wasActive === away) refresh(ws.auth.user.id)
  }
  function setPreferences(id, value) {
    if (online(id)) {
      preferences.set(id, value)
      if (value.status === 'invisible') for (const ws of sockets.get(id)) stopTyping(ws)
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
    stopTyping(ws)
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
  function deliver(userId, encoded, upgraded = false) {
    for (const ws of sockets.get(userId) ?? []) {
      if (ws.rejecting || ws.readyState !== WebSocket.OPEN || (upgraded && !ws.multi)) continue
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
    const quoted = event.message?.replyTo
    const roomId = event.message?.roomId ?? event.roomId
    const scoped = roomId !== undefined && roomId !== store.plazaId
    let redacted
    function sendTo(id, floor = 0) {
      if (id === except || !online(id) || event.message?.id <= floor) return
      const blocked = filters.get(id)
      if (blocked?.has(author)) return
      if (quoted && (blocked?.has(quoted.user.id) || quoted.id <= floor)) {
        redacted ??= JSON.stringify({ ...event, message: { ...event.message, replyTo: null } })
        deliver(id, redacted, scoped)
      } else if (event.type === 'presence' && blocked) {
        notify(id, { ...event, onlineCount: onlineCount(id) })
      } else deliver(id, encoded, scoped || event.type === 'receipt' || event.active === false)
    }
    // Re-resolve membership at delivery time, including for recalls and typing.
    // A connection is never a lasting grant to a private room.
    if (scoped) {
      for (const { userId, floor } of store.social.audience(roomId)) sendTo(userId, floor)
    } else for (const id of sockets.keys()) sendTo(id)
  }

  function receipt(roomId, userId, messageId) {
    if (store.delivered(roomId, userId, messageId)) {
      broadcast({ type: 'receipt', roomId, userId, ...store.receipts(roomId, userId) })
    }
  }
  function stopTyping(ws) {
    const roomId = ws.typingRoom
    if (!roomId) return
    clearTimeout(ws.typingTimer)
    ws.typingRoom = undefined
    if (stopping) return
    const id = ws.auth.user.id
    for (const other of sockets.get(id) ?? []) if (other.typingRoom === roomId) return
    const user = profiles.get(id)
    if (user) broadcast({ type: 'typing', roomId, user, active: false }, id)
  }
  function typing(ws, roomId) {
    const id = ws.auth.user.id
    if (ws.typingRoom && ws.typingRoom !== roomId) stopTyping(ws)
    if (!roster.has(id)) return
    if (ws.typingRoom === roomId && Date.now() - ws.lastTyping < 1800) return
    store.requireMember(roomId, id, true)
    if (roomId === store.plazaId) moderation.checkMuted(id)
    ws.lastTyping = Date.now()
    ws.typingRoom = roomId
    clearTimeout(ws.typingTimer)
    ws.typingTimer = setTimeout(() => stopTyping(ws), 4500)
    ws.typingTimer.unref()
    broadcast({ type: 'typing', roomId, user: profiles.get(id) }, id)
  }
  function audience(roomId, viewerId) {
    const blocked = filters.get(viewerId) ?? (online(viewerId) ? undefined : store.blockedIds(viewerId))
    const rows = store.social.audience(roomId).filter(row => !blocked?.has(row.userId))
    return { memberCount: rows.length, onlineCount: rows.filter(row => roster.has(row.userId)).length }
  }
  function presence(id) {
    if (stopping) return
    changedUsers.add(id)
    // Invalidate immediately, then coalesce changes. A swap of two users still
    // needs an event even when the final count is unchanged.
    cachedMembers = undefined
    plazaTimer ??= setTimeout(() => {
      plazaTimer = undefined
      broadcast({ type: 'presence', roomId: store.plazaId, onlineCount: roster.size })
      const rooms = new Set()
      for (const userId of changedUsers) for (const roomId of store.social.ids(userId)) rooms.add(roomId)
      changedUsers.clear()
      for (const roomId of rooms) {
        const users = store.social.audience(roomId).map(row => row.userId)
        const present = users.filter(id => roster.has(id))
        for (const id of users) {
          if (!online(id)) continue
          const blocked = filters.get(id)
          const onlineCount = blocked ? present.filter(uid => !blocked.has(uid)).length : present.length
          notify(id, { type: 'presence', roomId, onlineCount })
        }
      }
    }, 250)
  }
  function changed(roomId, userId, readThrough) {
    notify(userId, { type: 'rooms', roomId, readThrough })
    if (roomId !== store.plazaId && store.social.access(roomId, userId).kind === 'direct') {
      broadcast({ type: 'receipt', roomId, userId, ...store.receipts(roomId, userId) })
    }
  }
  function notify(id, event) {
    if (!online(id)) return
    const privateRoom = event.roomId !== undefined && event.roomId !== store.plazaId
    if (event.type === 'social') {
      for (const ws of sockets.get(id)) {
        if (!ws.typingRoom || ws.typingRoom === store.plazaId) continue
        try { store.social.access(ws.typingRoom, id, true) } catch { stopTyping(ws) }
      }
    }
    deliver(id, JSON.stringify(event), privateRoom || event.type === 'social')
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
      check(ws.multi || Number(frame.roomId) === store.plazaId, '请升级客户端以使用此会话', 403, 'PLAZA_ONLY')
      if (ws.typingRoom === frame.roomId) stopTyping(ws)
      const { message, replay } = postText(ws.auth.textToken, frame, received, ws.ip)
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

  function checkClient(ws, changed = false) {
    if (ws.rejecting || ws.readyState !== WebSocket.OPEN) return false
    const result = compat.decide(ws.client)
    if (result.status === 'compatible') {
      if (changed && ws.auth && !ws.client.issue) ws.send(JSON.stringify({ type: 'upgrade', ...result }))
      return true
    }
    ws.rejecting = true
    clearTimeout(ws.timer)
    void compat.resolve(ws.client, result).then(reply => {
      if (ws.readyState !== WebSocket.OPEN) return
      ws.send(JSON.stringify({ type: 'upgrade', ...reply }))
      ws.close(4406)
    }).catch(() => ws.close(4406))
    return false
  }
  const stopWatching = compat.watch(() => {
    for (const ws of wss.clients) if (ws.auth) checkClient(ws, true)
  })

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (stopping || req.url.split('?')[0] !== '/ws' || !allowedOrigin(req) || wss.clients.size >= 512) {
      return socket.destroy()
    }
    try { rate('connect:' + clientIp(req), 90) } catch { return socket.destroy() }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.transport = socket
      ws.ip = clientIp(req)
      const params = new URLSearchParams(req.url.slice(4))
      ws.client = params.getAll('client').length > 1 || params.getAll('instance').length > 1
        ? { issue: 'invalid' }
        : compat.identity(params.get('client') ?? req.headers['x-ducky-client'],
          params.get('instance') ?? req.headers['x-ducky-instance'], ws.ip)
      wss.emit('connection', ws)
    })
  })

  wss.on('connection', ws => {
    ws.alive = true
    ws.on('pong', () => { ws.alive = true })
    ws.on('error', () => terminate(ws, true))
    ws.timer = setTimeout(() => ws.close(4401), 7000)
    ws.on('close', code => detach(ws, code === 1006))
    compat.refresh()
    // An unversioned bot authenticates on its first frame with an independent credential.
    if ((!bot.enabled || ws.client.issue !== 'missing') && !checkClient(ws)) return
    ws.on('message', (data, binary) => {
      if (stopping || ws.rejecting || ws.readyState !== WebSocket.OPEN) return
      const received = process.listenerCount('duckyTrace') ? performance.timeOrigin + performance.now() : undefined
      if (workers.has(ws)) return ws.close(1008)
      if (binary) return ws.close(1003)
      if (!ws.auth?.textToken && data.length > 2048) return ws.close(1009)
      try {
        const frame = JSON.parse(data.toString())
        if (!ws.auth && frame.type === 'botAuth') return worker(ws, frame.token)
        compat.refresh()
        if (!checkClient(ws)) return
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
          ws.multi = frame.imV5 === true
          ws.send(ws.auth.textToken ? JSON.stringify({
            type: 'ready', textV1: true, imV2: true, imV3: true, imV4: true, ...(ws.multi && { imV5: true }), ...(bot.enabled && { bot: true }),
          }) : '{"type":"ready"}')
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
        if (frame.type === 'delivered' && ws.multi) {
          rate('receipts:' + id, 600)
          try { receipt(numberId(frame.roomId), id, frame.messageId) } catch (error) {
            // A stale receipt can race a room removal or a recall.
            if (![400, 403, 404].includes(error.status)) throw error
          }
          return
        }
        rate('events:' + id, 120)
        if (frame.type === 'focus' && ws.multi) {
          if (ws.typingRoom !== frame.roomId) stopTyping(ws)
          return
        }
        if (frame.type !== 'typing') return
        const roomId = numberId(frame.roomId)
        if (!ws.multi && roomId !== store.plazaId) return
        if (frame.active === false) {
          if (ws.typingRoom === roomId) stopTyping(ws)
          return
        }
        activity(ws, false)
        typing(ws, roomId)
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
    stopWatching()
    clearInterval(heartbeat)
    clearTimeout(plazaTimer)
    for (const id of grace.keys()) clearGrace(id)
    for (const ws of wss.clients) ws.terminate()
    wss.close()
  }
  return { pending, receipt, audience, state, setPreferences, onlineCount, members, profile, broadcast, changed, logout, logoutOthers, notify, blocksChanged, deleted, close }
}
