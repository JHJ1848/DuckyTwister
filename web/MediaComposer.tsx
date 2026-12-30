import { useEffect, useRef, useState } from 'react'
import { cache } from './model'
import type { Rooms } from './useRooms'
import { useBackground } from './visibility'

export function useTyping(chat: Rooms, muted: boolean) {
  const { link, status } = chat
  const room = chat.active!.id
  const hidden = useBackground()
  const last = useRef(0)
  const idle = useRef(0)
  const starting = useRef(0)
  function stop() {
    clearTimeout(idle.current)
    clearTimeout(starting.current)
    starting.current = 0
    if (last.current) link.current?.typing(room, false)
    last.current = 0
  }
  useEffect(() => stop, [room, status, muted, hidden])
  return (value: string) => {
    if (!value.trim() || muted || hidden || status !== 'up') return stop()
    const now = Date.now()
    if (!last.current) {
      // Coalesce paste-and-send and IME commits into the outgoing message.
      if (!starting.current)
        starting.current = window.setTimeout(() => {
          starting.current = 0
          link.current?.typing(room, true)
          last.current = Date.now()
        }, 90)
    } else if (now - last.current >= 2400) {
      link.current?.typing(room, true)
      last.current = now
    }
    clearTimeout(idle.current)
    idle.current = window.setTimeout(stop, 3600)
  }
}

// The native caret APIs do not return an offset inside a textarea on every
// WebView. Match the rendered text once, at drop time, with an inert mirror.
export function offsetAt(el: HTMLTextAreaElement, x: number, y: number) {
  const bounds = el.getBoundingClientRect()
  if (!el.value || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom)
    return el.selectionStart
  const mirror = document.createElement('div')
  const style = getComputedStyle(el)
  Object.assign(mirror.style, {
    position: 'fixed',
    left: bounds.left + 'px',
    top: bounds.top + 'px',
    width: el.clientWidth + 'px',
    height: el.clientHeight + 'px',
    margin: 0,
    padding: style.padding,
    boxSizing: 'border-box',
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    whiteSpace: style.whiteSpace,
    wordBreak: style.wordBreak,
    overflowWrap: style.overflowWrap,
    textAlign: style.textAlign,
    direction: style.direction,
    overflow: 'hidden',
    zIndex: '2147483647',
    opacity: '0',
    userSelect: 'text',
  })
  mirror.textContent = el.value
  mirror.setAttribute('aria-hidden', 'true')
  document.body.append(mirror)
  mirror.scrollTop = el.scrollTop
  try {
    const position = document.caretPositionFromPoint?.(x, y)
    const range = document.caretRangeFromPoint?.(x, y)
    if (position?.offsetNode === mirror.firstChild) return position.offset
    if (range?.startContainer === mirror.firstChild) return range.startOffset
    return el.selectionStart
  } finally {
    mirror.remove()
  }
}

const sizeKey = 'composerHeight'
const clamp = (n: number) => Math.max(40, Math.min(144, Math.floor(window.innerHeight * 0.24), Math.round(n)))
export function useComposerHeight() {
  const [height, setHeight] = useState(() => clamp(cache.get(sizeKey, 40)))
  const [resizing, mark] = useState(false)
  const cancel = useRef<() => void>(() => {})
  useEffect(() => () => cancel.current(), [])
  function commit(value: number) {
    setHeight(clamp(value))
    cache.set(sizeKey, clamp(value))
  }
  const control = (
    <div
      role="separator"
      className="compose-resizer"
      aria-label="调整输入区高度"
      title="拖动调整高度，双击恢复"
      aria-valuemin={40}
      aria-valuemax={144}
      aria-valuenow={height}
      aria-orientation="horizontal"
      tabIndex={0}
      onKeyDown={(e) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        commit(e.key === 'Home' ? 40 : e.key === 'End' ? 144 : height + (e.key === 'ArrowUp' ? 12 : -12))
      }}
      onDoubleClick={() => commit(40)}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        const { clientY, pointerId, currentTarget: el } = e
        el.setPointerCapture(pointerId)
        let next = height
        function move(ev: PointerEvent) {
          if (ev.pointerId !== pointerId) return
          next = clamp(height + clientY - ev.clientY)
          mark(true)
          setHeight(next)
        }
        function finish() {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          window.removeEventListener('pointercancel', abort)
          window.removeEventListener('blur', abort)
          window.removeEventListener('keydown', key)
          window.removeEventListener('duckytwister-back', abort)
          if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
          mark(false)
          cancel.current = () => {}
        }
        function up(ev: PointerEvent) {
          if (ev.pointerId === pointerId) {
            commit(next)
            finish()
          }
        }
        function abort() {
          setHeight(height)
          finish()
        }
        function key(ev: KeyboardEvent) {
          if (ev.key === 'Escape') abort()
        }
        cancel.current = abort
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
        window.addEventListener('pointercancel', abort)
        window.addEventListener('blur', abort)
        window.addEventListener('keydown', key)
        window.addEventListener('duckytwister-back', abort)
      }}
    >
      {resizing && <span>{height} px</span>}
    </div>
  )
  return { height, control }
}
