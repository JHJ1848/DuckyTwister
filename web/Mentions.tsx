import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { CornerDownLeft, X } from 'lucide-react'
import type { Member, Mention, User } from './model'
import type { Rooms } from './useRooms'
import { Avatar, IconButton } from './ui'
import './mention.css'

type TextDraft = { text: string; mentions?: Mention[] }
export type Trigger = { start: number; end: number; query: string }

// Native textarea offsets are UTF-16 code units. Treat pasted @names as text;
// only an explicit member selection can add a new association.
export function replaceText(draft: TextDraft, start: number, end: number, value: string, user?: User) {
  const spans = draft.mentions || []
  for (const m of spans) {
    if (m.start < end && m.end > start) {
      start = Math.min(start, m.start)
      end = Math.max(end, m.end)
    }
  }
  const delta = value.length - (end - start)
  const mentions = spans.filter((m) => m.end <= start)
  if (user) mentions.push({ userId: user.id, start, end: start + 1 + user.name.length })
  for (const m of spans) {
    if (m.start >= end) mentions.push({ ...m, start: m.start + delta, end: m.end + delta })
  }
  return {
    next: {
      text: draft.text.slice(0, start) + value + draft.text.slice(end),
      mentions: mentions.length ? mentions : undefined,
    },
    caret: start + value.length,
  }
}

export function editText(draft: TextDraft, value: string, caret: number, composing: boolean) {
  if (!draft.mentions?.length) return { next: { text: value, mentions: undefined }, caret }
  const old = draft.text
  if (old === value) return { next: draft, caret }
  let start = 0,
    a = old.length,
    b = value.length
  while (start < caret && start < a && old[start] === value[start]) start++
  while (a > start && b > caret && old[a - 1] === value[b - 1]) {
    a--
    b--
  }
  // IMEs own the composing range. Drop an edited tag without disturbing that range.
  if (composing) {
    const delta = value.length - old.length
    const mentions = draft.mentions
      .filter((m) => m.end <= start || m.start >= a)
      .map((m) => (m.end <= start ? m : { ...m, start: m.start + delta, end: m.end + delta }))
    return { next: { text: value, mentions }, caret }
  }
  return replaceText(draft, start, a, value.slice(start, b))
}

export function triggerAt(draft: TextDraft, end: number): Trigger | undefined {
  if (end === 0) return
  const start = draft.text.lastIndexOf('@', end - 1)
  if (start < 0 || end - start > 49 || draft.mentions?.some((m) => m.start <= start && start < m.end)) return
  const query = draft.text.slice(start + 1, end)
  if (!/\s/.test(query)) return { start, end, query }
}

export function MentionHighlights({
  draft,
  area,
}: {
  draft: TextDraft
  area: RefObject<HTMLTextAreaElement | null>
}) {
  const mirror = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const input = area.current!
    const el = mirror.current!
    const sync = () => {
      el.style.width = input.clientWidth + 'px'
      el.scrollTop = input.scrollTop
    }
    const resize = new ResizeObserver(sync)
    resize.observe(input)
    sync()
    input.addEventListener('scroll', sync)
    return () => {
      resize.disconnect()
      input.removeEventListener('scroll', sync)
    }
  }, [area])
  const { text, mentions = [] } = draft
  return (
    <div className="mention-highlights" ref={mirror} aria-hidden="true">
      {mentions.map((m, i) => (
        <Fragment key={m.start}>
          {text.slice(mentions[i - 1]?.end ?? 0, m.start)}
          <mark>{text.slice(m.start, m.end)}</mark>
        </Fragment>
      ))}
      {text.slice(mentions.at(-1)?.end)}
      {'\u200b'}
    </div>
  )
}

type MenuProps = {
  issue?: string
  chat: Rooms
  recent?: User[]
  area: RefObject<HTMLTextAreaElement | null>
  query: string
  close: () => void
  choose: (user: User) => void
}

