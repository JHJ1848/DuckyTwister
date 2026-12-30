import { snapshot } from './compat'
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
}
type Channel = {
  items: Entry[]
  running: Set<boolean>
  revoked: boolean
  render?: (items: Entry[]) => void
  progress?: (p: { id: string; percent: number }) => void
}
const channels = new WeakMap<Rooms['client'], Map<number, Channel>>()
export function releaseQueue(client: Rooms['client'], id?: number) {
  const map = channels.get(client)
  if (!map) return
  for (const [key, q] of map)
    if (!id || id === key) {
      q.revoked = true
      q.items = []
      map.delete(key)
    }
}
const limit = 32
const mediaPost = (x: Post) => !!(x.file || x.voice || x.source || x.document)
function restore(key: string) {
  const saved = cache.get<Entry[]>(key, [])
  if (!Array.isArray(saved)) return []
  return saved
    .slice(0, limit)
    .filter(
      (x) =>
        x &&
        typeof x.text === 'string' &&
        typeof x.clientId === 'string' &&
        /^[a-f0-9-]{36}$/i.test(x.clientId) &&
        Number.isFinite(x.at),
    )
    .map(({ clientId, text, at, missing, mentions, stickerId, officialSticker, resumeAfterUpgrade }) => ({
      resumeAfterUpgrade: resumeAfterUpgrade === true && !missing,
      clientId,
      text,
      at,
      mentions,
      stickerId,
      officialSticker,
      missing: !!missing,
      error: missing ? '附件或引用已失效，请重新选择' : '尚未确认送达',
    }))
}

export function useOutbox(chat: Rooms, messages: Message[]) {
  const { client, active, listeners, delivered, notice } = chat
  const room = active!.id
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
      q = { items: cached, running: new Set<boolean>(), revoked: false }
      map.set(room, q)
    }
    return q
  })
  const [items, render] = useState(channel.items)
  const [upload, setUpload] = useState<{ id: string; percent: number }>()

  const sent = useMemo(
    () => new Set(messages.filter((m) => m.user.id === client.user.id).map((m) => m.clientId)),
    [messages, client],
  )
  function save(next: Entry[]) {
    channel.items = next
    if (channel.revoked) return
    channel.render?.(next)
    if (!next.length) cache.remove(key)
    else if (
      !cache.set(
        key,
        next.map(
          ({
            text,
            at,
            clientId,
            file,
            voice,
            source,
            document,
            mentions,
            replyTo,
            missing,
            resumeAfterUpgrade,
            stickerId,
            officialSticker,
          }) => ({
            text,
            at,
            clientId,
            mentions,
            stickerId,
            officialSticker,
            resumeAfterUpgrade,
            missing: !!(file || voice || source || document || replyTo || missing),
          }),
        ),
      )
    ) {
      cache.remove(key)
      notice('本机空间不足，未确认消息只保留到本次关闭')
    }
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
        try {
          let payload: Post = item
          if (item.source && !item.source.original) {
            const file = await optimize(item.source.file, item.source.compact)
            if (channel.revoked || !channel.items.includes(item)) continue
            payload = { ...item, file, source: undefined }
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
          const resumeAfterUpgrade =
            ['blocked', 'required'].includes(snapshot().status) && !media && !item.replyTo
          save(channel.items.map((x) => (x === item ? { ...x, error, retryAt, resumeAfterUpgrade } : x)))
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
    save([...queue, ...posts.map((post) => ({ ...post, at: Date.now() }))])
    void pump(false)
    void pump(true)
    return true
  }
  async function retry(id: string) {
    const original = channel.items.find((i) => i.clientId === id)
    if (!original?.error || original.missing || channel.revoked) return
    try {
      const page = await client.history(room, { clientId: id })
      if (channel.revoked || !channel.items.includes(original)) return
      const sent = page.messages.find((m) => m.user.id === client.user.id && m.clientId === id)
      if (sent) {
        discard(id)
        publish(sent)
        return
      }
    } catch {
      notice('尚未确认送达')
      return
    }
    save(
      channel.items.map((x) =>
        x.clientId === id && x.error && !x.missing && (x.retryAt || 0) <= Date.now()
          ? { ...x, error: undefined, retryAt: undefined }
          : x,
      ),
    )
    void pump(false)
    void pump(true)
  }
  useLayoutEffect(() => {
    channel.render = render
    channel.progress = setUpload
    render(channel.items)
    if (active?.isPlaza && channel.items.length && cache.get(client.key + 'outbox', null)) {
      save(channel.items)
      cache.remove(client.key + 'outbox')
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
    if (chat.status !== 'up') return
    let cancelled = false
    const verify = async () => {
      for (const x of channel.items.filter((x) => x.error)) {
        if (cancelled || document.hidden) return
        try {
          const page = await client.history(room, { clientId: x.clientId })
          if (cancelled) return
          const m = page.messages.find((m) => m.user.id === client.user.id && m.clientId === x.clientId)
          if (m && channel.items.includes(x)) {
            discard(x.clientId)
            publish(m)
          } else if (
            !m &&
            x.resumeAfterUpgrade &&
            !x.missing &&
            !channel.revoked &&
            channel.items.includes(x)
          ) {
            // Only a verified absence allows replay. Retain the same idempotency key.
            save(
              channel.items.map((y) => (y === x ? { ...y, resumeAfterUpgrade: false, error: undefined } : y)),
            )
            void pump(false)
          }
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
  }, [chat.status, chat.revision, client, room])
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
                  replyTo: item.replyTo ?? null,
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
        {item.error && (
          <div role="alert" className="post-error">
            <CircleAlert size={14} />
            {item.error}
            {item.voice && <small>录音只保留到退出账号或关闭应用，重启后需重录</small>}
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
