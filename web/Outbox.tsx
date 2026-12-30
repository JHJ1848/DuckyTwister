import { BirdSticker, StickerThumb } from './Sticker'
import { VoicePlayer } from './Voice'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Clock3, CircleAlert } from 'lucide-react'
import { cache, errorText, time, type Post, type Message } from './model'
import { Avatar, useObjectURL } from './ui'
import { RequestError } from './remote'
import { play } from './sounds'
import type { Rooms } from './useRooms'

type Entry = Post & { at: number; error?: string; retryAt?: number; missing?: boolean }
const limit = 32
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
    .map(({ clientId, text, at, missing, mentions, stickerId, officialSticker }) => ({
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
  const key = client.key + 'outbox'
  const [items, render] = useState<Entry[]>(() => restore(key))
  const current = useRef(items)
  const live = useRef(true)
  const [upload, setUpload] = useState<{ id: string; percent: number }>()
  const running = useRef(new Set<boolean>())
  const sent = useMemo(
    () => new Set(messages.filter((m) => m.user.id === client.user.id).map((m) => m.clientId)),
    [messages, client],
  )
  function save(next: Entry[]) {
    current.current = next
    render(next)
    if (!next.length) cache.remove(key)
    else if (
      !cache.set(
        key,
        next.map(
          ({ text, at, clientId, file, voice, mentions, replyTo, missing, stickerId, officialSticker }) => ({
            text,
            at,
            clientId,
            mentions,
            stickerId,
            officialSticker,
            missing: !!(file || voice || replyTo || missing),
          }),
        ),
      )
    ) {
      cache.remove(key)
      notice('本机空间不足，未确认消息只保留到本次关闭')
    }
  }
  function discard(id: string) {
    save(current.current.filter((x) => x.clientId !== id))
  }
  function publish(m: Message) {
    if (!live.current || m.roomId !== room || m.user.id !== client.user.id) return
    delivered(m)
    if (!m.recalled) for (const fn of listeners.current) fn({ type: 'message', message: m })
  }
  // Preserve order inside each lane without stalling text behind uploads.
  async function pump(media: boolean) {
    if (running.current.has(media) || !live.current) return
    running.current.add(media)
    try {
      while (live.current) {
        const item = current.current.find((x) => !x.error && !!(x.file || x.voice) === media)
        if (!item) break
        try {
          if (item.voice) setUpload({ id: item.clientId, percent: 0 })
          const m = await client.post(room, item, (percent) => {
            if (live.current && current.current.includes(item)) setUpload({ id: item.clientId, percent })
          })
          if (!live.current) return
          if (current.current.includes(item)) {
            discard(item.clientId)
            publish(m)
          }
          if (!m.recalled) play('sent')
        } catch (e) {
          if (!live.current) return
          const error =
            e instanceof RequestError && (!e.status || e.status >= 500) ? '尚未确认送达' : errorText(e)
          const retryAt =
            e instanceof RequestError && e.retryAfter ? Date.now() + 1000 * e.retryAfter : undefined
          save(current.current.map((x) => (x === item ? { ...x, error, retryAt } : x)))
        }
      }
    } finally {
      running.current.delete(media)
    }
  }
  function enqueue(post: Post) {
    const queue = current.current
    if (
      queue.length >= limit ||
      ((post.file || post.voice) && queue.filter((x) => x.file || x.voice).length >= 6)
    ) {
      notice('待发送的消息较多，请先处理聊天区中的未送达消息')
      return false
    }
    save([...queue, { ...post, at: Date.now() }])
    void pump(false)
    void pump(true)
    return true
  }
  function retry(id: string) {
    save(
      current.current.map((x) =>
        x.clientId === id && x.error && !x.missing && (x.retryAt || 0) <= Date.now()
          ? { ...x, error: undefined, retryAt: undefined }
          : x,
      ),
    )
    void pump(false)
    void pump(true)
  }
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useLayoutEffect(() => {
    if (!items.length) return
    const remaining = current.current.filter((x) => !sent.has(x.clientId))
    if (remaining.length !== current.current.length) save(remaining)
  }, [messages])
  useEffect(() => {
    if (chat.status !== 'up') return
    let cancelled = false
    const verify = async () => {
      for (const x of current.current.filter((x) => x.error)) {
        if (cancelled || document.hidden) return
        try {
          const page = await client.history(room, { clientId: x.clientId })
          if (cancelled) return
          const m = page.messages.find((m) => m.user.id === client.user.id && m.clientId === x.clientId)
          if (m && current.current.includes(x)) {
            discard(x.clientId)
            publish(m)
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
  return { upload, items: items.filter((x) => !sent.has(x.clientId)), enqueue, retry, discard }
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
  const src = useObjectURL(item.file?.file)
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
            {item.voice && (
              <VoicePlayer
                client={chat.client}
                message={{
                  ...item,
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
        {item.voice && !item.error && (
          <small className="upload-label" role="status">
            {percent === undefined ? '等待发送' : percent === 100 ? '等待确认' : '上传中 ' + percent + '%'}
          </small>
        )}
        {item.error && (
          <div role="alert" className="post-error">
            <CircleAlert size={14} />
            {item.error}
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
