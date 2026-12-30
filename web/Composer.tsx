import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Smile, X, WifiOff } from 'lucide-react'
import type { Client, Message, Mention, Post, Quote, Sticker, User } from './model'
import { offsetAt, useComposerHeight, useTyping } from './MediaComposer'
import { cache, day, time, uuid, errorText, quote } from './model'
import { MediaPicker, MediaTray, addMedia, hasMedia, type MediaDraft } from './MediaPicker'
import { IconButton } from './ui'
import { StickerPanel } from './StickerPanel'
import { VoiceRecorder } from './Voice'
import { editText, MentionHighlights, MentionMenu, replaceText, triggerAt, type Trigger } from './Mentions'
import type { Rooms } from './useRooms'

export type Draft = MediaDraft & {
  text: string
  mentions?: Mention[]
  replyTo?: Quote
  clientId?: string
  missing?: boolean
}
export type Drafts = Map<number, Draft>
// File handles live only for this authenticated client. Switching conversations
// remounts Composer but must not share attachments with the next account.
const accountDrafts = new WeakMap<Client, Drafts>()
export function forgetDraft(client: Client, id: number) {
  accountDrafts.get(client)?.delete(id)
  cache.remove(client.key + 'draft:' + id)
  const legacy = client.key + 'draft'
  if (cache.get<{ roomId?: number } | null>(legacy, null)?.roomId === id) cache.remove(legacy)
}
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
  onQuote?: (message: Message) => void
  mention?: User
  clearMention?: () => void
  recent?: User[]
  reply?: Quote
  clearReply: () => void
  drop?: File | File[]
  sendBatch: (posts: Post[]) => boolean
  clearDrop: () => void
  sent: (post: Post) => boolean
}

