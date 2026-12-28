import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  Bookmark,
  Check,
  ChevronLeft,
  Copy,
  Ellipsis,
  ImagePlus,
  Images,
  MessageCircle,
  Reply,
  Search,
  UserRoundPlus,
} from 'lucide-react'
import { Composer, type Drafts } from './Composer'
import type { Incoming, Member, Message, Quote } from './model'
import { copy, day, errorText, quote, time } from './model'
import { Avatar, Dialog, Empty, IconButton, PhotoView, Row, Spinner } from './ui'
import type { Rooms } from './useRooms'

function merge(old: Message[], next: Message[]) {
  const all = new Map(old.map((m) => [m.id, m]))
  for (const m of next) all.set(m.id, m)
  return Array.from(all.values()).sort((a, b) => a.id - b.id)
}
type Props = {
  chat: Rooms
  drafts: Drafts
  compact: boolean
  members: Member[]
  demoConnect: () => void
  panel: (p: 'info' | 'search' | 'album' | 'invite') => void
  showPhoto: (m: Message) => void
  draftChange: () => void
  jump?: Message
  clearJump: () => void
}
export function Conversation({
  chat,
  drafts,
  compact,
  members,
  panel,
  showPhoto,
  draftChange,
  jump,
  clearJump,
  demoConnect,
}: Props) {
  const { active, client, listeners, notice, mark, saved, typing, me } = chat
  const room = active!,
    id = room.id,
    composing = typing[id]
  const [messages, setMessages] = useState<Message[]>([])
  const [older, setOlder] = useState(false)
  const [busy, setBusy] = useState(true)
  const [paging, setPaging] = useState(false)
  const [issue, setIssue] = useState('')
  const [tryAgain, reload] = useState(0)
  const [reply, setReply] = useState<Quote>()
  const [buttons, showButtons] = useState<Message>()
  const [highlight, setHighlight] = useState(0)
  const [scrolled, setScrolled] = useState(false)
  const [file, setFile] = useState<File>()
  const [drop, setDrop] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLElement>(null)
  const stick = useRef(true),
    prevHeight = useRef<number | undefined>(undefined)
  const lastId = useRef(0),
    read = useRef(0),
    content = useRef<Message[]>([]),
    tap = useRef(0)
  const goBottom = useCallback(() => {
    stick.current = true
    setScrolled(false)
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])
  const trackPosition = useCallback(() => {
    const el = list.current
    if (!el) return
    // A jump within a short thread need not emit a native scroll event.
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 54
    setScrolled(!stick.current)
  }, [])
  const clearReply = useCallback(() => setReply(undefined), [])
  const clearDrop = useCallback(() => setFile(undefined), [])
  const turn = useRef(0)
  // Fetch the head once. On reconnect, page forward from the last committed id, then merge
  // live frames by server id so simultaneous HTTP and WebSocket acknowledgements stay singular.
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
          const page = await client.history(id)
          if (!alive) return
          setMessages((prev) => merge(prev, page.messages))
          setOlder(page.more)
          lastId.current = page.messages.at(-1)?.id || 0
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
      if (ev.type === 'ready') void load()
      if (ev.type === 'message' && ev.message.roomId === id) {
        const m = ev.message
        if (loaded && !fetching) lastId.current = Math.max(lastId.current, m.id)
        if (m.user.id === client.user.id) stick.current = true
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
      clearTimeout(tap.current)
    }
  }, [id, client, listeners, tryAgain, goBottom, trackPosition])

  useLayoutEffect(() => {
    content.current = messages
    if (prevHeight.current !== undefined && list.current) {
      list.current.scrollTop = list.current.scrollHeight - prevHeight.current
      prevHeight.current = undefined
    } else if (stick.current) goBottom()
    else trackPosition()
  }, [messages, goBottom, trackPosition])
  const latest = messages.at(-1)?.id
  useEffect(() => {
    if (!latest || scrolled || busy || read.current >= latest) return
    let timer = 0
    const seen = () => {
      if (document.hidden || !stick.current || read.current >= latest) return
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (document.hidden || !stick.current) return
        mark(id, latest)
          .then(() => (read.current = Math.max(read.current, latest)))
          .catch(() => {})
      }, 280)
    }
    seen()
    document.addEventListener('visibilitychange', seen)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', seen)
    }
  }, [latest, scrolled, busy, id, mark, chat.status])

  async function prepend() {
    if (!older || paging || !messages.length) return
    setPaging(true)
    try {
      const page = await client.history(id, { before: messages[0].id })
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
  const locate = useCallback(
    async (target: number) => {
      const seq = ++turn.current
      stick.current = false
      const found = () => list.current?.querySelector<HTMLElement>('[data-message="' + target + '"]')
      if (!found()) {
        setPaging(true)
        try {
          const previous = content.current
          let before = previous[0]?.id
          const results: Message[] = []
          while (before && before > target && seq === turn.current && list.current) {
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
          el.scrollIntoView({ block: 'center' })
          trackPosition()
          setHighlight(target)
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
  const copied = async (m: Message) => {
    try {
      await copy(m.text)
      notice('已复制')
    } catch (e) {
      notice(errorText(e))
    }
    showButtons(undefined)
  }
  const isSaved = (m: Message) => saved.some((s) => s.id === m.id)
  const actions = (m: Message) => {
    const star = isSaved(m)
    return (
      <div className="actions">
        <IconButton label="回复" onClick={() => setReply(quote(m))}>
          <Reply />
        </IconButton>
        {m.text && (
          <IconButton label="复制消息" onClick={() => void copied(m)}>
            <Copy />
          </IconButton>
        )}
        <IconButton
          label={star ? '取消收藏' : '收藏'}
          onClick={() => chat.bookmark(m)}
          className={star ? 'marked' : ''}
        >
          <Bookmark fill={star ? 'currentColor' : 'none'} />
        </IconButton>
      </div>
    )
  }
  function press(e: React.PointerEvent, m: Message) {
    if (e.pointerType === 'mouse' && !matchMedia('(max-width:759px)').matches) return
    clearTimeout(tap.current)
    tap.current = window.setTimeout(() => showButtons(m), 520)
  }
  const release = () => clearTimeout(tap.current)
  const replyMessage = (m: Message) => {
    showButtons(undefined)
    setReply(quote(m))
  }
  return (
    <section
      className="conversation"
      ref={frame}
      aria-label={room.name}
      onDragOver={(e) => {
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
        if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0])
      }}
    >
      <header className="chat-header">
        <IconButton label="返回聊天室" className="mobile-only back" onClick={() => chat.select(0)}>
          <ChevronLeft size={26} />
        </IconButton>
        <button className="chat-heading" onClick={() => panel('info')} aria-label={room.name + ' · 房间信息'}>
          <h2>{room.name}</h2>
          <span className="presence">
            {composing ? (
              <span className="accent">{composing.name} 正在输入…</span>
            ) : chat.status === 'down' ? (
              <>正在重连…</>
            ) : (
              <>
                <i />
                {room.onlineCount} 人在线<span className="dot-sep">·</span>
                {room.memberCount} 位成员
              </>
            )}
          </span>
        </button>
        <div className="head-tools">
          {client.demo && (
            <button className="mobile-only live-link" onClick={demoConnect}>
              预览
            </button>
          )}
          <div className="faces-bar">
            <button className="stack" aria-label="查看成员" title="查看成员" onClick={() => panel('info')}>
              {members.slice(0, 4).map((user) => (
                <Avatar user={user} key={user.id} size={31} />
              ))}
            </button>
            <IconButton label="邀请成员" className="add-member" onClick={() => panel('invite')}>
              <UserRoundPlus size={17} />
            </IconButton>
          </div>
          <span className="separator" />
          <IconButton label="搜索消息" onClick={() => panel('search')}>
            <Search />
          </IconButton>
          <IconButton label="房间相册" className="album-btn" onClick={() => panel('album')}>
            <Images />
          </IconButton>
          <IconButton label="房间信息" onClick={() => panel('info')}>
            <Ellipsis size={23} />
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
            {!busy && !issue && !messages.length && (
              <Empty icon={<MessageCircle />} title="还没有消息">
                {room.memberCount < 2 ? (
                  <button className="text-btn" onClick={() => panel('invite')}>
                    邀请朋友加入
                  </button>
                ) : (
                  <p>发条消息，和大家打个招呼。</p>
                )}
              </Empty>
            )}
            {messages.map((m, index) => {
              const prev = messages[index - 1],
                self = m.user.id === me.id
              const user = self ? me : members.find((u) => u.id === m.user.id) || m.user
              const startDay =
                !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString()
              const follow = !startDay && m.user.id === prev.user.id && m.createdAt - prev.createdAt < 120000
              const stamp = time(m.createdAt)
              return (
                <Fragment key={m.id}>
                  {startDay && (
                    <div className="date">
                      <span>{day(m.createdAt)}</span>
                    </div>
                  )}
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
                      <span className="message-face" title={user.name}>
                        <Avatar user={user} size={38} />
                      </span>
                    )}
                    <div className="content">
                      {!follow && (
                        <div className="meta">
                          {!self && <b>{user.name}</b>}
                          <time>{stamp}</time>
                          {self && (
                            <Check
                              size={14}
                              strokeWidth={2.4}
                              aria-label={client.demo ? '已在本机显示' : '已送达服务端'}
                            />
                          )}
                        </div>
                      )}
                      <div className="message-line">
                        <div
                          className={'payload' + (m.image ? ' picture' : '')}
                          onPointerDown={(e) => press(e, m)}
                          onPointerMove={release}
                          onPointerUp={release}
                          onPointerCancel={release}
                          onContextMenu={(e) => {
                            if (window.getSelection()?.toString()) return
                            e.preventDefault()
                            showButtons(m)
                          }}
                        >
                          {m.replyTo && (
                            <button className="quoted" onClick={() => void locate(m.replyTo!.id)}>
                              <b>{m.replyTo.user.name}</b>
                              <span>
                                {m.replyTo.hasImage ? '[图片] ' : ''}
                                {m.replyTo.text}
                              </span>
                            </button>
                          )}
                          {m.image && <PhotoView client={client} message={m} open={() => showPhoto(m)} />}
                          {m.text && (
                            <div className="bubble" dir="auto">
                              {m.text}
                            </div>
                          )}
                        </div>
                        {actions(m)}
                      </div>
                    </div>
                  </article>
                </Fragment>
              )
            })}
          </div>
        </div>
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
        drafts={drafts}
        reply={reply}
        clearReply={clearReply}
        drop={file}
        clearDrop={clearDrop}
        sent={goBottom}
        draftChange={draftChange}
      />
      {drop && (
        <div className="drop">
          <ImagePlus size={42} />
          松开添加图片
        </div>
      )}
      {buttons && (
        <Dialog title="消息操作" className="small-dialog" close={() => showButtons(undefined)}>
          <div className="rows">
            <Row label="回复" icon={<Reply />} onClick={() => replyMessage(buttons)} />
            {buttons.text && <Row label="复制消息" icon={<Copy />} onClick={() => void copied(buttons)} />}
            <Row
              label={isSaved(buttons) ? '取消收藏' : '收藏'}
              icon={<Bookmark />}
              onClick={() => {
                chat.bookmark(buttons)
                showButtons(undefined)
              }}
            />
          </div>
        </Dialog>
      )}
    </section>
  )
}
