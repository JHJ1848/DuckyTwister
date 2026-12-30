import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ImagePlus, Smile, X, WifiOff } from 'lucide-react'
import type { Attachment, Mention, Post, Quote, Sticker, User } from './model'
import { bytes, cache, day, errorText, optimize, time, uuid } from './model'
import { IconButton, useObjectURL } from './ui'
import { StickerPanel } from './StickerPanel'
import { VoiceRecorder } from './Voice'
import { editText, MentionHighlights, MentionMenu, replaceText, triggerAt, type Trigger } from './Mentions'
import type { Rooms } from './useRooms'

export type Draft = {
  text: string
  mentions?: Mention[]
  file?: Attachment
  replyTo?: Quote
  clientId?: string
  missing?: boolean
}
export type Drafts = Map<number, Draft>
function restore(key: string, roomId: number): Draft {
  const saved = cache.get<(Draft & { roomId: number }) | null>(key, null)
  if (saved?.roomId !== roomId || typeof saved.text !== 'string') return { text: '' }
  const clientId =
    typeof saved.clientId === 'string' && /^[0-9a-f-]{36}$/i.test(saved.clientId) ? saved.clientId : undefined
  const mentions = saved.mentions
  const valid =
    Array.isArray(mentions) &&
    mentions.length <= 20 &&
    mentions.every(
      (m, i) =>
        m &&
        Number.isSafeInteger(m.userId) &&
        m.userId > 0 &&
        Number.isInteger(m.start) &&
        Number.isInteger(m.end) &&
        m.start >= (mentions[i - 1]?.end ?? 0) &&
        saved.text[m.start] === '@' &&
        m.end > m.start + 1 &&
        m.end <= saved.text.length,
    )
  return { text: saved.text, mentions: valid ? mentions : undefined, clientId, missing: !!saved.missing }
}
type Props = {
  chat: Rooms
  drafts: Drafts
  compact: boolean
  mention?: User
  clearMention?: () => void
  recent?: User[]
  reply?: Quote
  clearReply: () => void
  drop?: File
  clearDrop: () => void
  sent: (post: Post) => boolean
}

