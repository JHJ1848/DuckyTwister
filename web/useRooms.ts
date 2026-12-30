import { useCallback, useEffect, useRef, useState } from 'react'
import type { Client, Incoming, Link, Member, Message, Profile, Room, User } from './model'
import { cache, errorText } from './model'
import { play } from './sounds'

function savedKeys(key: string) {
  // 0.2 stored complete snapshots, including quotes. Keep references only.
  const old = cache.get<(number | Message)[]>(key, [])
  if (!Array.isArray(old)) return []
  const ids = old
    .map((item) => (typeof item === 'number' ? item : item?.id))
    .filter((id) => Number.isSafeInteger(id) && id > 0)
  if (old.some((item) => typeof item !== 'number')) cache.set(key, ids)
  return ids
}
export function useRooms(client: Client, exit: () => void, notice: (s: string) => void) {
  const [active, setRoom] = useState<Room>()
  const [members, setMembers] = useState<Member[]>()
  const [me, setUser] = useState(client.user)
  const [status, setStatus] = useState<'connecting' | 'up' | 'down'>('connecting')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, bump] = useState(0)
  const rewrites = useRef(0)
  const revalidate = useRef(0)
  const [saved, setSaved] = useState(() => savedKeys(client.key + 'saved'))
  const savedRef = useRef(saved)
  const [typing, setTyping] = useState('')
  const [recalled, setRecalled] = useState<ReadonlySet<number>>(new Set())
  const [profiles, setProfiles] = useState<ReadonlyMap<number, User>>(new Map())
  const listeners = useRef(new Set<(e: Incoming) => void>())
  const link = useRef<Link | undefined>(undefined)
  const roomId = useRef(0),
    alive = useRef(true),
    ask = useRef(0),
    roster = useRef(0),
    readThrough = useRef(0)
  const removeSaved = useCallback(
    (ids: number[]) => {
      const next = savedRef.current.filter((id) => !ids.includes(id))
      if (next.length === savedRef.current.length) return
      savedRef.current = next
      setSaved(next)
      cache.set(client.key + 'saved', next)
    },
    [client],
  )
  const rememberRecall = useCallback(
    (message: Message) => {
      if (!message.recalled || !alive.current) return
      setRecalled((prev) => (prev.has(message.id) ? prev : new Set(prev).add(message.id)))
      removeSaved([message.id])
      setRoom((r) => {
        if (!r) return r
        const last = r.lastMessage
        if (last?.id === message.id) return { ...r, lastMessage: message }
        if (last?.replyTo?.id === message.id) return { ...r, lastMessage: { ...last, replyTo: null } }
        return r
      })
      for (const fn of listeners.current) fn({ type: 'recall', message })
    },
    [removeSaved],
  )
  const reloadMembers = useCallback(async () => {
    const id = roomId.current
    if (!id) return
    const seq = ++roster.current
    try {
      const data = await client.info(id)
      if (seq !== roster.current || !alive.current) return
      setMembers(data.members)
      setRoom((prev) => (prev ? { ...prev, onlineCount: data.members.length } : prev))
    } catch {
      if (seq === roster.current && alive.current) setMembers(undefined)
    }
  }, [client])
  const refresh = useCallback(async () => {
    const seq = ++ask.current
    try {
      const plaza = (await client.rooms()).find((r) => r.isPlaza)
      if (!alive.current || seq !== ask.current) return
      if (!plaza) throw Error('广场暂时不可用')
      roomId.current = plaza.id
      setRoom((old) => {
        const last = old?.lastMessage
        if (last && last.id > (plaza.lastMessage?.id || 0))
          return { ...plaza, lastMessage: last, unread: old!.unread }
        return !plaza.lastMessage || plaza.lastMessage.id <= readThrough.current
          ? { ...plaza, unread: 0 }
          : plaza
      })
      setError('')
      void reloadMembers()
    } catch (e) {
      if (seq === ask.current && alive.current) setError(errorText(e))
    } finally {
      if (seq === ask.current && alive.current) setLoading(false)
    }
  }, [client, reloadMembers])
  const applyRead = useCallback((last: number) => {
    readThrough.current = Math.max(last, readThrough.current)
    setRoom((r) => (r?.unread && (!r.lastMessage || r.lastMessage.id <= last) ? { ...r, unread: 0 } : r))
  }, [])
  const delivered = useCallback(
    (m: Message) => {
      if (m.recalled) {
        rememberRecall(m)
        return
      }
      setRoom((r) =>
        !r || r.id !== m.roomId || (r.lastMessage?.id || 0) >= m.id
          ? r
          : {
              ...r,
              lastMessage: m,
              unread: r.unread + (m.user.id === client.user.id || m.id <= readThrough.current ? 0 : 1),
            },
      )
      setTyping('')
    },
    [client, rememberRecall],
  )
  const updated = useCallback(
    (user: User) => {
      if (!alive.current) return
      setProfiles((prev) => new Map(prev).set(user.id, user))
      setMembers((old) => old?.map((m) => (m.id === user.id ? { ...m, ...user } : m)))
      if (user.id === client.user.id) {
        client.user = { ...client.user, ...user }
        setUser(client.user)
      }
    },
    [client],
  )
  const invalidate = useCallback(() => {
    if (!alive.current) return
    ++roster.current
    ++ask.current
    clearTimeout(revalidate.current)
    setMembers(undefined)
    setTyping('')
    setProfiles(new Map())
    setRoom((r) => (r ? { ...r, lastMessage: null, onlineCount: 0, unread: 0 } : r))
    bump(++rewrites.current)
    void refresh()
  }, [refresh])
  useEffect(() => {
    const id = active?.id
    if (!id || !savedRef.current.length) return
    // Resolve references with the viewer's current permissions, including
    // recalls and blocks that took place while this device was disconnected.
    let live = true
    revalidate.current = window.setTimeout(async () => {
      const ids = savedRef.current
      for (let i = 0; live && i < ids.length; i += 100) {
        const batch = ids.slice(i, i + 100)
        try {
          const page = await client.history(id, { ids: batch.join(',') })
          if (!live) return
          const visible = new Set(page.messages.filter((m) => !m.recalled).map((m) => m.id))
          removeSaved(batch.filter((key) => !visible.has(key)))
        } catch {
          // A temporary service error does not mean the saved item was removed.
          return
        }
      }
    }, 350)
    return () => {
      live = false
      clearTimeout(revalidate.current)
    }
  }, [client, active?.id, revision, removeSaved])
  const block = useCallback(
    async (userId: number, blocked: boolean) => {
      const epoch = rewrites.current
      await client.block(userId, blocked)
      if (epoch === rewrites.current) invalidate()
      notice(blocked ? '已屏蔽，可在设置中解除' : '已解除屏蔽')
    },
    [client, invalidate, notice],
  )
  useEffect(() => {
    alive.current = true
    let ready = false,
      timer = 0,
      typingTimer = 0,
      infoTimer = 0
    const scheduleRoster = () => {
      if (!infoTimer)
        infoTimer = window.setTimeout(() => {
          infoTimer = 0
          void reloadMembers()
        }, 140)
    }
    const reload = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), 190)
    }
    const receive = (event: Incoming) => {
      if (!alive.current) return
      switch (event.type) {
        case 'expired':
          exit()
          return
        case 'down':
          setStatus('down')
          setMembers(undefined)
          setTyping('')
          ++roster.current
          break
        case 'ready':
          setStatus('up')
          if (ready) {
            invalidate()
            void client
              .me()
              .then(updated)
              .catch(() => {})
          } else void refresh()
          ready = true
          break
        case 'accountDeleted':
        case 'blocks':
          invalidate()
          break
        case 'mute':
          updated({ ...client.user, mutedUntil: event.mutedUntil })
          if (!event.mutedUntil) notice('禁言已解除')
          break
        case 'rooms':
          if (event.readThrough) applyRead(event.readThrough)
          else reload()
          break
        case 'message':
          delivered(event.message)
          break
        case 'recall':
          rememberRecall(event.message)
          reload()
          return
        case 'profile':
          updated(event.user)
          ++roster.current
          scheduleRoster()
          break
        case 'presence':
          ++roster.current
          setRoom((r) => (r ? { ...r, onlineCount: event.onlineCount } : r))
          scheduleRoster()
          break
        case 'typing':
          setTyping(event.user.name)
          clearTimeout(typingTimer)
          typingTimer = window.setTimeout(() => setTyping(''), 3500)
          break
      }
      for (const listener of listeners.current) listener(event)
    }
    link.current = client.connect(receive)
    if (!roomId.current) void refresh()
    const visible = () => {
      if (!document.hidden) {
        reload()
        for (const fn of listeners.current) fn({ type: 'ready' })
      }
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive.current = false
      clearTimeout(timer)
      clearTimeout(typingTimer)
      clearTimeout(infoTimer)
      link.current?.disconnect()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [client, exit, delivered, refresh, applyRead, reloadMembers, rememberRecall, updated, invalidate, notice])
  const mark = useCallback(
    async (id: number, last: number) => {
      await client.read(id, last)
      applyRead(last)
    },
    [client, applyRead],
  )
  function bookmark(m: Message) {
    if (m.recalled || recalled.has(m.id)) return
    const ids = savedRef.current
    const had = ids.includes(m.id)
    const next = had ? ids.filter((id) => id !== m.id) : [m.id, ...ids]
    if (!cache.set(client.key + 'saved', next)) return notice('本机可用空间不足')
    savedRef.current = next
    setSaved(next)
    notice(had ? '已取消收藏' : '已收藏')
  }
  async function profile(data: Profile) {
    updated(await client.profile(data))
  }
  async function recall(m: Message) {
    const removed = await client.recall(m)
    rememberRecall(removed)
    play('recalled')
  }
  return {
    me,
    active,
    members,
    status,
    revision,
    error,
    loading,
    typing,
    saved,
    client,
    link,
    listeners,
    bookmark,
    block,
    refresh,
    delivered,
    mark,
    profile,
    notice,
    recall,
    recalled,
    profiles,
    reloadMembers,
    removeSaved,
  }
}
export type Rooms = ReturnType<typeof useRooms>
