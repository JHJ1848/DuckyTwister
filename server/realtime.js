import { WebSocketServer, WebSocket } from 'ws'
import { numberId } from './input.js'

export function realtime(server, store, auth, { allowedOrigin, clientIp, rate }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false })
  const sockets = new Map()
  let stopping = false
  const online = userId => sockets.has(userId)

  function deliver(userId, encoded) {
    for (const ws of sockets.get(userId) ?? []) {
      if (ws.readyState !== WebSocket.OPEN) continue
      if (ws.auth.expires <= Date.now()) ws.close(4401)
      else if (ws.bufferedAmount > 512 * 1024) ws.terminate()
      else ws.send(encoded)
    }
  }
  function broadcast(roomId, event = { type: 'rooms', roomId }, except) {
    const encoded = JSON.stringify(event)
    for (const { id } of store.members(roomId)) if (id !== except) deliver(id, encoded)
  }
  function presence(userId) {
    for (const roomId of store.roomIds(userId)) broadcast(roomId, undefined, userId)
  }
  function changed(roomId, userId, readThrough) {
    deliver(userId, JSON.stringify({ type: 'rooms', roomId, readThrough }))
  }
  function logout(userId, key) {
    for (const ws of sockets.get(userId) ?? []) if (ws.auth.key === key) ws.close(4401)
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (stopping || req.url !== '/ws' || !allowedOrigin(req) || wss.clients.size >= 512) {
      return socket.destroy()
    }
    try { rate('connect:' + clientIp(req), 90) } catch { return socket.destroy() }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws))
  })

  wss.on('connection', ws => {
    ws.alive = true
    ws.on('pong', () => { ws.alive = true })
    ws.on('error', () => ws.terminate())
    const timeout = setTimeout(() => ws.close(4401), 7000)
    ws.on('close', () => {
      clearTimeout(timeout)
      if (!ws.auth) return
      const id = ws.auth.user.id
      const set = sockets.get(id)
      set.delete(ws)
      if (!set.size) {
        sockets.delete(id)
        if (!stopping) presence(id)
      }
    })
    ws.on('message', (data, binary) => {
      if (stopping || ws.readyState !== WebSocket.OPEN) return
      if (binary) return ws.close(1003)
      try {
        const frame = JSON.parse(data.toString())
        if (!ws.auth) {
          if (frame.type !== 'auth') return ws.close(4401)
          const session = auth.session(frame.token)
          const id = session.user.id
          const first = !online(id)
          if (first) sockets.set(id, new Set())
          if (sockets.get(id).size >= 12) return ws.close(4429)
          clearTimeout(timeout)
          ws.auth = session
          sockets.get(id).add(ws)
          ws.send('{"type":"ready"}')
          if (first) presence(id)
          return
        }
        if (ws.auth.expires <= Date.now()) return ws.close(4401)
        const { id } = ws.auth.user
        rate('events:' + id, 120)
        if (frame.type !== 'typing') return
        const roomId = numberId(frame.roomId)
        if (Date.now() - (ws.lastTyping ?? 0) < 1000) return
        ws.lastTyping = Date.now()
        store.requireMember(roomId, id)
        const user = store.sql('SELECT id, name, avatar FROM users WHERE id = ?').get(id)
        broadcast(roomId, { type: 'typing', roomId, user }, id)
      } catch (error) {
        if (!ws.auth) ws.close(4401)
        else if (error.status !== 403) ws.close(1008)
      }
    })
  })

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate()
      else if (ws.auth?.expires <= Date.now()) ws.close(4401)
      else {
        ws.alive = false
        ws.ping()
      }
    }
  }, 25_000)
  heartbeat.unref()

  function close() {
    stopping = true
    clearInterval(heartbeat)
    for (const ws of wss.clients) ws.terminate()
    wss.close()
  }
  return { online, broadcast, changed, logout, close }
}
