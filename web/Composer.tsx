import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ImagePlus, Smile, X, WifiOff } from 'lucide-react'
import type { Attachment, Post, Quote } from './model'
import { bytes, errorText, optimize, uuid } from './model'
import { IconButton, Spinner, useObjectURL } from './ui'
import type { Rooms } from './useRooms'

export type Draft = { text: string; file?: Attachment; replyTo?: Quote; clientId?: string }
export type Drafts = Map<number, Draft>
const reactions = Array.from('😊😂🥹😍😎🥰😅🤔🙌👍👏🤝🫶🙏💪👋✨🎉🔥🌊🌿🌙🍃🌈🍉🍻☕📷🐱🐶🚲🌻')
type Props = {
  chat: Rooms
  drafts: Drafts
  compact: boolean
  reply?: Quote
  clearReply: () => void
  drop?: File
  clearDrop: () => void
  sent: () => void
  draftChange: () => void
}

export function Composer({
  chat,
  drafts,
  compact,
  reply,
  clearReply,
  drop,
  clearDrop,
  sent,
  draftChange,
}: Props) {
  const { client, active, delivered, notice, link, status } = chat,
    id = active!.id
  const [draft, update] = useState<Draft>(drafts.get(id) || { text: '' })
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState('')
  const [emojis, setEmojis] = useState(false)
  const input = useRef<HTMLInputElement>(null),
    area = useRef<HTMLTextAreaElement>(null),
    tool = useRef<HTMLDivElement>(null)
  const typing = useRef(0),
    isComposing = useRef(false),
    processing = useRef(0),
    posting = useRef(false)
  const photo = useObjectURL(draft.file?.file)
  const ready = !!(draft.text.trim() || draft.file) && !busy && !sending
  const size = Array.from(draft.text).length
  const change = useCallback(
    (partial: Partial<Draft>) => {
      const next = { ...(drafts.get(id) || { text: '' }), clientId: undefined, ...partial }
      if (next.text || next.file || next.replyTo) drafts.set(id, next)
      else drafts.delete(id)
      update(next)
      setFailure('')
      draftChange()
    },
    [drafts, id, draftChange],
  )
  function focus() {
    area.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    const el = area.current!
    el.style.height = 'auto'
    el.style.height = Math.min(144, el.scrollHeight) + 'px'
  }, [draft.text])
  useEffect(() => {
    if (!emojis) return
    const outside = (e: Event) => {
      if (!tool.current?.contains(e.target as Node)) setEmojis(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEmojis(false)
        focus()
      }
    }
    const back = (e: Event) => {
      e.preventDefault()
      setEmojis(false)
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', esc)
    window.addEventListener('duckytwister-back', back)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', esc)
      window.removeEventListener('duckytwister-back', back)
    }
  }, [emojis])
  useEffect(() => {
    if (!reply) return
    change({ replyTo: reply })
    clearReply()
    focus()
  }, [reply, change, clearReply])
  const add = useCallback(
    async (file: File) => {
      if (posting.current) return
      const seq = ++processing.current
      setBusy(true)
      try {
        const attachment = await optimize(file, compact)
        if (seq === processing.current) change({ file: attachment })
      } catch (e) {
        notice(errorText(e))
      } finally {
        if (seq === processing.current) setBusy(false)
      }
    },
    [change, compact, notice],
  )
  useEffect(() => {
    if (drop) {
      void add(drop)
      clearDrop()
    }
  }, [drop, add, clearDrop])
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (document.querySelector('dialog[open]') || e.target instanceof HTMLInputElement) return
      const f = e.clipboardData?.files[0]
      if (f) {
        e.preventDefault()
        void add(f)
      }
    }
    document.addEventListener('paste', paste)
    return () => {
      document.removeEventListener('paste', paste)
      ++processing.current
    }
  }, [add])
  function insert(emoji: string) {
    const el = area.current!
    const left = el.selectionStart,
      right = el.selectionEnd
    change({ text: draft.text.slice(0, left) + emoji + draft.text.slice(right) })
    focus()
    requestAnimationFrame(() => el.setSelectionRange(left + emoji.length, left + emoji.length))
    setEmojis(false)
  }
  async function send() {
    if (!ready || posting.current) return
    if (size > 2000) {
      notice('每条消息最多 2,000 字')
      return
    }
    posting.current = true
    setSending(true)
    setFailure('')
    setEmojis(false)
    const post: Post = { ...draft, clientId: draft.clientId || uuid(), text: draft.text.trim() }
    // Keep the UUID for a retry if the acknowledgement was lost.
    const pending = { ...draft, clientId: post.clientId }
    drafts.set(id, pending)
    try {
      const message = await client.post(id, post)
      if (drafts.get(id) === pending) change({ text: '', file: undefined, replyTo: undefined })
      delivered(message)
      for (const fn of chat.listeners.current) fn({ type: 'message', message })
      sent()
    } catch (e) {
      update(pending)
      setFailure(errorText(e))
    } finally {
      posting.current = false
      setSending(false)
      if (matchMedia('(pointer:fine)').matches) requestAnimationFrame(focus)
    }
  }
  return (
    <div className="composer-wrap">
      {status === 'down' && (
        <button
          className="connection"
          onClick={() => {
            link.current?.retry()
            void chat.refresh()
          }}
        >
          <WifiOff size={15} />
          连接已断开，正在重连 · 点击重试
        </button>
      )}
      <div className="composer">
        {draft.replyTo && (
          <div className="quote-draft">
            <span>
              <b>{draft.replyTo.user.name}</b>
              {draft.replyTo.hasImage ? '[图片] ' : ''}
              {draft.replyTo.text}
            </span>
            <IconButton label="取消回复" onClick={() => change({ replyTo: undefined })}>
              <X size={16} />
            </IconButton>
          </div>
        )}
        {(busy || draft.file) && (
          <div className="attachment">
            {busy ? (
              <Spinner />
            ) : (
              <>
                {photo && <img src={photo} alt="待发送图片" />}
                <span>
                  {draft.file!.info.width} × {draft.file!.info.height}
                  <small>{bytes(draft.file!.info.bytes)}</small>
                </span>
                <IconButton label="移除图片" disabled={sending} onClick={() => change({ file: undefined })}>
                  <X size={17} />
                </IconButton>
              </>
            )}
          </div>
        )}
        <div className="compose-row">
          <input
            hidden
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif"
            ref={input}
            aria-label="选取图片"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void add(f)
              e.target.value = ''
            }}
          />
          <IconButton
            label="发送图片"
            className="add-picture"
            disabled={sending || busy}
            onClick={() => input.current?.click()}
          >
            <ImagePlus />
          </IconButton>
          <div className="emoji-tool" ref={tool}>
            <IconButton
              label="表情"
              disabled={sending}
              aria-expanded={emojis}
              onClick={() => setEmojis(!emojis)}
            >
              <Smile />
            </IconButton>
            {emojis && (
              <div className="emoji-pop" role="group" aria-label="选择表情">
                {reactions.map((item) => (
                  <button type="button" key={item} onClick={() => insert(item)}>
                    {item}
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="separator" />
          <textarea
            rows={1}
            ref={area}
            readOnly={sending}
            placeholder={draft.file ? '给照片写点什么…' : '发消息…'}
            aria-label="消息内容"
            value={draft.text}
            onCompositionStart={() => (isComposing.current = true)}
            onCompositionEnd={() => (isComposing.current = false)}
            onChange={(e) => {
              change({ text: e.target.value })
              if (e.target.value.trim() && Date.now() - typing.current > 2000) {
                typing.current = Date.now()
                link.current?.typing(id)
              }
            }}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !isComposing.current &&
                e.keyCode !== 229
              ) {
                if (!matchMedia('(pointer:coarse)').matches || e.ctrlKey || e.metaKey) {
                  e.preventDefault()
                  void send()
                }
              }
            }}
          />
          {size > 1800 && <small className={size > 2000 ? 'danger' : ''}>{size}/2000</small>}
          <IconButton
            label="发送"
            className="send"
            disabled={!ready || size > 2000}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => void send()}
          >
            {sending ? <Spinner /> : <ArrowUp size={22} strokeWidth={2.6} />}
          </IconButton>
        </div>
      </div>
      {failure && (
        <div role="alert" className="post-error">
          {failure}
          <button onClick={() => void send()}>重新发送</button>
        </div>
      )}
    </div>
  )
}
