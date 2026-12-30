import { useEffect, useState } from 'react'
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

export function WindowChrome() {
  const [maximized, maximize] = useState(false)
  const [nativeDrag, setNativeDrag] = useState(true)
  useEffect(() => {
    if (!host) return
    const state = (e: Event) => {
      const data = (e as MessageEvent).data
      if (data?.type !== 'ducky:window' || typeof data.maximized !== 'boolean') return
      maximize(data.maximized)
      setNativeDrag(data.nativeDrag !== false)
    }
    host.addEventListener('message', state)
    send('state')
    return () => host.removeEventListener('message', state)
  }, [])
  if (!desktop) return null
  return (
    <>
      <div
        className="window-grip"
        aria-hidden="true"
        onMouseDown={
          nativeDrag
            ? undefined
            : (event) => {
                if (event.button === 0) send(event.detail > 1 ? 'maximize' : 'drag')
              }
        }
      />
      <div className="window-controls" role="group" aria-label="窗口控制">
        <button aria-label="最小化" title="最小化" onClick={() => send('minimize')}>
          <Minus />
        </button>
        <button
          aria-label={maximized ? '还原' : '最大化'}
          title={maximized ? '还原' : '最大化'}
          onClick={() => send('maximize')}
        >
          {maximized ? <Copy /> : <Square />}
        </button>
        <button className="window-close" aria-label="关闭窗口" title="关闭窗口" onClick={() => send('close')}>
          <X />
        </button>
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
