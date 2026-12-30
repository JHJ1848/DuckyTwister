import { useEffect, useRef, useState } from 'react'
import { ImageOff } from 'lucide-react'
import type { Client, Message } from './model'
import { t } from './i18n'
import { PhotoView } from './ui'

// Scroll fast without queueing every intervening row on the network.
let active = 0
const queue = new Set<() => void>()
function schedule(start: () => Promise<void>) {
  const run = () => {
    queue.delete(run)
    active++
    void start().finally(() => {
      active--
      queue.values().next().value?.()
    })
  }
  if (active < 8) run()
  else queue.add(run)
  return () => {
    queue.delete(run)
  }
}

export function AlbumTile({
  client,
  message,
  micro,
  open,
}: {
  client: Client
  message: Message
  micro: boolean
  open: () => void
}) {
  const holder = useRef<HTMLSpanElement>(null)
  const [state, mark] = useState<'waiting' | 'ready' | 'failed'>('waiting')
  const [retry, again] = useState(0)
  const [inspect, focus] = useState(false)
  // A deliberate hover or keyboard focus can sharpen one item. Never prefetch the full image.
  useEffect(() => {
    if (!inspect || state !== 'ready' || !micro || !client.albumPreview || !holder.current) return
    const el = holder.current
    const abort = new AbortController()
    const timer = window.setTimeout(async () => {
      const timeout = window.setTimeout(() => abort.abort(), 8000)
      try {
        const detailed = await client.albumPreview!(message, false, abort.signal, false)
        if (abort.signal.aborted || !el.isConnected) return
        detailed.alt = message.user.name + ' · ' + t('图片')
        el.replaceChildren(detailed)
      } catch (e) {
        // A transient connection failure must not erase an already authorized preview.
        if ([401, 403, 404, 410].includes((e as { status?: number })?.status ?? 0) && !abort.signal.aborted) {
          el.replaceChildren()
          mark('failed')
        }
      } finally {
        clearTimeout(timeout)
      }
    }, 550)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [inspect, state, client, message.id, message.roomId, micro])
  useEffect(() => {
    if (!client.albumPreview || !holder.current) return
    const el = holder.current
    const controller = new AbortController()
    let timer = 0
    let cancel: (() => void) | undefined
    let disposed = false
    mark('waiting')
    function start() {
      if (disposed || cancel) return
      cancel = schedule(async () => {
        try {
          timer = window.setTimeout(() => {
            controller.abort()
            if (!disposed) mark('failed')
          }, 9000)
          const decoded = await client.albumPreview!(message, micro, controller.signal, retry > 0)
          if (disposed || controller.signal.aborted) return
          // Keep the very same decoded element on a hit, even across dialog remounts.
          const img = decoded.isConnected ? (decoded.cloneNode() as HTMLImageElement) : decoded
          img.alt = message.user.name + ' · ' + t('图片')
          el.replaceChildren(img)
          mark('ready')
        } catch {
          if (!disposed) mark('failed')
        } finally {
          clearTimeout(timer)
        }
      })
    }
    const observer = window.IntersectionObserver
      ? new IntersectionObserver(
          ([entry]) => {
            if (entry.isIntersecting) {
              observer?.disconnect()
              start()
            }
          },
          { root: el.closest('.resource-scroll'), rootMargin: '70px 0px' },
        )
      : undefined
    if (observer) observer.observe(el)
    else start()
    return () => {
      disposed = true
      clearTimeout(timer)
      observer?.disconnect()
      cancel?.()
      controller.abort()
      el.replaceChildren()
    }
  }, [client, message.id, message.roomId, message.clientId, micro, retry])
  if (!client.albumPreview) return <PhotoView client={client} message={message} open={open} />
  return (
    <button
      type="button"
      className={'chat-photo album-preview ' + state}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') focus(true)
      }}
      onPointerLeave={() => focus(false)}
      onFocus={(e) => {
        if (e.currentTarget.matches(':focus-visible')) focus(true)
      }}
      onBlur={() => focus(false)}
      aria-label={state === 'failed' ? t('重试加载图片') : t('查看大图')}
      onClick={() => (state === 'failed' ? again((n) => n + 1) : open())}
    >
      <span className="album-frame" ref={holder} />
      {state === 'failed' && (
        <span className="album-error">
          <ImageOff size={18} />
          {t('点击重试')}
        </span>
      )}
    </button>
  )
}