export function Composer({
  chat,
  drafts,
  compact,
  mention,
  clearMention,
  recent,
  reply,
  clearReply,
  drop,
  clearDrop,
  sent,
}: Props) {
  const { client, active, notice, link, status } = chat,
    id = active!.id
  const key = client.key + 'draft'
  const [draft, update] = useState<Draft>(() => {
    const restored = drafts.get(id) || restore(key, id)
    drafts.set(id, restored)
    return restored
  })
  const [busy, setBusy] = useState(false)
  const [now, tick] = useState(Date.now)
  const until = chat.me.mutedUntil || 0
  const muted = until > now
  const revision = useRef(chat.revision)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    const next = until
    if (!next) return
    tick(Date.now())
    const timer = setInterval(() => {
      tick(Date.now())
      if (next <= Date.now()) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [until])
  const [trigger, setTrigger] = useState<Trigger>()
  const [emojis, setEmojis] = useState(false)
  const input = useRef<HTMLInputElement>(null),
    area = useRef<HTMLTextAreaElement>(null),
    tool = useRef<HTMLDivElement>(null)
  const typing = useRef(0),
    isComposing = useRef(false),
    processing = useRef(0),
    posting = useRef(false)
  const photo = useObjectURL(draft.file?.file)
  const ready = !!(draft.text.trim() || draft.file) && !busy && !draft.missing && !muted
  const size = Array.from(draft.text).length
  const storeDraft = useCallback(
    (next: Draft) => {
      if (!mounted.current) return
      drafts.set(id, next)
      // Never persist quoted text or image data. Restored partial drafts require
      // an explicit choice before sending without the original attachment.
      if (next.text || next.file || next.clientId) {
        if (
          !cache.set(key, {
            roomId: id,
            text: next.text,
            mentions: next.mentions,
            clientId: next.clientId,
            missing: !!(next.file || next.replyTo || next.missing),
          })
        ) {
          cache.remove(key)
          notice('本机空间不足，草稿只保留到本次关闭')
        }
      } else cache.remove(key)
      update(next)
    },
    [drafts, id, key, notice],
  )
  const change = useCallback(
    (partial: Partial<Draft>) => {
      const next = { ...(drafts.get(id) || { text: '' }), clientId: undefined, ...partial }
      storeDraft(next)
    },
    [drafts, id, storeDraft],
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
    if (!reply || posting.current) return
    change({ replyTo: reply })
    clearReply()
    focus()
  }, [reply, change, clearReply])
  useLayoutEffect(() => {
    const parent = draft.replyTo
    if (parent && (chat.recalled.has(parent.id) || status === 'down' || chat.revision !== revision.current))
      storeDraft({ ...draft, replyTo: undefined })
    revision.current = chat.revision
  }, [chat.recalled, chat.revision, draft, status, storeDraft])
  const add = useCallback(
    async (file: File) => {
      if (posting.current) return
      const seq = ++processing.current
      setBusy(true)
      try {
        const attachment = await optimize(file, compact)
        if (seq === processing.current) change({ file: attachment, missing: false })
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
      if (e.defaultPrevented || document.querySelector('dialog[open]') || e.target instanceof HTMLInputElement)
        return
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
  const caret = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (caret.current === null) return
    area.current?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  }, [draft])
  const insert = useCallback(
    (value: string, user?: User, range?: Trigger) => {
      const el = area.current!
      const current = drafts.get(id)!
      if (user && !client.imV2) return notice('当前服务暂不支持提及')
      const result = replaceText(
        current,
        range?.start ?? el.selectionStart,
        range?.end ?? el.selectionEnd,
        value,
        user,
      )
      if ((result.next.mentions?.length ?? 0) > 20) return notice('每条消息最多提及 20 次')
      caret.current = result.caret
      change(result.next)
      focus()
      setTrigger(undefined)
      if (user) setEmojis(false)
    },
    [change, drafts, id, client, notice],
  )
  useLayoutEffect(() => {
    if (!mention) return
    insert('@' + mention.name + ' ', mention)
    clearMention?.()
  }, [mention, clearMention, insert])
  function sendSticker(item: Sticker | string) {
    if (muted || !client.imV3) {
      notice(muted ? '禁言期间无法发送表情' : '当前服务暂不支持贴纸')
      return false
    }
    const replyTo = drafts.get(id)?.replyTo
    const data = typeof item === 'string' ? { officialSticker: item } : { stickerId: item.id, sticker: item }
    const accepted = sent({ clientId: uuid(), text: '', replyTo, ...data })
    if (accepted && replyTo) change({ replyTo: undefined })
    return accepted
  }
  function sendVoice(file: File, duration: number) {
    if (muted || !client.imV2) {
      notice(muted ? '禁言期间无法发送语音' : '当前服务暂不支持语音')
      return false
    }
    const current = drafts.get(id)!
    const { replyTo, mentions, text } = current
    // A reply addressed using “@ 对方” may accompany a voice message. Keep
    // unrelated text and photo drafts private until their own send action.
    const author = mentions?.[0]
    const addressed =
      author &&
      mentions?.length === 1 &&
      author.userId === replyTo?.user.id &&
      !current.file &&
      !current.missing &&
      text.trim() === text.slice(author.start, author.end)
    const accepted = sent({
      clientId: uuid(),
      text: addressed ? text.trim() : '',
      mentions: addressed ? [{ userId: author.userId, start: 0, end: author.end - author.start }] : undefined,
      voice: { file, duration, mime: file.type },
      replyTo,
    })
    if (accepted && addressed) storeDraft({ text: '' })
    else if (accepted && replyTo) change({ replyTo: undefined })
    return accepted
  }
  function send() {
    if (!ready || posting.current || drafts.get(id) !== draft) return
    if (size > 2000) return notice('每条消息最多 2,000 字')
    posting.current = true
    try {
      const leading = draft.text.length - draft.text.trimStart().length
      const mentions = draft.mentions?.map((m) => ({ ...m, start: m.start - leading, end: m.end - leading }))
      if (mentions?.length && !client.imV2) return notice('当前服务暂不支持提及，请移除标签后再发')
      if (!sent({ ...draft, clientId: draft.clientId || uuid(), text: draft.text.trim(), mentions })) return
      setTrigger(undefined)
      storeDraft({ text: '' })
      setEmojis(false)
      if (matchMedia('(pointer:fine)').matches) focus()
    } finally {
      posting.current = false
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
      {muted && (
        <p className="send-status" role="status">
          已禁言至 {day(until)} {time(until)}，仍可浏览广场
        </p>
      )}
      {draft.missing && (
        <div className="send-status" role="status">
          附件或回复未保留，请重新选择
          <button className="text-btn" onClick={() => change({ missing: false })}>
            {draft.text ? '仅保留文字' : '知道了'}
          </button>
        </div>
      )}
      {trigger && (
        <MentionMenu
          key={chat.revision + ':' + trigger.query}
          chat={chat}
          recent={recent}
          query={trigger.query}
          area={area}
          close={() => setTrigger(undefined)}
          choose={(user) => insert('@' + user.name + ' ', user, trigger)}
        />
      )}
      <div className="composer">
        {draft.replyTo && (
          <div className="quote-draft">
            <span>
              <b>{(chat.profiles.get(draft.replyTo.user.id) || draft.replyTo.user).name}</b>
              {draft.replyTo.officialSticker || draft.replyTo.stickerId
                ? '[表情] '
                : draft.replyTo.hasVoice
                  ? '[语音] '
                  : draft.replyTo.hasImage
                    ? '[图片] '
                    : ''}
              {draft.replyTo.text}
            </span>
            {draft.replyTo.user.id !== chat.me.id &&
              draft.replyTo.user.id > 0 &&
              !draft.mentions?.some((m) => m.userId === draft.replyTo!.user.id) && (
                <button
                  type="button"
                  className="mention-author"
                  onClick={() => {
                    const user = chat.profiles.get(draft.replyTo!.user.id) || draft.replyTo!.user
                    insert('@' + user.name + ' ', user)
                  }}
                >
                  @ 对方
                </button>
              )}
            <IconButton label="取消回复" onClick={() => change({ replyTo: undefined })}>
              <X size={16} />
            </IconButton>
          </div>
        )}
        {(busy || draft.file) && (
          <div className="attachment">
            {busy ? (
              <span>正在优化图片…</span>
            ) : (
              <>
                {photo && <img src={photo} alt="待发送图片" />}
                <span>
                  {draft.file!.info.width} × {draft.file!.info.height}
                  <small>{bytes(draft.file!.info.bytes)}</small>
                </span>
                <IconButton label="移除图片" onClick={() => change({ file: undefined })}>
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
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <ImagePlus />
          </IconButton>
          <div className="emoji-tool" ref={tool}>
            <IconButton label="表情" aria-expanded={emojis} onClick={() => setEmojis(!emojis)}>
              <Smile />
            </IconButton>
            {emojis && <StickerPanel chat={chat} insert={insert} send={sendSticker} />}
          </div>
          <VoiceRecorder
            key={id}
            onSend={sendVoice}
            notify={notice}
            disabledReason={muted ? '禁言期间无法发送语音' : !client.imV2 ? '当前服务暂不支持语音' : undefined}
          />
          <span className="separator" />
          <div className="compose-entry">
            {!!draft.mentions?.length && <MentionHighlights draft={draft} area={area} />}
            <textarea
              rows={1}
              ref={area}
              placeholder={draft.file ? '给照片写点什么…' : '发消息…'}
              aria-label="消息内容"
              value={draft.text}
              aria-autocomplete="list"
              aria-controls={trigger && client.imV2 ? 'mention-options' : undefined}
              onSelect={(e) => {
                const el = e.currentTarget
                if (trigger && (el.selectionStart !== trigger.end || el.selectionEnd !== trigger.end))
                  setTrigger(undefined)
              }}
              onCompositionStart={() => {
                isComposing.current = true
                setTrigger(undefined)
              }}
              onCompositionEnd={(e) => {
                isComposing.current = false
                setTrigger(triggerAt({ ...draft, text: e.currentTarget.value }, e.currentTarget.selectionStart))
              }}
              onChange={(e) => {
                const { value, selectionStart } = e.currentTarget
                const result = editText(draft, value, selectionStart, isComposing.current)
                if (result.caret !== selectionStart) caret.current = result.caret
                change(result.next)
                setTrigger(isComposing.current ? undefined : triggerAt(result.next, result.caret))
                if (!compact && !muted && e.target.value.trim() && Date.now() - typing.current > 3000) {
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
          </div>
          {size > 1800 && <small className={size > 2000 ? 'danger' : ''}>{size}/2000</small>}
          <IconButton
            label="发送"
            className="send"
            disabled={!ready || size > 2000}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => void send()}
          >
            <ArrowUp size={22} strokeWidth={2.6} />
          </IconButton>
        </div>
      </div>
    </div>
  )
}
