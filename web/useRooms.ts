import { useMemo, useCallback, useEffect, useRef, useState } from 'react'
import type { Client, Incoming, Link, Member, Message, Profile, Room, User } from './model'
import { cache, errorText, uuid } from './model'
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
  const [rooms, setRooms] = useState<Room[]>([])
  const [selected, select] = useState(0)
  const active = rooms.find((r) => r.id === selected)
  const snapshot = useRef<Room[]>([])
  snapshot.current = rooms
  const setRoom = useCallback((fn: (r: Room) => Room) => {
    const id = roomId.current
    setRooms((old) => old.map((r) => (r.id === id ? fn(r) : r)))
  }, [])
  const [cutoffs, setCutoffs] = useState<Record<number, number>>(() =>
    cache.get(client.key + 'local-cutoffs', {}),
  )
  useEffect(() => {
    function clear(e: Event) {
      const id = Number((e as CustomEvent).detail?.id)
      const room = snapshot.current.find((r) => r.id === id)
      if (!room) return
      const updated = { ...cutoffs, [id]: room.lastMessage?.id || cutoffs[id] || 0 }
      client.clearMedia()
      setCutoffs(updated)
      cache.set(client.key + 'local-cutoffs', updated)
      notice('已清除本机记录')
    }
    window.addEventListener('ducky-clear-local', clear)
    return () => window.removeEventListener('ducky-clear-local', clear)
  }, [client, cutoffs, notice])
  const [cloud, setCloud] = useState<{ roomId: number; messageId: number }[]>([])
  const [typing, setTyping] = useState<User[]>([])
  const deadlines = useRef(new Map<number, number>())
  const resetTyping = useCallback(() => {
    deadlines.current.clear()
    setTyping([])
  }, [])
  useEffect(() => {
    const saved = (e: Event) => {
      const data = (e as CustomEvent).detail
      if (data.client === client && Array.isArray(data.saved)) setCloud(data.saved)
    }
    window.addEventListener('ducky-saved', saved)
    return () => window.removeEventListener('ducky-saved', saved)
  }, [client])
  const [members, setMembers] = useState<Member[]>()
  const [me, setUser] = useState(client.user)
  const [handshake, negotiated] = useState(0)
  const [directoryIssue, setDirectoryIssue] = useState('')
  const directoryError = useCallback((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'DIRECTORY_UNAVAILABLE')
      setDirectoryIssue(error.message)
  }, [])
  const [status, setStatus] = useState<'connecting' | 'up' | 'down'>('connecting')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, bump] = useState(0)
  const rewrites = useRef(0)
  const revalidate = useRef(0)
  const [local, setSaved] = useState(() => savedKeys(client.key + 'saved'))
  const savedRef = useRef(local)
  const saved = useMemo(
    () => [
      ...new Set([
        ...(active?.isPlaza ? local : []),
        ...cloud.filter((r) => r.roomId === selected).map((r) => r.messageId),
      ]),
    ],
    [local, cloud, selected, active?.isPlaza],
  )
  const [recalled, setRecalled] = useState<ReadonlySet<number>>(new Set())
  const [profiles, setProfiles] = useState<ReadonlyMap<number, User>>(new Map())
  const listeners = useRef(new Set<(e: Incoming) => void>())
  const link = useRef<Link | undefined>(undefined)
  const roomId = useRef(0),
    alive = useRef(true),
    ask = useRef(0),
    roster = useRef(0),
    reads = useRef(new Map<number, number>())
  const removeSaved = useCallback(
    (ids: number[]) => {
      setCloud((old) =>
        old.some((r) => ids.includes(r.messageId)) ? old.filter((r) => !ids.includes(r.messageId)) : old,
      )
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
      if (!alive.current) return
      if (message.expired && !message.recalled) {
        for (const fn of listeners.current) fn({ type: 'recall', message })
        if (roomId.current === message.roomId) bump(++rewrites.current)
        return
      }
      if (!message.recalled) return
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
      setRoom((prev) =>
        prev
          ? {
              ...prev,
              onlineCount: data.room?.onlineCount ?? data.members.filter((m) => m.online !== false).length,
            }
          : prev,
      )
    } catch {
      if (seq === roster.current && alive.current) setMembers(undefined)
    }
  }, [client])
  const activate = useCallback(
    (id: number, initialMembers?: Member[]) => {
      if (roomId.current !== id) {
        ++roster.current
        setMembers(undefined)
        resetTyping()
        if (roomId.current) link.current?.typing(roomId.current, false)
        roomId.current = id
        select(id)
      }
      link.current?.focus(id)
      if (initialMembers) setMembers(initialMembers)
      else void reloadMembers()
    },
    [reloadMembers, resetTyping],
  )
  const intent = useRef(0)
  const refresh = useCallback(async () => {
    const seq = ++ask.current
    try {
      const atStart = snapshot.current
      // Legacy plaza responses omit floor. Treat that as the same public history
      // boundary, without relaxing revocation for private rooms or groups.
      const data = (await client.rooms()).map((room) =>
        room.isPlaza && room.floor == null ? { ...room, floor: 0 } : room,
      )
      if (!alive.current || seq !== ask.current) return
      const plaza = data.find((r) => r.isPlaza)
      if (!plaza) throw Error('广场暂时不可用')
      const previous = snapshot.current
      const before = previous.find((r) => r.id === roomId.current)
      const target = data.find((r) => r.id === roomId.current && !r.hidden) ?? plaza
      const grants = cache.get<Record<string, number>>(client.key + 'grants', {})
      const next = Object.fromEntries(data.filter((r) => !r.isPlaza).map((r) => [r.id, r.floor ?? 0]))
      const revoked = new Set<number>()
      if (client.imV5) {
        for (const [id, floor] of Object.entries(grants))
          if (next[Number(id)] !== floor) revoked.add(Number(id))
        if (JSON.stringify(grants) !== JSON.stringify(next)) cache.set(client.key + 'grants', next)
      }
      for (const r of previous) if (!data.some((n) => n.id === r.id && n.floor === r.floor)) revoked.add(r.id)
      for (const rid of revoked) {
        const r = { id: rid }
        cache.remove(client.key + 'recent-searches:' + rid)
        reads.current.delete(rid)
        client.clearMedia()
        cache.remove(client.key + 'draft:' + r.id)
        cache.remove(client.key + 'outbox:' + r.id)
        window.dispatchEvent(new CustomEvent('ducky-revoke', { detail: { client, id: r.id } }))
        if (before?.id === r.id) bump(++rewrites.current)
      }
      setRooms((old) =>
        data.map((r) => {
          const x = old.find((i) => i.id === r.id && i.floor === r.floor)
          const seen = Math.max(reads.current.get(r.id) || 0, r.readThrough || 0)
          const newer =
            x?.lastMessage &&
            x.lastMessage.id > (r.lastMessage?.id || 0) &&
            x.lastMessage.id > (atStart.find((a) => a.id === r.id)?.lastMessage?.id || 0)
          return {
            ...r,
            peerReadThrough: Math.max(x?.peerReadThrough || 0, r.peerReadThrough || 0),
            peerDeliveredThrough: Math.max(x?.peerDeliveredThrough || 0, r.peerDeliveredThrough || 0),
            ...(newer
              ? { lastMessage: x.lastMessage, unread: x.unread }
              : !r.lastMessage || r.lastMessage.id <= seen
                ? { unread: 0 }
                : {}),
          }
        }),
      )
      if (target.id !== roomId.current || !before) activate(target.id)
      else void reloadMembers()
      setError('')
      return data
    } catch (e) {
      if (seq === ask.current && alive.current) setError(errorText(e))
    } finally {
      if (seq === ask.current && alive.current) setLoading(false)
    }
  }, [client, activate, reloadMembers])
  const openCreatedGroup = useCallback(
    async (id: number, stillHere: () => boolean) => {
      const n = ++intent.current
      const { room, members } = await client.info(id)
      if (!alive.current || n !== intent.current || !stillHere()) return false
      if (room?.id !== id || room.kind !== 'group') throw Error('会话不可用')
      // The social event refreshes the directory separately. Don't block on a full list or fetch members twice.
      setRooms((old) => (old.some((r) => r.id === id) ? old : [room, ...old]))
      activate(id, members)
      return true
    },
    [client, activate],
  )
  const switchRoom = useCallback(
    async (id: number) => {
      const n = ++intent.current
      let target = snapshot.current.find((r) => r.id === id)
      if (!target) target = (await refresh())?.find((r) => r.id === id)
      if (n !== intent.current || !alive.current) return
      if (!target) return notice('会话不可用')
      try {
        if (target.hidden)
          await client.social('/social', {
            action: 'room',
            roomId: id,
            hidden: false,
            version: target.version,
            clientId: uuid(),
          })
        if (n !== intent.current || !alive.current) return
        activate(id)
        if (target.hidden) void refresh()
      } catch (e) {
        notice(errorText(e))
        void refresh()
      }
    },
    [client, activate, refresh, notice],
  )
  const applyRead = useCallback((id: number, last: number) => {
    reads.current.set(id, Math.max(last, reads.current.get(id) || 0))
    setRooms((old) =>
      old.map((r) =>
        r.id === id && r.unread && (!r.lastMessage || r.lastMessage.id <= last) ? { ...r, unread: 0 } : r,
      ),
    )
  }, [])
  const delivered = useCallback(
    (m: Message) => {
      if (m.recalled) return rememberRecall(m)
      if (!alive.current) return
      setRooms((old) =>
        old.map((r) =>
          r.id === m.roomId && (r.lastMessage?.id || 0) < m.id
            ? {
                ...r,
                lastMessage: m,
                unread:
                  r.unread + (m.user.id === client.user.id || m.id <= (reads.current.get(r.id) || 0) ? 0 : 1),
              }
            : r,
        ),
      )
      if (m.roomId === roomId.current && deadlines.current.delete(m.user.id))
        setTyping((old) => old.filter((u) => u.id !== m.user.id))
      if (
        m.user.id !== client.user.id &&
        snapshot.current.some((r) => r.id === m.roomId && r.kind === 'direct')
      )
        link.current?.delivered(m.roomId, m.id)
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
    resetTyping()
    setProfiles(new Map())
    setRooms((prev) => prev.map((r) => ({ ...r, lastMessage: null, onlineCount: 0, unread: 0 })))
    bump(++rewrites.current)
    void refresh()
  }, [refresh])
  useEffect(() => {
    const id = active?.id
    if (!active?.isPlaza || !id || !savedRef.current.length) return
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
      infoTimer = 0
    const typingTimer = window.setInterval(() => {
      if (!deadlines.current.size) return
      let removed = false
      for (const [id, until] of deadlines.current)
        if (until < Date.now()) {
          deadlines.current.delete(id)
          removed = true
        }
      if (removed) setTyping((old) => old.filter((u) => deadlines.current.has(u.id)))
    }, 500)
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
          resetTyping()
          ++roster.current
          break
        case 'ready':
          negotiated((n) => n + 1)
          setDirectoryIssue('')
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
        case 'social':
          reload()
          break
        case 'receipt':
          if (event.userId !== client.user.id)
            setRooms((old) =>
              old.map((r) =>
                r.id === event.roomId
                  ? {
                      ...r,
                      peerReadThrough: Math.max(r.peerReadThrough || 0, event.readThrough || 0),
                      peerDeliveredThrough: Math.max(r.peerDeliveredThrough || 0, event.deliveredThrough || 0),
                    }
                  : r,
              ),
            )
          break
        case 'rooms':
          if (event.readThrough) applyRead(event.roomId, event.readThrough)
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
          if (event.roomId !== roomId.current) {
            scheduleRoster()
            break
          }
          ++roster.current
          setRoom((r) => (r ? { ...r, onlineCount: event.onlineCount } : r))
          scheduleRoster()
          break
        case 'typing':
          if (event.roomId !== roomId.current || event.user.id === client.user.id) return
          if (event.active === false) {
            deadlines.current.delete(event.user.id)
            setTyping((old) => old.filter((u) => u.id !== event.user.id))
          } else {
            deadlines.current.set(event.user.id, Date.now() + 4200)
            setTyping((old) => (old.some((u) => u.id === event.user.id) ? old : [...old, event.user]))
          }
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
      clearInterval(typingTimer)
      clearTimeout(infoTimer)
      link.current?.disconnect()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [client, exit, delivered, refresh, applyRead, reloadMembers, rememberRecall, updated, invalidate, notice])
  const mark = useCallback(
    async (id: number, last: number) => {
      await client.read(id, last)
      applyRead(id, last)
    },
    [client, applyRead],
  )
  function bookmark(m: Message) {
    if (m.recalled || recalled.has(m.id)) return
    const ids = savedRef.current
    if (client.imV5) {
      const add = !saved.includes(m.id)
      void client
        .social('/social', { action: 'save', roomId: m.roomId, messageId: m.id, saved: add, clientId: uuid() })
        .then(() => {
          if (!alive.current) return
          if (add)
            setCloud((old) =>
              old.some((r) => r.messageId === m.id) ? old : [{ roomId: m.roomId, messageId: m.id }, ...old],
            )
          else removeSaved([m.id])
          notice(add ? '已收藏' : '已取消收藏')
        })
        .catch((e) => notice(errorText(e)))
      return
    }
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
    rooms: useMemo(
      () =>
        rooms.map((r) =>
          r.lastMessage && r.lastMessage.id <= (cutoffs[r.id] || 0) ? { ...r, lastMessage: null } : r,
        ),
      [rooms, cutoffs],
    ),
    switchRoom,
    openCreatedGroup,
    localCutoff: cutoffs[selected] || 0,
    members,
    status,
    handshake,
    directoryIssue,
    directoryError,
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
