import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Client, Incoming, Link, Message, Room, User } from './model'
import { cache, errorText, params } from './model'

type Notifier = (text: string) => void
const thin = () => window.matchMedia('(max-width: 759px)').matches
function order(room: Room) {
  return room.lastMessage?.createdAt || room.createdAt
}

export function useRooms(client: Client, exit: () => void, notice: Notifier) {
  const [rooms, setRooms] = useState<Room[]>([])
  const [me, setUser] = useState<User>(client.user)
  const [activeId, setActive] = useState(0)
  const [status, setStatus] = useState<'connecting' | 'up' | 'down'>('connecting')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, bump] = useState(0)
  const [pins, setPins] = useState<number[]>(() => (client.demo ? [1] : cache.get(client.key + 'pins', [])))
  const [saved, setSaved] = useState<Message[]>(() => (client.demo ? [] : cache.get(client.key + 'saved', [])))
  const [typing, setTyping] = useState<Record<number, { name: string; until: number }>>({})
  const listeners = useRef(new Set<(e: Incoming) => void>())
  const link = useRef<Link | undefined>(undefined)
  const readThrough = useRef(new Map<number, number>())
  const ask = useRef(0),
    first = useRef(true),
    current = useRef(0),
    alive = useRef(true)
  const sorted = useMemo(
    () =>
      [...rooms].sort(
        (a, b) =>
          Number(pins.includes(b.id)) - Number(pins.includes(a.id)) || order(b) - order(a) || b.id - a.id,
      ),
    [rooms, pins],
  )
  const active = rooms.find((r) => r.id === activeId)
  const select = useCallback(
    (id: number) => {
      current.current = id
      setActive(id)
      if (id && !client.demo) cache.set(client.key + 'current', id)
    },
    [client],
  )

  const refresh = useCallback(async () => {
    const seq = ++ask.current
    try {
      const fresh = await client.rooms()
      if (seq !== ask.current || !alive.current) return
      setError('')
      // A room snapshot can arrive after a newer socket message or a read receipt.
      setRooms((old) =>
        fresh.map((room) => {
          const cached = old.find((r) => r.id === room.id)
          if (cached?.lastMessage && cached.lastMessage.id > (room.lastMessage?.id || 0)) {
            return { ...room, lastMessage: cached.lastMessage, unread: cached.unread }
          }
          return room.lastMessage && room.lastMessage.id <= (readThrough.current.get(room.id) || 0)
            ? { ...room, unread: 0 }
            : room
        }),
      )
      const ids = new Set(fresh.map((r) => r.id))
      if (!client.demo) {
        setSaved((prev) => {
          const next = prev.filter((m) => ids.has(m.roomId))
          if (next.length !== prev.length) cache.set(client.key + 'saved', next)
          return next.length === prev.length ? prev : next
        })
      }
      const lastId = cache.get(client.key + 'current', 0)
      if (current.current && !ids.has(current.current)) select(0)
      const example = first.current && client.demo && params.get('preview') !== 'list'
      if (!current.current && fresh.length && (!thin() || example)) {
        select(client.demo && ids.has(1) ? 1 : ids.has(lastId) ? lastId : fresh[0].id)
      }
      first.current = false
      bump((r) => r + 1)
    } catch (e) {
      if (seq === ask.current) setError(errorText(e))
    } finally {
      if (seq === ask.current) setLoading(false)
    }
  }, [client, select])

  const applyRead = useCallback((id: number, last: number) => {
    if (last <= (readThrough.current.get(id) || 0)) return
    readThrough.current.set(id, last)
    setRooms((rows) =>
      rows.map((r) =>
        r.id === id && r.unread && (!r.lastMessage || r.lastMessage.id <= last) ? { ...r, unread: 0 } : r,
      ),
    )
  }, [])

  const delivered = useCallback(
    (m: Message) => {
      setRooms((rows) =>
        rows.map((r) =>
          r.id !== m.roomId || (r.lastMessage && r.lastMessage.id >= m.id)
            ? r
            : {
                ...r,
                lastMessage: m,
                unread: r.unread + (m.user.id === client.user.id ? 0 : 1),
              },
        ),
      )
      setTyping((prev) => {
        if (!prev[m.roomId]) return prev
        const copy = { ...prev }
        delete copy[m.roomId]
        return copy
      })
    },
    [client],
  )
  useEffect(() => {
    alive.current = true
    let timer = 0
    const reload = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), 160)
    }
    let ready = false
    function updateUser() {
      client
        .me()
        .then((user) => {
          if (!alive.current) return
          client.user = user
          setUser(user)
        })
        .catch(() => {})
    }
    const receive = (event: Incoming) => {
      if (!alive.current) return
      switch (event.type) {
        case 'expired':
          exit()
          return
        case 'down':
          setStatus('down')
          break
        case 'ready':
          setStatus('up')
          if (ready || !client.demo) reload()
          ready = true
          updateUser()
          break
        case 'rooms':
          if (event.readThrough) applyRead(event.roomId, event.readThrough)
          else reload()
          break
        case 'message':
          delivered(event.message)
          break
        case 'typing':
          setTyping((prev) => ({
            ...prev,
            [event.roomId]: { name: event.user.name, until: Date.now() + 3800 },
          }))
          break
      }
      for (const listener of listeners.current) listener(event)
    }
    link.current = client.connect(receive)
    void refresh()
    const visible = () => {
      if (!document.hidden) {
        reload()
        for (const fn of listeners.current) fn({ type: 'ready' })
      }
    }
    const resize = () => {
      if (!thin() && !current.current) reload()
    }
    const query = matchMedia('(max-width: 759px)')
    document.addEventListener('visibilitychange', visible)
    query.addEventListener('change', resize)
    return () => {
      alive.current = false
      clearTimeout(timer)
      link.current?.disconnect()
      document.removeEventListener('visibilitychange', visible)
      query.removeEventListener('change', resize)
    }
  }, [client, exit, delivered, refresh, applyRead])

  useEffect(() => {
    const items = Object.entries(typing)
    if (!items.length) return
    const firstExpiry = Math.min(...items.map(([, t]) => t.until))
    const id = window.setTimeout(
      () =>
        setTyping((prev) => Object.fromEntries(Object.entries(prev).filter(([, t]) => t.until > Date.now()))),
      Math.max(0, firstExpiry - Date.now() + 25),
    )
    return () => clearTimeout(id)
  }, [typing])
  const mark = useCallback(
    async (id: number, last: number) => {
      await client.read(id, last)
      applyRead(id, last)
    },
    [client, applyRead],
  )

  function pin(room: Room) {
    const next = pins.includes(room.id) ? pins.filter((id) => id !== room.id) : [...pins, room.id]
    if (!client.demo) cache.set(client.key + 'pins', next)
    setPins(next)
  }
  function bookmark(m: Message) {
    const had = saved.some((s) => s.id === m.id)
    const next = had ? saved.filter((s) => s.id !== m.id) : [m, ...saved]
    if (!client.demo && !cache.set(client.key + 'saved', next)) return notice('本机可用空间不足')
    setSaved(next)
    notice(had ? '已取消收藏' : '已收藏到本机')
  }
  function open(room: Room) {
    setRooms((prev) => [room, ...prev.filter((r) => r.id !== room.id)])
    select(room.id)
    void refresh()
  }
  async function profile(avatar: number) {
    const user = await client.profile(avatar)
    client.user = user
    setUser(user)
    if (!client.demo) {
      const session = cache.get<Record<string, unknown> | null>('session', null)
      if (session) cache.set('session', { ...session, user })
    }
    await refresh()
  }
  return {
    rooms: sorted,
    me,
    active,
    status,
    revision,
    error,
    loading,
    typing,
    pins,
    saved,
    client,
    link,
    listeners,
    select,
    pin,
    bookmark,
    open,
    refresh,
    delivered,
    mark,
    profile,
    notice,
  }
}
export type Rooms = ReturnType<typeof useRooms>