export function Composer({
  chat,
  drafts: initial,
  compact,
  onQuote,
  mention,
  clearMention,
  recent,
  reply,
  clearReply,
  drop,
  clearDrop,
  sent,
  sendBatch,
}: Props) {
  const { client, active, notice, link, status } = chat,
    id = active!.id
  const legacy = client.key + 'draft'
  const key = legacy + ':' + id
  const drafts = accountDrafts.get(client) ?? initial
  accountDrafts.set(client, drafts)
  const [draft, update] = useState<Draft>(() => {
    const restored = drafts.get(id) || restore(cache.get(key, null) ? key : legacy, id)
    drafts.set(id, restored)
    return restored
  })
  useEffect(() => {
    const prior = cache.get<{ roomId?: number } | null>(legacy, null)
    if (prior?.roomId === id && (cache.get(key, null) || cache.set(key, prior))) cache.remove(legacy)
  }, [legacy, id, key])
  const [now, tick] = useState(Date.now)
  const until = Math.max(chat.me.mutedUntil || 0, active?.mutedUntil || 0)
  const muted = until > now
  const revision = useRef(chat.revision)
  const mounted = useRef(true)
  useLayoutEffect(() => {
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
  const [mine, setMine] = useState(false)
  const voiceEntry = useRef<() => void>(null)
  const area = useRef<HTMLTextAreaElement>(null),
    tool = useRef<HTMLDivElement>(null)
  const signal = useTyping(chat, muted)
  const { height, control } = useComposerHeight()
  const isComposing = useRef(false),
    posting = useRef(false)
  const ready = !!(draft.text.trim() || hasMedia(draft)) && !draft.missing && !muted
  const size = Array.from(draft.text).length
  const storeDraft = useCallback(
    (next: Draft) => {
      if (!mounted.current) return
      drafts.set(id, next)

      // Never persist quoted text or image data. Restored partial drafts require
      // an explicit choice before sending without the original attachment.
      if (next.text || hasMedia(next) || next.clientId) {
        if (
          !cache.set(key, {
            roomId: id,
            text: next.text,
            mentions: next.mentions,
            clientId: next.clientId,
            missing: !!(hasMedia(next) || next.replyTo || next.missing),
          })
        ) {
          cache.remove(key)
          notice('本机空间不足，草稿只保留到本次关闭')
        }
      } else cache.remove(key)
      update(next)
    },
    [drafts, id, key, legacy, notice],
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
    if (emojis) return // Keep textarea and panel anchors fixed while inserting.
    const fit = () => {
      el.style.height = 'auto'
      el.style.height =
        Math.max(matchMedia('(min-width:760px)').matches ? height : 40, Math.min(144, el.scrollHeight)) + 'px'
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [draft.text, emojis, height])
  const emojiRange = useRef<[number, number]>([0, 0])
  function toggleEmoji() {
    const el = area.current!
    if (!emojis) {
      emojiRange.current = [el.selectionStart, el.selectionEnd]
      el.blur()
      setTrigger(undefined)
    }
    setMine(false)
    setEmojis(!emojis)
  }
  useEffect(() => {
    if (!emojis) return
    const outside = (e: Event) => {
      if (!tool.current?.contains(e.target as Node)) setEmojis(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEmojis(false)
        if (matchMedia('(pointer:fine)').matches) focus()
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
  const waiting = status === 'connecting' ? '正在连接…' : status === 'down' ? '正在重连…' : undefined
  const mentionIssue = muted
    ? '禁言期间无法提及成员'
    : (waiting ??
      (chat.directoryIssue || undefined) ??
      (!client.imV2 ? '服务未启用提及，请重试连接或联系管理员' : undefined))
  const fileIssue = muted
    ? '禁言期间无法发送附件'
    : (waiting ?? (!client.imV4 ? '服务未启用文件与原图，请重试连接或联系管理员' : undefined))
  const picker = { media: draft, change, notice, enabled: !fileIssue, fileIssue }
  const add = useCallback(
    (files: File[]) => {
      const current = drafts.get(id)
      if (!current || posting.current) return
      addMedia({ media: current, change, notice, enabled: !fileIssue, fileIssue }, files, 'mixed')
    },
    [drafts, id, change, notice, fileIssue],
  )
  useEffect(() => {
    if (drop) {
      add(Array.isArray(drop) ? drop : [drop])
      clearDrop()
    }
  }, [drop, add, clearDrop])
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || document.querySelector('dialog[open]') || e.target instanceof HTMLInputElement)
        return
      const files = Array.from(e.clipboardData?.files || [])
      if (files.length) {
        e.preventDefault()
        add(files)
      }
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [add])
  const caret = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (caret.current === null) return
    const el = area.current!
    el.setSelectionRange(caret.current, caret.current)
    if (emojis && caret.current === el.value.length) el.scrollTop = el.scrollHeight
    caret.current = null
  }, [draft, emojis])
  const insert = useCallback(
    (value: string, user?: User, range?: Trigger) => {
      const el = area.current!
      const current = drafts.get(id)!
      if (user && !client.imV2) return notice('当前服务暂不支持提及')
      const [left, right] = user ? [el.selectionStart, el.selectionEnd] : emojiRange.current
      const result = replaceText(current, range?.start ?? left, range?.end ?? right, value, user)
      if ((result.next.mentions?.length ?? 0) > 20) return notice('每条消息最多提及 20 次')
      caret.current = result.caret
      change(result.next)
      signal(result.next.text)
      if (user) {
        setEmojis(false)
        focus()
      } else {
        emojiRange.current = [result.caret, result.caret]
      }
      setTrigger(undefined)
    },
    [change, drafts, id, client, notice, signal],
  )
  // The four entry points all resolve identity in the current room, never by nickname.
  const queryVersion = useRef(0)
  useLayoutEffect(
    () => () => {
      ++queryVersion.current
    },
    [id, chat.handshake, chat.revision, mentionIssue],
  )
  const requestMention = useCallback(
    async (userId: number, range?: Trigger) => {
      const el = area.current
      if (!el || !mounted.current) return
      if (mentionIssue) return notice(mentionIssue)
      if (!Number.isSafeInteger(userId) || userId <= 0) return notice('该用户目前不可见')
      if (userId === chat.me.id) return notice('不能提及自己')
      const seq = ++queryVersion.current
      const prior = drafts.get(id)
      const at = range ?? { start: el.selectionStart, end: el.selectionEnd, query: '' }
      const valid = () => mounted.current && queryVersion.current === seq && drafts.get(id) === prior
      try {
        const user = await client.lookup(id, userId)
        if (!valid()) return
        if (!user || user.id !== userId) return notice('该用户目前不可见')
        insert('@' + user.name + ' ', user, at)
      } catch (e) {
        if (valid()) {
          chat.directoryError(e)
          notice(errorText(e))
        }
      }
    },
    [chat.directoryError, mentionIssue, client, chat.me.id, drafts, id, insert, notice],
  )
  useLayoutEffect(() => {
    if (!mention) return
    void requestMention(mention.id)
    clearMention?.()
  }, [mention, clearMention, requestMention])
  function sendSticker(item: Sticker | string) {
    if (muted || !client.imV3) {
      notice(muted ? '禁言期间无法发送表情' : '当前服务暂不支持贴纸')
      return false
    }
    const replyTo = drafts.get(id)?.replyTo
    const data = typeof item === 'string' ? { officialSticker: item } : { stickerId: item.id, sticker: item }
    const accepted = sent({ clientId: uuid(), text: '', replyTo, ...data })
    if (accepted) signal('')
    if (accepted && replyTo) change({ replyTo: undefined })
    return accepted
  }
  function sendVoice(file: File, duration: number) {
    if (muted || !client.imV2 || status !== 'up' || !mounted.current) {
      notice(muted ? '禁言期间无法发送语音' : status !== 'up' ? '连接后才能录音' : '当前服务暂不支持语音')
      return false
    }
    const current = drafts.get(id)
    if (!current) {
      notice('会话已变更，语音未发送。请重新打开会话')
      return false
    }
    const { replyTo, mentions, text } = current
    // A reply addressed using “@ 对方” may accompany a voice message. Keep
    // unrelated text and photo drafts private until their own send action.
    const author = mentions?.[0]
    const addressed =
      author &&
      mentions?.length === 1 &&
      author.userId === replyTo?.user.id &&
      !hasMedia(current) &&
      !current.missing &&
      text.trim() === text.slice(author.start, author.end)
    const accepted = sent({
      clientId: uuid(),
      text: addressed ? text.trim() : '',
      mentions: addressed ? [{ userId: author.userId, start: 0, end: author.end - author.start }] : undefined,
      voice: { file, duration, mime: file.type },
      replyTo,
    })
    if (accepted) signal('')
    if (accepted && addressed) storeDraft({ text: '' })
    else if (accepted && replyTo) change({ replyTo: undefined })
    return accepted
  }
  function send() {
    if (!ready || posting.current) return
    if (drafts.get(id) !== draft) {
      notice('会话已刷新，消息未发送。请检查草稿后重试')
      return
    }
    if (size > 2000) return notice('每条消息最多 2,000 字')
    posting.current = true
    try {
      const leading = draft.text.length - draft.text.trimStart().length
      const mentions = draft.mentions?.map((m) => ({ ...m, start: m.start - leading, end: m.end - leading }))
      if (mentions?.length && mentionIssue) return notice(mentionIssue)
      const first = {
        clientId: draft.clientId || uuid(),
        text: draft.text.trim(),
        mentions,
        replyTo: draft.replyTo,
      }
      if (draft.attachments?.length) {
        if (fileIssue && (draft.original || draft.attachments.some((item) => !item.photo)))
          return notice(fileIssue)
        const posts = draft.attachments.map(({ file, photo }, i) => ({
          ...(i === 0 ? first : { clientId: uuid(), text: '' }),
          ...(photo ? { source: { file, original: !!draft.original, compact } } : { document: file }),
        }))
        if (!sendBatch(posts)) return
      } else if (!sent(first)) return
      signal('')
      setTrigger(undefined)
      storeDraft({ text: '' })
      setEmojis(false)
      if (matchMedia('(pointer:fine)').matches) focus()
    } finally {
      posting.current = false
    }
  }
  const [hover, mark] = useState<'member' | 'quote'>()
  function target(e: React.DragEvent) {
    const types = e.dataTransfer.types
    return types.includes('application/x-ducky-user')
      ? 'member'
      : types.includes('application/x-ducky-message')
        ? 'quote'
        : undefined
  }
  async function accept(e: React.DragEvent) {
    const role = target(e)
    if (!role) return
    e.preventDefault()
    e.stopPropagation()
    mark(undefined)
    const item = Number(
      e.dataTransfer.getData(role === 'member' ? 'application/x-ducky-user' : 'application/x-ducky-message'),
    )
    if (!Number.isSafeInteger(item) || item <= 0) return
    const current = drafts.get(id)
    const valid = () => mounted.current && drafts.get(id) === current
    try {
      if (role === 'member') {
        const point = offsetAt(area.current!, e.clientX, e.clientY)
        // Dropping inside an existing tag must not replace the person already mentioned.
        const offset = current?.mentions?.find((m) => m.start < point && point < m.end)?.end ?? point
        void requestMention(item, { start: offset, end: offset, query: '' })
      } else {
        const page = await client.history(id, { ids: String(item) })
        if (!valid()) return
        const message = page.messages.find((m) => m.id === item && m.roomId === id && !m.recalled)
        if (!message) return notice('这条消息已无法引用')
        if (onQuote) onQuote(message)
        else {
          change({ replyTo: quote(message) })
          focus()
        }
      }
    } catch (error) {
      if (valid()) notice(errorText(error))
    }
  }
  useEffect(() => {
    if (!hover) return
    const reset = () => mark(undefined)
    window.addEventListener('dragend', reset)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('dragend', reset)
      window.removeEventListener('blur', reset)
    }
  }, [hover])
  return (
    <div
      className="composer-wrap"
      onDragOver={(e) => {
        const role = target(e)
        if (!role) return
        e.preventDefault()
        e.stopPropagation()
        if (
          role === 'member' &&
          (mentionIssue || e.dataTransfer.types.includes('application/x-ducky-user-' + chat.me.id))
        ) {
          e.dataTransfer.dropEffect = 'none'
          mark(undefined)
          return
        }
        e.dataTransfer.dropEffect = 'copy'
        mark(role)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) mark(undefined)
      }}
      onDrop={accept}
    >
      {hover && !(hover === 'member' && mentionIssue) && (
        <div className="composer-drop-hint">{hover === 'member' ? '松开提及成员' : '松开引用消息'}</div>
      )}
      {status === 'down' && (
        <button
          className="connection"
          onClick={() => {
            link.current?.retry()
          }}
        >
          <WifiOff size={15} />
          连接已断开，正在重连 · 点击重试
        </button>
      )}
      {status === 'up' && chat.directoryIssue && (
        <div className="send-status" role="status">
          {chat.directoryIssue}
          <button type="button" className="text-btn" onClick={() => link.current?.retry()}>
            重新连接
          </button>
        </div>
      )}
      {status === 'up' && (!client.imV2 || !client.imV4) && (
        <div className="send-status" role="status">
          {!client.imV2 && !client.imV4
            ? '服务未启用语音、提及、文件与原图'
            : !client.imV2
              ? '服务未启用语音与提及'
              : '服务未启用文件与原图'}
          <button type="button" className="text-btn" onClick={() => link.current?.retry()}>
            重新连接
          </button>
        </div>
      )}
      {muted && (
        <p className="send-status" role="status">
          已禁言至 {day(until)} {time(until)}，仍可浏览当前会话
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
          issue={mentionIssue}
          choose={(user) => void requestMention(user.id, trigger)}
        />
      )}
      <div className="composer">
        {control}
        {draft.replyTo && (
          <div className="quote-draft">
            <span>
              <b>{(chat.profiles.get(draft.replyTo.user.id) || draft.replyTo.user).name}</b>
              {draft.replyTo.fileName
                ? draft.replyTo.fileName + ' '
                : draft.replyTo.officialSticker || draft.replyTo.stickerId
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
                    void requestMention(user.id)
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
        <MediaTray {...picker} compact={compact} />
        <div
          className={emojis ? 'compose-row picker-open' : 'compose-row'}
          data-has-content={!!draft.text.trim() || hasMedia(draft)}
        >
          <MediaPicker {...picker} openVoice={() => voiceEntry.current?.()} />
          <div
            onDrop={(e) => {
              if (e.dataTransfer.types.includes('application/x-ducky-message')) {
                e.preventDefault()
                e.stopPropagation()
                mark(undefined)
              }
            }}
            className="emoji-tool"
            ref={tool}
            onDragEnter={(e) => {
              if (emojis || !client.imV3 || !e.dataTransfer.types.includes('application/x-ducky-message'))
                return
              setMine(true)
              setEmojis(true)
              mark(undefined)
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-ducky-message')) {
                e.preventDefault()
                e.stopPropagation()
              }
            }}
          >
            <IconButton label="表情" aria-expanded={emojis} onClick={toggleEmoji}>
              <Smile />
            </IconButton>
            {emojis && <StickerPanel initialMine={mine} chat={chat} insert={insert} send={sendSticker} />}
          </div>
          <VoiceRecorder
            entry={voiceEntry}
            key={client.key + ':' + id}
            scope={client.key + ':' + id}
            onSend={sendVoice}
            notify={notice}
            disabledReason={
              muted
                ? '禁言期间无法发送语音'
                : status !== 'up'
                  ? '连接后才能录音'
                  : !client.imV2
                    ? '服务未启用语音，请重试连接或联系管理员'
                    : undefined
            }
          />
          <span className="separator" />
          <div className="compose-entry">
            {!!draft.mentions?.length && <MentionHighlights draft={draft} area={area} />}
            <textarea
              rows={1}
              ref={area}
              inputMode={emojis ? 'none' : 'text'}
              placeholder={
                draft.attachments?.some((item) => !item.photo)
                  ? '添加文件说明…'
                  : hasMedia(draft)
                    ? '给照片写点什么…'
                    : '发消息…'
              }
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
                signal(result.next.text)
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
