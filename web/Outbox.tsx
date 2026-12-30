import { snapshot, usePolicy } from './compat'
import { readMedia, removeMedia, saveMedia, trackPendingWrite } from './pendingMedia'
import { BirdSticker, StickerThumb } from './Sticker'
import { VoicePlayer, voiceTrace } from './Voice'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Clock3, CircleAlert } from 'lucide-react'
import { cache, optimize, bytes, errorText, time, type Post, type Message } from './model'
import { Avatar, useObjectURL } from './ui'
import { RequestError } from './remote'
import { play } from './sounds'
import type { Rooms } from './useRooms'

type Entry = Post & {
  resumeAfterUpgrade?: boolean
  at: number
  error?: string
  retryAt?: number
  missing?: boolean
  media?: boolean
  stored?: boolean
  loading?: boolean
}
type Channel = {
  items: Entry[]
  running: Set<boolean>
  restoring?: Promise<void>
  writing?: Promise<void>
  ready: Map<string, Promise<{ payload: Post; stored: boolean; issue?: unknown }>>
  revoked: boolean
  render?: (items: Entry[]) => void
  progress?: (p: { id: string; percent: number }) => void
}
const channels = new WeakMap<Rooms['client'], Map<number, Channel>>()
export function releaseQueue(client: Rooms['client'], id?: number) {
  // Revocation covers queues never opened during this session, too.
  void removeMedia(client.key, id).catch(() => {})
  const map = channels.get(client)
  if (!map) return
  for (const [key, q] of map)
    if (!id || id === key) {
      q.revoked = true
      q.items = []
      q.ready.clear()
      map.delete(key)
    }
}
const limit = 32
const mediaPost = (x: Post & { media?: boolean }) => !!(x.media || x.file || x.voice || x.source || x.document)
function restore(key: string): Entry[] {
  const saved = cache.get<Entry[]>(key, [])
  if (!Array.isArray(saved)) return []
  return saved
    .slice(0, limit)
    .filter(
      (x) =>
        x &&
        typeof x.text === 'string' &&
        typeof x.clientId === 'string' &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x.clientId) &&
        Number.isFinite(x.at),
    )
    .map(
      ({
        clientId,
        text,
        at,
        missing,
        mentions,
        stickerId,
        officialSticker,
        resumeAfterUpgrade,
        media,
        replyTo,
        retryAt,
      }) => {
        if (replyTo && (!Number.isSafeInteger(replyTo.id) || replyTo.id <= 0)) missing = true
        return {
          resumeAfterUpgrade: resumeAfterUpgrade === true && !missing,
          clientId,
          text,
          at,
          mentions,
          stickerId,
          officialSticker,
          replyTo: replyTo && !missing ? { id: replyTo.id } : undefined,
          retryAt: Number.isFinite(retryAt) ? retryAt : undefined,
          media: !!media && !missing,
          loading: !!media && !missing,
          missing: !!missing,
          error: missing ? '附件或引用已失效，请重新选择' : '尚未确认送达',
        }
      },
    )
}

