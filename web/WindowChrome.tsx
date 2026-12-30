import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import { Minus, Square, X, Copy } from 'lucide-react'
import { native } from './model'
import './window.css'

type Mode = 'login' | 'register' | 'recover' | 'plaza'
type Bridge = EventTarget & { postMessage: (value: string) => void }
const desktop = native === 'windows'
export const host =
  desktop && location.origin === 'https://app.duckytwister.local'
    ? (window as Window & { chrome?: { webview?: Bridge } }).chrome?.webview
    : undefined
const edges = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const
type Command = Mode | 'state' | 'minimize' | 'maximize' | 'close' | 'drag' | `resize-${(typeof edges)[number]}`
const send = (action: Command) => host?.postMessage('ducky:window:' + action)
document.documentElement.dataset.native = native

export function setWindowMode(mode: Mode) {
  if (!desktop) return
  document.documentElement.dataset.mode = mode
  send(mode)
}

// WebView2 handles the native caption. On older runtimes, wait for the browser's
// drag threshold so a stationary click cannot enter the Win32 move loop.
export const captionEvents = {
  draggable: desktop,
  onDragStart(event: DragEvent) {
    event.preventDefault()
    if (document.documentElement.dataset.nativeDrag === 'false') send('drag')
  },
  onDoubleClick(event: MouseEvent) {
    if (document.documentElement.dataset.nativeDrag === 'false' && event.button === 0) send('maximize')
  },
}

function CaptionButton({
  action,
  label,
  children,
}: {
  action: 'minimize' | 'maximize' | 'close'
  label: string
  children: ReactNode
}) {
  const active = useRef<number | null>(null)
  const cancel = () => {
    active.current = null
  }
  useEffect(() => {
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', cancel)
    }
  }, [])
  return (
    <button
      className={action === 'close' ? 'window-close' : undefined}
      aria-label={label}
      title={label}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || active.current !== null) return
        event.currentTarget.setPointerCapture(event.pointerId)
        active.current = event.pointerId
      }}
      onPointerCancel={(event) => {
        if (active.current === event.pointerId) cancel()
      }}
      onLostPointerCapture={(event) => {
        if (active.current === event.pointerId) cancel()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') cancel()
      }}
      onPointerUp={(event) => {
        if (active.current !== event.pointerId) return
        cancel()
        // Pointer capture retargets pointerup even when released outside the button.
        const hit = document.elementFromPoint(event.clientX, event.clientY)
        if (event.button === 0 && event.currentTarget.contains(hit)) send(action)
      }}
      onClick={(event) => {
        // Keyboard and accessibility activations have no preceding pointer release.
        if (event.detail === 0) send(action)
      }}
    >
      {children}
    </button>
  )
}

export function WindowChrome() {
  const [maximized, maximize] = useState(false)
  useEffect(() => {
    if (!host) return
    const state = (e: Event) => {
      const data = (e as MessageEvent).data
      if (data?.type !== 'ducky:window' || typeof data.maximized !== 'boolean') return
      maximize(data.maximized)
      document.documentElement.dataset.nativeDrag = String(data.nativeDrag !== false)
    }
    host.addEventListener('message', state)
    send('state')
    return () => host.removeEventListener('message', state)
  }, [])
  if (!desktop) return null
  return (
    <>
      <div className="window-grip" aria-hidden="true" {...captionEvents} />
      <div className="window-controls" role="group" aria-label="窗口控制">
        <CaptionButton action="minimize" label="最小化">
          <Minus />
        </CaptionButton>
        <CaptionButton action="maximize" label={maximized ? '还原' : '最大化'}>
          {maximized ? <Copy /> : <Square />}
        </CaptionButton>
        <CaptionButton action="close" label="关闭窗口">
          <X />
        </CaptionButton>
      </div>
      {!maximized &&
        edges.map((dir) => (
          <div
            key={dir}
            aria-hidden="true"
            className={'window-edge edge-' + dir}
            onMouseDown={(event) => {
              if (event.button === 0) {
                event.preventDefault()
                send(`resize-${dir}`)
              }
            }}
          />
        ))}
    </>
  )
}
