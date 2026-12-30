import { useEffect, useRef, useState } from 'react'
import { ImageOff, RefreshCw } from 'lucide-react'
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

function isLongImage(width: number, height: number) {
  return width > 0 && height > 0 && Math.max(width / height, height / width) > 3
}

export function AlbumTile({
  client,
  message,
  micro,
  settled = true,
  imageSize,
  open,
}: {
  client: Client
  message: Message
  micro: boolean
  settled?: boolean
  imageSize?: (id: number, width: number, height: number) => void
  open: () => void
}) {
  const holder = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [state, mark] = useState<'waiting' | 'ready' | 'failed'>('waiting')
  const [retry, again] = useState(0)
  const [sharpened, setSharpened] = useState(!micro)
  const [upgradeFailed, failUpgrade] = useState(false)
  const [upgradeRetry, retryUpgrade] = useState(0)
  const [longImage, markLong] = useState(() =>
    isLongImage(message.image?.width ?? 0, message.image?.height ?? 0),
  )

  useEffect(() => {
    const el = holder.current
    if (!el) return
    if (!window.IntersectionObserver) {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { root: el.closest('.resource-scroll'), rootMargin: '32px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [message.id, message.roomId])

  useEffect(() => {
    if (!visible || state !== 'waiting' || !client.albumPreview || !holder.current) return
    const el = holder.current
    const controller = new AbortController()
    let timer = 0
    let cancel: (() => void) | undefined
    let disposed = false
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
          const img = decoded.isConnected ? (decoded.cloneNode() as HTMLImageElement) : decoded
          img.alt = message.user.name + ' · ' + t('图片')
          el.replaceChildren(img)
          if (imageSize) imageSize(message.id, img.naturalWidth, img.naturalHeight)
          markLong(isLongImage(img.naturalWidth, img.naturalHeight))
          setSharpened(!micro)
          failUpgrade(false)
          mark('ready')
        } catch (reason) {
          if (!disposed && !controller.signal.aborted) mark('failed')
        } finally {
          clearTimeout(timer)
        }
      })
    }
    start()
    return () => {
      disposed = true
      clearTimeout(timer)
      cancel?.()
      controller.abort()
    }
  }, [visible, state, client, message.id, message.roomId, message.clientId, micro, retry, imageSize])

  useEffect(() => {
    if (!visible || !settled || !micro || sharpened || state !== 'ready' || !client.albumPreview || !holder.current)
      return
    const el = holder.current
    const controller = new AbortController()
    let timer = 0
    let cancel: (() => void) | undefined
    let disposed = false
    let timedOut = false
    cancel = schedule(async () => {
      try {
        timer = window.setTimeout(() => {
          timedOut = true
          controller.abort()
        }, 8000)
        const detailed = await client.albumPreview!(message, false, controller.signal, upgradeRetry > 0)
        if (disposed || controller.signal.aborted || !el.isConnected) return
        const img = detailed.isConnected ? (detailed.cloneNode() as HTMLImageElement) : detailed
        img.alt = message.user.name + ' · ' + t('图片')
        el.replaceChildren(img)
        if (imageSize) imageSize(message.id, img.naturalWidth, img.naturalHeight)
        markLong(isLongImage(img.naturalWidth, img.naturalHeight))
        setSharpened(true)
        failUpgrade(false)
      } catch (reason) {
        if (disposed) return
        if (controller.signal.aborted) {
          if (timedOut) failUpgrade(true)
          return
        }
        if ([401, 403, 404, 410].includes((reason as { status?: number })?.status ?? 0)) {
          el.replaceChildren()
          mark('failed')
        } else failUpgrade(true)
      } finally {
        clearTimeout(timer)
      }
    })
    return () => {
      disposed = true
      clearTimeout(timer)
      cancel?.()
      controller.abort()
    }
  }, [visible, settled, micro, sharpened, state, client, message.id, message.roomId, message.clientId, upgradeRetry, imageSize])

  if (!client.albumPreview) return <PhotoView client={client} message={message} open={open} />
  return (
    <span className="album-tile">
      <button
        type="button"
        className={'chat-photo album-preview ' + state + (micro && !sharpened ? ' micro' : '')}
        aria-label={state === 'failed' ? t('重试加载图片') : t('查看大图')}
        onClick={() => {
          if (state === 'failed') {
            mark('waiting')
            again((n) => n + 1)
          } else open()
        }}
      >
        <span className="album-frame" ref={holder} />
        {state === 'failed' && (
          <span className="album-error">
            <ImageOff size={18} />
            {t('点击重试')}
          </span>
        )}
        {micro && !sharpened && state === 'ready' && <span className="album-sharpness" aria-hidden="true" />}
      </button>
      {upgradeFailed && state === 'ready' && (
        <button
          type="button"
          className="album-upgrade-retry"
          aria-label={t('重试加载清晰缩略图')}
          title={t('重试加载清晰缩略图')}
          onClick={() => {
            failUpgrade(false)
            retryUpgrade((value) => value + 1)
          }}
        >
          <RefreshCw size={14} />
        </button>
      )}
      {longImage && (
        <span className="album-long-mark">{t('长图')}</span>
      )}
    </span>
  )
}