export function useOutbox(chat: Rooms, messages: Message[]) {
  const { client, active, listeners, delivered, notice } = chat
  const room = active!.id
  const policy = usePolicy()
  const key = client.key + 'outbox:' + room
  const [channel] = useState(() => {
    let map = channels.get(client)
    if (!map) {
      map = new Map()
      channels.set(client, map)
    }
    let q = map.get(room)
    if (!q) {
      const cached = restore(key)
      if (active?.isPlaza && !cached.length) cached.push(...restore(client.key + 'outbox'))
      q = { items: cached, ready: new Map(), running: new Set<boolean>(), revoked: false }
      map.set(room, q)
    }
    return q
  })
  const [items, render] = useState(channel.items)
  const [upload, setUpload] = useState<{ id: string; percent: number }>()

  const sent = useMemo(
    () =>
      new Set(messages.filter((m) => m.roomId === room && m.user.id === client.user.id).map((m) => m.clientId)),
    [messages, client, room],
  )
  function save(next: Entry[]) {
    if (channel.revoked) return false
    const previous = channel.items
    channel.items = next
    channel.render?.(next)
    for (const old of previous) {
      if (!mediaPost(old) || next.some((x) => x.clientId === old.clientId)) continue
      channel.ready.delete(old.clientId)
      void removeMedia(client.key, room, old.clientId).catch(() => {})
    }
    if (!next.length) cache.remove(key)
    else if (
      !cache.set(
        key,
        next.map((x) => ({
          text: x.text,
          at: x.at,
          clientId: x.clientId,
          mentions: x.mentions,
          stickerId: x.stickerId,
          officialSticker: x.officialSticker,
          replyTo: x.replyTo && { id: x.replyTo.id },
          retryAt: x.retryAt,
          media: mediaPost(x),
          missing: x.missing && !x.media,
          // A restart can interrupt the request before the 426 response arrives.
          resumeAfterUpgrade: !x.error || x.resumeAfterUpgrade === true,
        })),
      )
    ) {
      // Keep the previous journal intact if the new snapshot exceeds quota.
      notice('本机空间不足，未确认消息只保留到本次关闭')
      return false
    }
    return true
  }
  async function hydrate() {
    for (const item of channel.items.filter((x) => x.loading)) {
      if (channel.revoked || !channel.items.includes(item)) continue
      let patch: Partial<Entry>
      try {
        patch = { ...(await readMedia(client.key, room, item.clientId)), stored: true }
      } catch {
        patch = { missing: true, error: '附件或引用已失效，请重新选择' }
      }
      if (channel.revoked || !channel.items.includes(item)) continue
      channel.items = channel.items.map((x) => (x === item ? { ...x, ...patch, loading: false } : x))
      channel.render?.(channel.items)
    }
  }
  // Store queued attachments independently of network progress. Compress one image
  // at a time and preserve its exact upload bytes for retries.
  function prepare(item: Entry, journaled: boolean) {
    const active = () => !channel.revoked && channel.items.some((x) => x.clientId === item.clientId)
    const job = (channel.writing ?? Promise.resolve())
      .then(async () => {
        let payload: Post = item
        if (active() && item.source && !item.source.original) {
          const file = await optimize(item.source.file, item.source.compact)
          payload = { ...item, source: undefined, file }
        }
        const stored =
          active() && journaled && (await saveMedia(client.key, room, payload, active).catch(() => false))
        if (!stored && active() && !cache.isPrivate(client.key)) notice('附件仅保留到本次关闭，请勿退出应用')
        return { payload, stored }
      })
      .catch((issue: unknown) => ({ payload: item, stored: false, issue }))
    channel.ready.set(item.clientId, job)
    channel.writing = job.then(() => {})
    trackPendingWrite(channel.writing)
  }
  function discard(id: string) {
    save(channel.items.filter((x) => x.clientId !== id))
  }
  function publish(m: Message) {
    if (channel.revoked || m.roomId !== room || m.user.id !== client.user.id) return
    delivered(m)
    if (!m.recalled) for (const fn of listeners.current) fn({ type: 'message', message: m })
  }
  // Preserve order inside each lane without stalling text behind uploads.
  async function pump(media: boolean) {
    if (channel.running.has(media) || channel.revoked) return
    channel.running.add(media)
    try {
      while (!channel.revoked) {
        const item = channel.items.find((x) => !x.error && mediaPost(x) === media)
        if (!item) break
        let stored = item.stored
        try {
          let payload: Post = item
          if (media) {
            const ready = await channel.ready.get(item.clientId)
            if (channel.revoked || !channel.items.includes(item)) continue
            if (ready) {
              stored = ready.stored
              if (ready.issue) {
                channel.ready.delete(item.clientId)
                throw ready.issue
              }
              payload = ready.payload
            }
          }
          if (item.voice) voiceTrace('upload', 'STARTED')
          if (media) channel.progress?.({ id: item.clientId, percent: 0 })
          const m = await client.post(room, payload, (percent) => {
            if (!channel.revoked && channel.items.includes(item))
              channel.progress?.({ id: item.clientId, percent })
          })
          if (channel.revoked) return
          if (channel.items.includes(item)) {
            if (m.roomId !== room || m.user.id !== client.user.id || m.clientId !== item.clientId)
              throw new Error('消息回执不匹配，请确认后重试')
            publish(m)
            discard(item.clientId)
          }
          if (item.voice) voiceTrace('upload', 'ACKNOWLEDGED')
          if (!m.recalled) play('sent')
        } catch (e) {
          if (channel.revoked) return
          if (item.voice)
            voiceTrace('upload', e instanceof RequestError && e.status ? 'HTTP_' + e.status : 'OFFLINE')
          const error =
            e instanceof RequestError && (!e.status || e.status >= 500) ? '尚未确认送达' : errorText(e)
          const retryAt =
            e instanceof RequestError && e.retryAfter ? Date.now() + 1000 * e.retryAfter : undefined
          const resumeAfterUpgrade = ['blocked', 'required'].includes(snapshot().status)
          save(
            channel.items.map((x) => (x === item ? { ...x, error, retryAt, resumeAfterUpgrade, stored } : x)),
          )
        }
      }
    } finally {
      channel.running.delete(media)
    }
  }
  function enqueue(post: Post) {
    return enqueueBatch([post])
  }
  function enqueueBatch(posts: Post[]) {
    if (channel.revoked || channels.get(client)?.get(room) !== channel) {
      notice('会话已变更，未发送。请重新打开会话后再试')
      return false
    }
    const queue = channel.items
    if (
      !posts.length ||
      posts.length > 9 ||
      queue.length + posts.length > limit ||
      (posts.some(mediaPost) && queue.filter(mediaPost).length + posts.filter(mediaPost).length > 18)
    ) {
      notice('待发送的消息较多，请先处理聊天区中的未送达消息')
      return false
    }
    const incoming = posts.map((post) => ({ ...post, at: Date.now() }))
    const journaled = save([...queue, ...incoming])
    for (const item of incoming) if (mediaPost(item)) prepare(item, journaled)
    void pump(false)
    void pump(true)
    return true
  }
  async function reconcile(item: Entry, manual: boolean, cancelled: () => boolean) {
    if (channel.revoked || !channel.items.includes(item) || item.loading || !item.error) return
    const id = item.clientId
    const page = await client.history(room, { clientId: id })
    if (cancelled() || channel.revoked || !channel.items.includes(item)) return
    const confirmed = page.messages.find(
      (m) => m.roomId === room && m.user.id === client.user.id && m.clientId === id,
    )
    if (confirmed) {
      discard(id)
      publish(confirmed)
      return
    }
    if ((!manual && !item.resumeAfterUpgrade) || item.missing || (item.retryAt || 0) > Date.now()) return
    // Replay only after checking the original id in this account and room.
    const next = { ...item, error: undefined, retryAt: undefined, resumeAfterUpgrade: false }
    const journaled = save(channel.items.map((x) => (x === item ? next : x)))
    if (mediaPost(next) && !item.stored && !channel.ready.has(id)) prepare(next, journaled)
    void pump(mediaPost(next))
  }
  async function retry(id: string) {
    const item = channel.items.find((x) => x.clientId === id)
    if (!item || item.missing) return
    try {
      await reconcile(item, true, () => false)
    } catch {
      if (!channel.revoked) notice('尚未确认送达')
    }
  }
  useLayoutEffect(() => {
    channel.render = render
    channel.progress = setUpload
    channel.restoring ??= hydrate()
    render(channel.items)
    if (active?.isPlaza && channel.items.length && cache.get(client.key + 'outbox', null)) {
      if (save(channel.items)) cache.remove(client.key + 'outbox')
    }
    return () => {
      channel.render = undefined
      channel.progress = undefined
    }
  }, [])
  useLayoutEffect(() => {
    if (!items.length) return
    const remaining = channel.items.filter((x) => !sent.has(x.clientId))
    if (remaining.length !== channel.items.length) save(remaining)
  }, [messages])
  useEffect(() => {
    if (chat.status !== 'up' || policy.status !== 'compatible') return
    let cancelled = false
    const verify = async () => {
      await channel.restoring
      for (const x of channel.items.filter((x) => x.error)) {
        if (cancelled || channel.revoked || document.hidden) return
        try {
          await reconcile(x, false, () => cancelled)
        } catch {
          break
        }
      }
    }
    void verify()
    document.addEventListener('visibilitychange', verify)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', verify)
    }
  }, [chat.status, chat.revision, client, room, policy.status])
  return { enqueueBatch, upload, items: items.filter((x) => !sent.has(x.clientId)), enqueue, retry, discard }
}