export function MentionMenu({ issue, chat, recent, area, query, close, choose }: MenuProps) {
  const { client, me, active, members, profiles, revision } = chat
  const roomId = active!.id
  const [remote, setRemote] = useState<Member[]>([])
  const [index, setIndex] = useState(0)
  const [visible, show] = useState(40)
  const [after, setAfter] = useState(0)
  const [state, setState] = useState<'loading' | 'more' | 'done' | 'error'>('loading')
  const panel = useRef<HTMLDivElement>(null)
  const supported = !issue && !!client.imV2
  useEffect(() => {
    if (!supported) return
    const controller = new AbortController()
    const timer = window.setTimeout(
      async () => {
        try {
          const rows = await client.members(roomId, query, after, controller.signal)
          if (controller.signal.aborted) return
          setRemote((old) => (after ? old.concat(rows) : rows))
          setState(rows.length >= 40 ? 'more' : 'done')
        } catch (e) {
          if (!controller.signal.aborted) {
            chat.directoryError(e)
            setState('error')
          }
        }
      },
      after ? 0 : 145,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [client, roomId, query, after, revision, supported, chat.directoryError])

  const candidates = useMemo(() => {
    const result: { user: User; group: string }[] = []
    const seen = new Set([me.id])
    const matches = new Set(remote.map((u) => u.id))
    const q = query.toLowerCase()
    function add(u: User, group: string) {
      const user = profiles.get(u.id) || u
      if (user.id <= 0 || seen.has(user.id) || (!matches.has(user.id) && !user.name.toLowerCase().includes(q)))
        return
      seen.add(user.id)
      result.push({ user, group })
    }
    recent?.slice(0, 8).forEach((u) => add(u, '最近互动'))
    members?.filter((u) => u.online).forEach((u) => add(u, '在线'))
    remote.forEach((u) => add(u, u.online ? '在线' : '离线'))
    return result
  }, [me.id, members, profiles, recent, remote, query])
  const items = candidates.slice(0, visible)
  const current = Math.min(index, Math.max(0, items.length - 1))
  useLayoutEffect(() => {
    const input = area.current!
    const outside = (e: Event) => {
      if (e.target !== input && !panel.current?.contains(e.target as Node)) close()
    }
    const dismiss = (e: Event) => {
      e.preventDefault()
      close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') return dismiss(e)
      if (!supported || !items.length || e.shiftKey || e.ctrlKey || e.metaKey) return
      if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Enter') choose(items[current].user)
      else setIndex((current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
    }
    if (supported && items.length) input.setAttribute('aria-activedescendant', 'mention-opt-' + current)
    input.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside)
    window.addEventListener('duckytwister-back', dismiss)
    return () => {
      input.removeAttribute('aria-activedescendant')
      input.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('duckytwister-back', dismiss)
    }
  }, [area, choose, close, current, items, supported])
  useLayoutEffect(() => {
    panel.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [current])
  return (
    <div ref={panel} className="mention-pop" onMouseDown={(e) => e.preventDefault()}>
      <div className="mention-head">
        <strong>提及成员</strong>
        <span>↑ ↓ 选择　Enter 确认</span>
        <IconButton label="关闭提及" onClick={close}>
          <X size={15} />
        </IconButton>
      </div>
      {!supported ? (
        <p>{issue || '当前服务暂不支持提及，可发送普通文字'}</p>
      ) : (
        <>
          <div role="listbox" id="mention-options" aria-label="提及成员" className="mention-list">
            {items.map(({ user, group }, i) => (
              <button
                type="button"
                key={user.id}
                role="option"
                id={'mention-opt-' + i}
                aria-selected={i === current}
                onClick={() => choose(user)}
                onPointerMove={(e) => {
                  if (e.pointerType === 'mouse') setIndex(i)
                }}
              >
                <Avatar user={user} size={30} />
                <strong>{user.name}</strong>
                <span>{group}</span>
                {i === current && <CornerDownLeft size={14} />}
              </button>
            ))}
            {(state === 'more' || candidates.length > visible) && (
              <button
                type="button"
                className="mention-more"
                onClick={() => {
                  show((count) => count + 40)
                  if (candidates.length > visible) return
                  setState('loading')
                  setAfter(remote.at(-1)!.id)
                }}
              >
                更多成员
              </button>
            )}
          </div>
          {state === 'error' ? (
            <p role="status">暂时无法查询其他成员</p>
          ) : (
            !items.length && <p role="status">{state === 'loading' ? '查找中…' : '没有匹配的成员'}</p>
          )}
        </>
      )}
    </div>
  )
}
