import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  Bookmark,
  LocateFixed,
  ChevronLeft,
  ChevronRight,
  Focus,
  ImageOff,
  SmilePlus,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Rooms } from './useRooms'
import { bytes, errorText, type Message } from './model'
import { getLocale, t } from './i18n'
import { Avatar, Dialog, IconButton, Spinner } from './ui'
import { DownloadAction, photoDownload } from './FileCard'

type View = { zoom: number; x: number; y: number }
type Point = { x: number; y: number }
const normal: View = { zoom: 1, x: 0, y: 0 }
const angle = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

function date(time: number) {
  return new Date(time).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })
}

export function ResourcesViewer({
  chat,
  message,
  close,
  previous,
  next,
  jump,
}: {
  chat: Rooms
  message: Message
  close: () => void
  previous?: () => void
  next?: () => void
  jump: (message: Message) => void
}) {
  const [src, setSrc] = useState('')
  const [failure, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const [adding, addPending] = useState(false)
  const [view, setView] = useState<View>(normal)
  const stage = useRef<HTMLDivElement>(null)
  const gestures = useRef(new Map<number, Point>())
  const origin = useRef<{ point: Point; view: View; distance: number; pinch: boolean } | undefined>(undefined)
  const { client, profiles, saved, bookmark, notice } = chat
  const user = profiles.get(message.user.id) || message.user
  const download = photoDownload(message)

  useEffect(() => {
    const reset = () => {
      gestures.current.clear()
      origin.current = undefined
    }
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      reset()
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [message.id])

  function adjust(next: View) {
    const zoom = Math.max(1, Math.min(5, next.zoom))
    if (zoom === 1) return setView(normal)
    const width = ((stage.current?.clientWidth || 0) * (zoom - 1)) / 2
    const height = ((stage.current?.clientHeight || 0) * (zoom - 1)) / 2
    setView({
      zoom,
      x: Math.max(-width, Math.min(width, next.x)),
      y: Math.max(-height, Math.min(height, next.y)),
    })
  }

  useEffect(() => {
    const controller = new AbortController()
    let url = ''
    setSrc('')
    fail(false)
    setView(normal)
    client
      .photo(message, true, controller.signal)
      .then((photo) => {
        if (controller.signal.aborted) return
        setSrc(typeof photo === 'string' ? photo : (url = URL.createObjectURL(photo)))
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true)
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [client, message.id, attempt])

  useEffect(() => {
    const scroll = (event: WheelEvent) => {
      if (!src) return
      event.preventDefault()
      adjust({ ...view, zoom: view.zoom * Math.exp(-event.deltaY * 0.0023) })
    }
    const element = stage.current
    element?.addEventListener('wheel', scroll, { passive: false })
    return () => element?.removeEventListener('wheel', scroll)
  }, [src, view])

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') previous?.()
      else if (event.key === 'ArrowRight') next?.()
      else if (event.key === '+' || event.key === '=') adjust({ ...view, zoom: view.zoom + 0.5 })
      else if (event.key === '-') adjust({ ...view, zoom: view.zoom - 0.5 })
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [previous, next, view])

  function gesture(event: PointerEvent<HTMLDivElement>) {
    if (!src || event.button !== 0) return
    const points = gestures.current
    const point = { x: event.clientX, y: event.clientY }
    points.set(event.pointerId, point)
    event.currentTarget.setPointerCapture(event.pointerId)
    const [a, b] = [...points.values()]
    if (a && b) origin.current = { point: a, view, distance: angle(a, b), pinch: true }
    else origin.current = { point, view, distance: 0, pinch: false }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const initial = origin.current
    const points = gestures.current
    if (!initial || !points.has(event.pointerId)) return
    const point = { x: event.clientX, y: event.clientY }
    points.set(event.pointerId, point)
    if (initial.pinch) {
      const [a, b] = [...points.values()]
      if (a && b && initial.distance > 0)
        adjust({ ...initial.view, zoom: (initial.view.zoom * angle(a, b)) / initial.distance })
    } else if (initial.view.zoom > 1) {
      adjust({
        ...initial.view,
        x: initial.view.x + point.x - initial.point.x,
        y: initial.view.y + point.y - initial.point.y,
      })
    }
  }

  function end(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    if (!gestures.current.delete(event.pointerId)) return
    const initial = origin.current
    if (!gestures.current.size) origin.current = undefined
    if (cancelled || !initial || initial.pinch || initial.view.zoom > 1 || event.pointerType !== 'touch') return
    const dx = event.clientX - initial.point.x,
      dy = event.clientY - initial.point.y
    if(dy>82&&dy>Math.abs(dx)*1.35){close();return}
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.25) (dx < 0 ? next : previous)?.()
  }

  async function sticker() {
    if (adding) return
    addPending(true)
    try {
      const result = await client.addSticker(message.id)
      notice(result.duplicate ? t('已在我的表情中') : t('已添加到表情'))
    } catch (error) {
      notice(errorText(error))
    } finally {
      addPending(false)
    }
  }

  return (
    <Dialog className="lightbox resource-viewer" title={t('图片浏览')} close={close}>
      <div className="resource-viewer-body">
        <div
          className="resource-photo-stage"
          ref={stage}
          tabIndex={0}
          aria-label={t('图片预览')}
          onPointerDown={gesture}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={(event) => end(event, true)}
          onLostPointerCapture={(event) => end(event, true)}
        >
          {failure ? (
            <button className="resource-image-retry" type="button" onClick={() => retry((n) => n + 1)}>
              <ImageOff size={25} />
              {t('重试加载图片')}
            </button>
          ) : src ? (
            <img
              src={src}
              alt={message.text || t('聊天图片')}
              draggable={false}
              onError={() => fail(true)}
              style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.zoom})` }}
            />
          ) : (
            <Spinner />
          )}
        </div>
        <div className="resource-photo-nav">
          <IconButton label={t('上一张')} onClick={previous} disabled={!previous}>
            <ChevronLeft />
          </IconButton>
          <IconButton
            label={t('缩小')}
            onClick={() => adjust({ ...view, zoom: view.zoom - 0.5 })}
            disabled={!src || view.zoom === 1}
          >
            <ZoomOut />
          </IconButton>
          <IconButton label={t('重置缩放')} onClick={() => setView(normal)} disabled={!src || view.zoom === 1}>
            <Focus />
          </IconButton>
          <IconButton
            label={t('放大')}
            onClick={() => adjust({ ...view, zoom: view.zoom + 0.5 })}
            disabled={!src || view.zoom === 5}
          >
            <ZoomIn />
          </IconButton>
          <IconButton label={t('下一张')} onClick={next} disabled={!next}>
            <ChevronRight />
          </IconButton>
        </div>
      </div>
      <div className="resource-photo-footer">
        <div className="resource-photo-information">
          <Avatar user={user} size={30} />
          <span>
            <b>{user.name}</b>
            <small>
              {date(message.createdAt)} · {message.image!.width} × {message.image!.height} ·{' '}
              {bytes(message.image!.original?.bytes || message.image!.bytes)}
            </small>
          </span>
        </div>
        <div className="resource-photo-actions">
          <button className="text-btn" type="button" onClick={() => jump(message)}>
            <LocateFixed size={16} />
            {t('定位消息')}
          </button>
          <IconButton
            label={saved.includes(message.id) ? t('取消收藏') : t('收藏')}
            onClick={() => bookmark(message)}
          >
            <Bookmark fill={saved.includes(message.id) ? 'currentColor' : 'none'} />
          </IconButton>
          {client.imV3 && (
            <IconButton label={t('添加到表情')} disabled={adding} onClick={() => void sticker()}>
              <SmilePlus />
            </IconButton>
          )}
          <DownloadAction client={client} message={message} kind={download.kind} name={download.name} photo />
        </div>
      </div>
    </Dialog>
  )
}
