import { BirdSticker } from './Sticker'
import { reading, useReading } from './visibility'
import { number } from './i18n'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, Bookmark, Check, ImagePlus, Images, Search, Settings2, UsersRound } from 'lucide-react'
import { Outgoing, useOutbox } from './Outbox'
import { Composer, type Drafts } from './Composer'
import type { Incoming, Message, Quote } from './model'
import { day, errorText, quote, time } from './model'
import { Avatar, IconButton, PhotoView, Spinner } from './ui'
import type { Rooms } from './useRooms'
import type { Panel } from './Panels'
import { MessageMenu, useMessageMenu } from './MessageMenu'
import { TaggedText, useTags } from './TimelineExtras'
import { VoicePlayer } from './Voice'

function merge(old: Message[], next: Message[]) {
  if (next.length === 1) {
    const latest = old.at(-1)
    if (!latest || latest.id < next[0].id) return [...old, next[0]]
    if (latest === next[0]) return old
  }
  const all = new Map(old.map((m) => [m.id, m]))
  for (const m of next) if (!all.get(m.id)?.recalled) all.set(m.id, m)
  return Array.from(all.values()).sort((a, b) => a.id - b.id)
}
type Props = {
  chat: Rooms
  compact: boolean
  panel: (p: Panel) => void
  showPhoto: (m: Message) => void
  jump?: Pick<Message, 'id' | 'roomId'>
  replies: (m: Message) => void
  clearJump: () => void
}
export function Conversation({ chat, compact, panel, showPhoto, jump, clearJump, replies }: Props) {
  const { active, client, listeners, notice, mark, typing, me, profiles, recalled } = chat
  const room = active!,
    id = room.id
  const tags = useTags(chat)
  const [gap, setGap] = useState<number>()
  const drafts = useRef<Drafts>(new Map())
  const { menu, close, bind } = useMessageMenu()
  const [recallIssue, setRecallIssue] = useState<{ id: number; text: string }>()
  async function recall(m: Message) {
    setRecallIssue(undefined)
    try {
      await chat.recall(m)
    } catch (e) {
      setRecallIssue({ id: m.id, text: errorText(e) })
    }
  }
  const [messages, setMessages] = useState<Message[]>([])
  const outbox = useOutbox(chat, messages)
  const [older, setOlder] = useState(false)
  const [busy, setBusy] = useState(true)
  const [paging, setPaging] = useState(false)
  const [issue, setIssue] = useState('')
  const [tryAgain, reload] = useState(0)
  const [reply, setReply] = useState<Quote>()

  const [highlight, setHighlight] = useState(0)
  const [scrolled, setScrolled] = useState(false)
  const [file, setFile] = useState<File>()
  const [drop, setDrop] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLElement>(null)
  // Keep only a position across permission changes. Re-fetch all visible content.
  const anchor = useRef<{ id: number; offset: number } | undefined>(undefined)
  const stick = useRef(true),
    prevHeight = useRef<number | undefined>(undefined)
  const lastId = useRef(0),
    read = useRef(0),
    content = useRef<Message[]>([])
  const goBottom = useCallback(() => {
    anchor.current = undefined
    stick.current = true
    setScrolled(false)
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])
  const trackPosition = useCallback(() => {
    const el = list.current
    if (!el || anchor.current) return
    // A jump within a short thread need not emit a native scroll event.
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 54
    setScrolled(!stick.current)
  }, [])
  const clearReply = useCallback(() => setReply(undefined), [])
  const clearDrop = useCallback(() => setFile(undefined), [])
  const turn = useRef(0)
  // Reopen history after socket interruption: old messages may now be tombstones.
  // Foreground sync uses the last committed id. HTTP and live frames merge by id.
  useEffect(() => {
    let alive = true,
      fetching = false,
      again = false,
      loaded = false
    const load = async () => {
      if (fetching) {
        again = true
        return
      }
      fetching = true
      try {
        if (!loaded) {
          let page = await client.history(id)
          if (!alive) return
          let fresh = page.messages
          // Reopen the reader's previous neighborhood without retaining a stale
          // message or fetching an unlimited backlog after a long absence.
          for (
            let i = 0;
            i < 4 && page.more && anchor.current && fresh.length && fresh[0].id > anchor.current.id;
            i++
          ) {
            page = await client.history(id, { before: fresh[0].id, limit: 80 })
            if (!alive) return
            fresh = [...page.messages, ...fresh]
          }
          setMessages((prev) => merge(prev, fresh))
          setOlder(page.more)
          lastId.current = fresh.at(-1)?.id || 0
          loaded = true
        } else {
          let more = true
          let cursor = lastId.current
          while (more && alive) {
            const page = await client.history(id, { after: cursor, limit: 80 })
            if (!alive) return
            if (page.messages.length) setMessages((prev) => merge(prev, page.messages))
            cursor = page.messages.at(-1)?.id || cursor
            lastId.current = Math.max(lastId.current, cursor)
            more = page.more && page.messages.length > 0
          }
        }
        setIssue('')
      } catch (e) {
        if (alive) setIssue(errorText(e))
      } finally {
        if (alive) setBusy(false)
        fetching = false
        if (alive && again) {
          again = false
          void load()
        }
      }
    }
    const event = (ev: Incoming) => {
      if (ev.type === 'down') {
        close()
        setReply(undefined)
        return
      }
      if (ev.type === 'recall') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === ev.message.id
              ? ev.message
              : m.replyTo?.id === ev.message.id
                ? { ...m, replyTo: { ...m.replyTo, recalled: true, hasImage: false, text: '' } }
                : m,
          ),
        )
        return
      }
      if (ev.type === 'ready') void load()
      if (ev.type === 'message' && ev.message.roomId === id) {
        const m = ev.message
        if (loaded && !fetching) lastId.current = Math.max(lastId.current, m.id)
        if (m.user.id === client.user.id && !anchor.current) stick.current = true
        setMessages((prev) => merge(prev, [m]))
      }
    }
    listeners.current.add(event)
    void load()
    const node = list.current!
    const observer = new ResizeObserver(() => {
      if (stick.current) goBottom()
      else trackPosition()
    })
    observer.observe(node)
    return () => {
      alive = false
      observer.disconnect()
      listeners.current.delete(event)
      turn.current++
    }
  }, [id, client, listeners, tryAgain, goBottom, trackPosition, chat.revision, close])
  useLayoutEffect(() => {
    const el = list.current
    if (el && !stick.current && !anchor.current) {
      const top = el.getBoundingClientRect().top
      const first = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(
        (node) => node.getBoundingClientRect().bottom > top + 1,
      )
      if (first)
        anchor.current = { id: Number(first.dataset.message), offset: first.getBoundingClientRect().top - top }
    }
    setMessages([])
    setGap(undefined)
    setBusy(true)
    setOlder(false)
    setReply(undefined)
    lastId.current = 0
    prevHeight.current = undefined
    setPaging(false)
    stick.current = !anchor.current
    close()
  }, [chat.revision, close])

  useLayoutEffect(() => {
    content.current = messages
    const viewport = list.current
    const position = anchor.current
    if (position && viewport) {
      if (busy || issue) return
      const nodes = Array.from(viewport.querySelectorAll<HTMLElement>('[data-message]'))
      const node = nodes.find((item) => Number(item.dataset.message) >= position.id) ?? nodes.at(-1)
      anchor.current = undefined
      if (node) {
        const exact = Number(node.dataset.message) === position.id
        viewport.scrollTop +=
          node.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top -
          (exact ? position.offset : 0)
      }
      trackPosition()
      return
    }
    // Bound long-running sessions without disturbing someone reading older messages.
    // Earlier messages remain pageable from the server.
    if (messages.length > 320 && stick.current && !paging && !menu) {
      setMessages(messages.slice(-180))
      setOlder(true)
    }
    if (prevHeight.current !== undefined && list.current) {
      list.current.scrollTop = list.current.scrollHeight - prevHeight.current
      prevHeight.current = undefined
    } else if (stick.current) goBottom()
    else trackPosition()
  }, [messages, goBottom, trackPosition, paging, menu, busy, issue, outbox.items.length])
  const visible = useReading()
  const latest = messages.at(-1)?.id
  useEffect(() => {
    if (!latest || scrolled || busy || !room.unread || read.current >= latest) return
    let timer = 0
    const seen = () => {
      if (!reading() || !stick.current || read.current >= latest) return
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!reading() || !stick.current) return
        mark(id, latest)
          .then(() => (read.current = Math.max(read.current, latest)))
          .catch(() => {})
      }, 650)
    }
    seen()
    document.addEventListener('visibilitychange', seen)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', seen)
    }
  }, [visible, latest, scrolled, busy, id, mark, chat.status, room.unread])

  async function prepend() {
    if (!older || paging || !messages.length) return
    const seq = ++turn.current
    setPaging(true)
    try {
      const page = await client.history(id, { before: messages[0].id })
      if (seq !== turn.current) return
      const el = list.current
      if (el) prevHeight.current = el.scrollHeight - el.scrollTop
      stick.current = false
      setMessages((prev) => merge(prev, page.messages))
      setOlder(page.more)
    } catch (e) {
      notice(errorText(e))
    } finally {
      setPaging(false)
    }
  }
  const markTag = useRef(async (_id: number) => {})
  markTag.current = async (target) => {
    if (tags.inbox.ids.includes(target)) await tags.read(target)
  }
  async function fillGap() {
    if (!gap || paging) return
    const seq = ++turn.current
    setPaging(true)
    try {
      const boundary = content.current.find((x) => x.id > gap)?.id
      const page = await client.history(id, { after: gap, limit: 60 })
      if (seq !== turn.current) return
      const last = page.messages.at(-1)?.id
      setGap(page.more && last && boundary && last < boundary ? last : undefined)
      setMessages((prev) => merge(prev, page.messages))
    } catch (e) {
      notice(errorText(e))
    } finally {
      setPaging(false)
    }
  }
  const locate = useCallback(
    async (target: number) => {
      const seq = ++turn.current
      stick.current = false
      const found = () => list.current?.querySelector<HTMLElement>('[data-message="' + target + '"]')
      if (!found()) {
        setPaging(true)
        try {
          if (client.imV2) {
            const page = await client.history(id, { around: target, limit: 42 })
            if (seq !== turn.current) return
            const recent = content.current.slice(-40)
            const end = page.messages.at(-1)?.id
            setGap(page.moreAfter && end && end < (recent[0]?.id || 0) ? end : undefined)
            setMessages(merge(page.messages, recent))
            setOlder(page.more)
          } else {
            const previous = content.current
            let before = previous[0]?.id
            const results: Message[] = []
            while (results.length < 240 && before && before > target && seq === turn.current && list.current) {
              const page = await client.history(id, { before, limit: 80 })
              results.push(...page.messages)
              if (!page.more || !page.messages.length) {
                setOlder(false)
                break
              }
              before = page.messages[0]?.id
            }
            if (seq !== turn.current) return
            setMessages((prev) => merge(prev, results))
          }
        } catch (e) {
          notice(errorText(e))
          return
        } finally {
          setPaging(false)
        }
      }
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el = found()
          if (!el) {
            if (list.current) notice('未找到这条消息')
            trackPosition()
            return
          }
          if (seq !== turn.current) return
          el.scrollIntoView({
            block: 'center',
            behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
          })
          trackPosition()
          setHighlight(target)
          if (client.imV2) void markTag.current(target)
        }),
      )
    },
    [client, id, notice, trackPosition],
  )
  useEffect(() => {
    if (!jump || jump.roomId !== id || busy) return
    clearJump()
    void locate(jump.id)
  }, [jump, id, busy, clearJump, locate])
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(0), 2000)
    return () => clearTimeout(timer)
  }, [highlight])

  const selected = menu && messages.find((m) => m.id === menu.id && !m.recalled && !recalled.has(m.id))
  return (
    <section
      className="conversation"
      ref={frame}
      aria-label={room.name}
      onDragOver={(e) => {
        if ((e.target as Element).closest('.sticker-panel')) {
          setDrop(false)
          return
        }
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDrop(true)
        }
      }}
      onDragLeave={(e) => {
        if (!frame.current?.contains(e.relatedTarget as Node)) setDrop(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrop(false)
        if ((e.target as Element).closest('.sticker-panel')) return
        if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0])
      }}
    >
      <header className="chat-header">
        <button className="chat-heading" onClick={() => panel('info')} aria-label="广场 · 在线成员">
          <h2>广场</h2>
          <span className="presence">
            {chat.status === 'up' ? (
              <>
                <i />
                {number(room.onlineCount)} 人在线
              </>
            ) : chat.status === 'down' ? (
              '正在重连…'
            ) : (
              '正在连接…'
            )}
          </span>
          {typing && chat.status === 'up' && <span className="typing">{typing} 正在输入…</span>}
        </button>
        <div className="head-tools">
          {tags.inbox.count > 0 && (
            <button className="tag-jump" onClick={() => void locate(tags.inbox.ids[0])} aria-label="有人 @ 我">
              @ {number(tags.inbox.count)}
            </button>
          )}
          <IconButton label="搜索消息" onClick={() => panel('search')}>
            <Search />
          </IconButton>
          <IconButton label="相册" className="album-btn" onClick={() => panel('album')}>
            <Images />
          </IconButton>
          <IconButton label="我的收藏" className="saved-btn" onClick={() => panel('saved')}>
            <Bookmark />
          </IconButton>
          <IconButton className="mobile-only" label="在线成员" onClick={() => panel('info')}>
            <UsersRound />
          </IconButton>
          <IconButton className="mobile-only" label="设置" onClick={() => panel('settings')}>
            <Settings2 />
          </IconButton>
        </div>
      </header>
      <div className="timeline">
        <div
          className="scroll"
          ref={list}
          role="log"
          aria-label="聊天记录"
          aria-live="polite"
          onScroll={trackPosition}
        >
          <div className="messages">
            {older && (
              <button className="history-link" disabled={paging} onClick={() => void prepend()}>
                {paging ? <Spinner /> : '查看更早的消息'}
              </button>
            )}
            {issue && (
              <button className="history-link" onClick={() => reload((n) => n + 1)}>
                {issue} · 重试
              </button>
            )}
            {busy && !messages.length && (
              <div className="loading">
                <Spinner />
              </div>
            )}

            {messages.map((m, index) => {
              const prev = messages[index - 1],
                self = m.user.id === me.id
              const user = self ? me : profiles.get(m.user.id) || m.user
              const startDay =
                !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString()
              const follow =
                !startDay &&
                !prev.recalled &&
                !recalled.has(prev.id) &&
                m.user.id === prev.user.id &&
                m.createdAt - prev.createdAt < 120000
              const stamp = time(m.createdAt)
              const parent = m.replyTo
              return (
                <Fragment key={m.id}>
                  {gap && prev?.id === gap && (
                    <button className="gap-next" disabled={paging} onClick={() => void fillGap()}>
                      加载中间的消息
                    </button>
                  )}
                  {startDay && (
                    <div className="date">
                      <span>{day(m.createdAt)}</span>
                    </div>
                  )}
                  {m.recalled || recalled.has(m.id) ? (
                    <p data-message={m.id} className="recalled">
                      {self ? '你' : user.name}撤回了一条消息
                    </p>
                  ) : (
                    <article
                      className={
                        'message' +
                        (self ? ' mine' : '') +
                        (follow ? ' follow' : '') +
                        (highlight === m.id ? ' highlight' : '')
                      }
                      data-message={m.id}
                      aria-label={user.name + ' ' + stamp}
                    >
                      {!follow && (
                        <button
                          className="message-face"
                          title={self ? user.name : '@ ' + user.name}
                          disabled={self}
                          onClick={() => tags.tag(user)}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            tags.tag(user)
                          }}
                        >
                          <Avatar user={user} size={38} />
                        </button>
                      )}
                      <div className="content">
                        {!follow && (
                          <div className="meta">
                            {!self && <b>{user.name}</b>}
                            <time>{stamp}</time>
                            {self && <Check size={14} strokeWidth={2.4} aria-label="已送达服务端" />}
                          </div>
                        )}
                        <div className="message-line">
                          {self && follow && (
                            <Check className="delivery-clock" size={13} aria-label="已送达服务端" />
                          )}
                          <div
                            className={
                              'payload' +
                              (m.stickerId || m.officialSticker
                                ? ' sticker-message'
                                : m.image
                                  ? ' picture'
                                  : '')
                            }
                            {...bind(m.id, () => setReply(quote(m)))}
                          >
                            {parent && (
                              <button className="quoted" onClick={() => void locate(parent.id)}>
                                <b>{(profiles.get(parent.user.id) || parent.user).name}</b>
                                <span>
                                  {parent.recalled || recalled.has(parent.id)
                                    ? '消息已撤回'
                                    : (parent.stickerId || parent.officialSticker
                                        ? '[表情] '
                                        : parent.hasVoice
                                          ? '[语音] '
                                          : parent.hasImage
                                            ? '[图片] '
                                            : '') + parent.text}
                                </span>
                              </button>
                            )}
                            {m.officialSticker && <BirdSticker id={m.officialSticker} />}
                            {m.voice && <VoicePlayer client={client} message={m} />}
                            {m.image && <PhotoView client={client} message={m} open={() => showPhoto(m)} />}
                            {m.text && (
                              <div className="bubble" dir="auto">
                                <TaggedText message={m} me={me.id} view={tags.view} />
                              </div>
                            )}
                          </div>
                        </div>
                        {recallIssue?.id === m.id && (
                          <div className="post-error" role="alert">
                            {recallIssue.text}
                            <button onClick={() => void recall(m)}>重新撤回</button>
                          </div>
                        )}
                      </div>
                    </article>
                  )}
                </Fragment>
              )
            })}
            {outbox.items.map((item, i) => (
              <Outgoing
                key={item.clientId}
                percent={outbox.upload?.id === item.clientId ? outbox.upload.percent : undefined}
                item={item}
                chat={chat}
                retry={outbox.retry}
                discard={outbox.discard}
                follow={
                  i > 0 ||
                  (messages.at(-1)?.user.id === me.id &&
                    !messages.at(-1)?.recalled &&
                    item.at - (messages.at(-1)?.createdAt || 0) < 120000)
                }
              />
            ))}
          </div>
        </div>
        {tags.card}
        {scrolled && (
          <button className="to-bottom" onClick={goBottom} aria-label="回到最新消息">
            <ArrowDown size={17} />
            {room.unread > 0 && <span>{room.unread} 条新消息</span>}
          </button>
        )}
      </div>
      <Composer
        chat={chat}
        compact={compact}
        drafts={drafts.current}
        mention={tags.mention}
        clearMention={() => tags.setMention(undefined)}
        recent={Array.from(
          new Map(
            messages
              .slice(-64)
              .reverse()
              .filter((m) => !m.recalled && m.user.id !== me.id)
              .map((m) => [m.user.id, profiles.get(m.user.id) || m.user]),
          ).values(),
        ).slice(0, 12)}
        reply={reply}
        clearReply={clearReply}
        drop={file}
        clearDrop={clearDrop}
        sent={(post) => {
          if (!outbox.enqueue(post)) return false
          goBottom()
          return true
        }}
      />
      {drop && (
        <div className="drop">
          <ImagePlus size={42} />
          松开添加图片
        </div>
      )}

      {menu && selected && (
        <MessageMenu
          key={menu.id}
          target={menu}
          message={selected}
          chat={chat}
          close={close}
          mention={() => tags.tag(profiles.get(selected.user.id) || selected.user)}
          replies={() => replies(selected)}
          reply={() => setReply(quote(selected))}
          recall={() => void recall(selected)}
        />
      )}
    </section>
  )
}
