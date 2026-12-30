import { useContext, useLayoutEffect, useRef } from 'react'
import { BackgroundContext } from './Background'
import { play } from './sounds'

export function egg(detail: 'catch' | 'feather') {
  window.dispatchEvent(new CustomEvent('ducky-egg', { detail }))
}

// Shared only by the composer strip and personal stickers. Native OS/file
// transfers stay separate: this loop never puts a local file on DataTransfer.
export function useSortHandle(
  version: unknown,
  vertical: boolean,
  onDrop: (from: number, to: number | 'remove') => void,
  canMove: (from: number, to: number) => boolean = () => true,
) {
  const audio = useContext(BackgroundContext)
  function cue(kind: 'hover' | 'release') {
    if (audio?.presence.dnd) return
    if (audio?.prefs.quiet) {
      const { start, end } = audio.prefs,
        now = new Date().toTimeString().slice(0, 5)
      if (start < end ? now >= start && now < end : now >= start || now < end) return
    }
    play(kind)
  }
  const cancel = useRef<() => void>(() => {})
  const latest = useRef({ onDrop, canMove })
  latest.current = { onDrop, canMove }
  useLayoutEffect(() => () => cancel.current(), [version])
  return (event: React.PointerEvent<HTMLElement>, from: number) => {
    if (!event.isPrimary || event.button !== 0) return
    const handle = event.currentTarget
    const list = handle.closest<HTMLElement>('[data-sort-list]')
    const root = handle.closest<HTMLElement>('[data-sort-root]')
    const source = handle.closest<HTMLElement>('[data-sort-item]')
    if (!list || !root || !source) return
    event.stopPropagation()
    cancel.current()
    delete handle.dataset.suppressClick
    const { pointerId, clientX: startX, clientY: startY } = event
    const touch = event.pointerType === 'touch'
    let x = startX,
      y = startY,
      drag = false,
      timer = 0,
      raf = 0,
      finished = false
    let target: HTMLElement | null = null,
      destination: number | 'remove' | null = null
    const ghost = document.createElement('div')
    ghost.className = 'ducky-sort-ghost'
    const preview = source.querySelector('img')
    if (preview) ghost.append(preview.cloneNode(false))
    else ghost.textContent = String(from + 1)
    function hit() {
      const node = document.elementFromPoint(x, y)
      const next = node?.closest<HTMLElement>('[data-sort-item],[data-sort-remove]') ?? null
      let index: number | 'remove' | null = null
      if (next && root!.contains(next)) {
        if (next.hasAttribute('data-sort-remove')) index = 'remove'
        else {
          const n = Number(next.dataset.sortItem)
          if (n !== from && latest.current.canMove(from, n)) index = n
        }
      }
      if (next === target && destination === index) return
      if (target) delete target.dataset.dropLine
      target = next
      destination = index
      if (next && index !== null) {
        next.dataset.dropLine = index === 'remove' ? 'remove' : index > from ? 'after' : 'before'
        cue('hover')
      }
    }
    function paint() {
      raf = 0
      if (!drag || finished) return
      ghost.style.transform = 'translate3d(' + (x + 10) + 'px,' + (y + 5) + 'px,0)'
      const rect = list!.getBoundingClientRect()
      const near = vertical ? y - rect.top : x - rect.left
      const far = vertical ? rect.bottom - y : rect.right - x
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom && Math.min(near, far) < 30) {
        const step = Math.ceil((30 - Math.min(near, far)) / 3) * (near < far ? -1 : 1)
        const prop = vertical ? 'scrollTop' : 'scrollLeft'
        const previous = list![prop]
        list![prop] += step
        if (list![prop] !== previous) raf = requestAnimationFrame(paint)
      }
      hit()
    }
    function begin() {
      if (finished || drag) return
      drag = true
      // Capturing the pointer can synthesize a click on the handle even after reordering.
      handle.dataset.suppressClick = 'true'
      source!.dataset.moving = 'true'
      root!.dataset.sorting = 'true'
      document.body.append(ghost)
      // The shared button handler already plays the initial press.
      paint()
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return
      x = e.clientX
      y = e.clientY
      if (!drag && Math.hypot(x - startX, y - startY) >= 6) {
        if (touch) {
          handle.dataset.suppressClick = 'true'
          stop()
          return
        }
        begin()
      }
      if (!drag) return
      e.preventDefault()
      if (!raf) raf = requestAnimationFrame(paint)
    }
    function end(e: PointerEvent) {
      if (e.pointerId !== pointerId) return
      if (!drag) return stop()
      e.preventDefault()
      x = e.clientX
      y = e.clientY
      hit()
      const final = destination
      stop()
      if (final !== null && source!.isConnected) {
        latest.current.onDrop(from, final)
        cue('release')
      }
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') back(e)
    }
    function back(e: Event) {
      e.preventDefault()
      e.stopImmediatePropagation()
      stop()
    }
    function interrupted(e: PointerEvent) {
      if (e.pointerId === pointerId) stop()
    }
    function stop() {
      if (finished) return
      finished = true
      clearTimeout(timer)
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', interrupted, true)
      window.removeEventListener('blur', stop)
      document.removeEventListener('visibilitychange', stop)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('duckytwister-back', back, true)
      handle.removeEventListener('lostpointercapture', interrupted)
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
      if (target) delete target.dataset.dropLine
      delete source!.dataset.moving
      delete root!.dataset.sorting
      ghost.remove()
      cancel.current = () => {}
    }
    cancel.current = stop
    handle.setPointerCapture(pointerId)
    handle.addEventListener('lostpointercapture', interrupted)
    window.addEventListener('pointermove', move, { capture: true, passive: false })
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', interrupted, true)
    window.addEventListener('blur', stop)
    document.addEventListener('visibilitychange', stop)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('duckytwister-back', back, true)
    if (touch) timer = window.setTimeout(begin, 300)
  }
}