export function Outgoing({
  percent,
  item,
  chat,
  retry,
  discard,
  follow,
}: {
  percent?: number
  item: Entry
  chat: Rooms
  retry: (id: string) => void
  discard: (id: string) => void
  follow: boolean
}) {
  const src = useObjectURL(item.source?.file ?? item.file?.file)
  const [now, tick] = useState(Date.now)
  const wait = Math.max(0, Math.ceil(((item.retryAt || 0) - now) / 1000))
  useEffect(() => {
    if (!item.retryAt) return
    const timer = setInterval(() => {
      tick(Date.now())
      if (Date.now() >= item.retryAt!) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [item.retryAt])
  return (
    <article
      className={'message mine outgoing' + (follow ? ' follow' : '')}
      aria-label={item.error ? '发送未确认' : '发送中'}
    >
      {!follow && (
        <span className="message-face">
          <Avatar user={chat.me} size={38} />
        </span>
      )}
      <div className="content">
        {!follow && (
          <div className="meta">
            <time>{time(item.at)}</time>
          </div>
        )}
        <div className="message-line">
          {!item.error && <Clock3 size={14} aria-label="发送中" className="delivery-clock" />}
          <div className="payload">
            {item.replyTo && <span className="quoted">回复消息</span>}
            {item.officialSticker && <BirdSticker id={item.officialSticker} />}
            {item.stickerId && <StickerThumb client={chat.client} id={item.stickerId} />}
            {item.document && (
              <div className="bubble">
                {item.document.name} · {bytes(item.document.size)}
              </div>
            )}
            {item.voice && (
              <VoicePlayer
                client={chat.client}
                message={{
                  ...item,
                  document: undefined,
                  id: 0,
                  user: chat.me,
                  roomId: chat.active!.id,
                  image: null,
                  replyTo: null,
                  createdAt: item.at,
                }}
              />
            )}
            {src && (
              <img
                className="outgoing-preview"
                src={src}
                alt="待确认图片"
                width={item.file?.info.width}
                height={item.file?.info.height}
              />
            )}
            {item.text && (
              <div className="bubble" dir="auto">
                {item.text}
              </div>
            )}
          </div>
        </div>
        {mediaPost(item) && !item.error && (
          <small className="upload-label" role="status">
            {percent === undefined ? '等待发送' : percent === 100 ? '等待确认' : '上传中 ' + percent + '%'}
          </small>
        )}
        {item.loading && <small role="status">正在恢复附件…</small>}
        {item.error && !item.loading && (
          <div role="alert" className="post-error">
            <CircleAlert size={14} />
            {item.error}
            {item.voice && (
              <small>
                {item.stored
                  ? '录音已保存在本机，重启后可重试，退出账号后清除'
                  : '录音只保留到退出账号或关闭应用，重启后需重录'}
              </small>
            )}
            {!item.missing && (
              <button disabled={!!wait} onClick={() => retry(item.clientId)}>
                {wait ? wait + ' 秒后重试' : '重新发送'}
              </button>
            )}
            <button onClick={() => discard(item.clientId)}>移除</button>
          </div>
        )}
      </div>
    </article>
  )
}
