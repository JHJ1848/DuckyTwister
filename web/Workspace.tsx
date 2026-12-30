import { useEffect, useRef, useState, type DragEvent } from 'react'
import { type Message, type User, cache, errorText, uuid } from './model'
import { Avatar, Dialog, PhotoView } from './ui'
import type { Rooms } from './useRooms'
import { t } from './i18n'
import { play } from './sounds'

export function avatarDrag(e: DragEvent, id: number) {
  e.dataTransfer.clearData()
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData('application/x-ducky-user', String(id))
  e.dataTransfer.setData('application/x-ducky-user-' + id, '1')
}
export function dragMessage(e: DragEvent, m: Message) {
  e.dataTransfer.clearData()
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData('application/x-ducky-message', String(m.id))
  const tag = document.createElement('div')
  tag.className = 'move-label'
  tag.textContent = m.image ? t('图片') : m.document ? t('文件') : t('消息')
  document.body.appendChild(tag)
  e.dataTransfer.setDragImage(tag, 10, 12)
  requestAnimationFrame(() => tag.remove())
}
export function TypingBar({ users }: { users: User[] }) {
  const [open, toggle] = useState(false)
  if (!users.length) return null
  const label = users.map((u) => u.name).join('、')
  return (
    <button
      className="typing-people"
      aria-label={t('输入中') + ' ' + label}
      title={label}
      onBlur={() => toggle(false)}
      onClick={() => toggle(!open)}
    >
      <span>{t('输入中')}</span>
      {users.slice(0, 5).map((user) => (
        <Avatar key={user.id} user={user} size={21} />
      ))}
      {users.length > 5 && '…'}
      {open && <span className="typing-names">{label}</span>}
    </button>
  )
}
type Destination = { roomId?: number; userId?: number; name?: string }
export function ShareDialog({
  chat,
  target,
  message,
  close,
}: {
  chat: Rooms
  target: Destination
  message: Message
  close: () => void
}) {
  const { client, rooms, notice } = chat
  const [to, choose] = useState(target)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const key = useRef(uuid())
  const [error, fail] = useState('')
  const room = rooms.find((r) => r.id === to.roomId)
  const name = to.roomId ? room?.name : to.name
  const allowed =
    !message.user.bot &&
    !message.expired &&
    !message.recalled &&
    !message.voice &&
    !message.officialSticker &&
    !message.stickerId
  const send = async () => {
    if (!name || !allowed || lock.current) return
    if (chat.status !== 'up') return fail(t('正在重连…'))
    lock.current = true
    setBusy(true)
    try {
      const id =
        to.roomId ??
        (
          await client.social<{ roomId: number }>('/social', {
            action: 'direct',
            clientId: uuid(),
            userId: to.userId,
          })
        ).roomId
      if (!id || id === message.roomId) throw Error(t('请选择其他会话'))
      await client.social('/rooms/' + id + '/share', {
        sourceRoomId: message.roomId,
        messageId: message.id,
        clientId: key.current,
      })
      notice(t('已发送') + ' · ' + name)
      close()
    } catch (e) {
      fail(errorText(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog
      title="分享至会话"
      close={() => {
        if (!lock.current) close()
      }}
      className="share-modal"
    >
      <div className="panel-body">
        {!allowed ? (
          <p>{t('此内容无法分享')}</p>
        ) : !to.roomId && !to.userId ? (
          <>
            {rooms
              .filter((r) => r.id !== message.roomId && !r.hidden)
              .map((r) => (
                <button className="share-row" key={r.id} onClick={() => choose({ roomId: r.id })}>
                  {r.name}
                </button>
              ))}
            <p className="hint">{t('请选择其他会话')}</p>
          </>
        ) : (
          <>
            <h3>
              {t('收件人')} · {name || t('会话不可用')}
            </h3>
            <div className="share-snippet">
              {message.image && <PhotoView client={client} message={message} open={() => {}} />}
              {message.document?.name} {message.text.slice(0, 160)}
              {message.text.length > 160 ? '…' : ''}
            </div>
            {error && <p role="alert">{error}</p>}
            <button
              className="primary"
              disabled={
                busy || chat.status !== 'up' || !name || to.roomId === message.roomId || (!!to.roomId && !room)
              }
              onClick={() => void send()}
            >
              {t('确认发送')}
            </button>
          </>
        )}
        <button className="secondary" disabled={busy} onClick={close}>
          {t('取消')}
        </button>
      </div>
    </Dialog>
  )
}
export function ResizeGrip() {
  const [width, resize] = useState(() => cache.get<number>('rail-width', 0))
  const [drag, setDrag] = useState(false)
  const base = useRef(0)
  const pointer = useRef<number | null>(null)
  const interrupt = (e: React.PointerEvent) => {
    if (pointer.current !== e.pointerId) return
    pointer.current = null
    resize(base.current)
    setDrag(false)
  }
  const limit = (n: number) => Math.max(224, Math.min(n, Math.min(425, innerWidth - 500)))
  useEffect(() => {
    const root = document.documentElement
    if (width) root.style.setProperty('--rail-width', width + 'px')
    else root.style.removeProperty('--rail-width')
    if (!drag) cache.set('rail-width', width)
    if (!drag) return
    const cancel = () => {
      pointer.current = null
      resize(base.current)
      setDrag(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel()
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', key)
    }
  }, [width, drag])
  return (
    <div
      className="rail-resize"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('调整侧栏宽度')}
      aria-valuenow={width || 250}
      aria-valuemin={224}
      aria-valuemax={425}
      onPointerDown={(e) => {
        if (e.button === 0 && e.isPrimary) {
          base.current = width
          pointer.current = e.pointerId
          e.currentTarget.setPointerCapture(e.pointerId)
          setDrag(true)
        }
      }}
      onPointerMove={(e) => {
        if (pointer.current === e.pointerId) resize(limit(e.clientX))
      }}
      onPointerUp={(e) => {
        if (pointer.current !== e.pointerId) return
        pointer.current = null
        setDrag(false)
      }}
      onPointerCancel={interrupt}
      onLostPointerCapture={interrupt}
      onDoubleClick={() => resize(0)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') resize(0)
        if (e.key.startsWith('Arrow')) resize(limit((width || 250) + (e.key === 'ArrowRight' ? 10 : -10)))
      }}
    >
      {drag && <small>{width || 250} px</small>}
    </div>
  )
}
export function EggLayer({ chat }: { chat: Rooms }) {
  const { client } = chat
  const last = useRef(new Map<string, number>())
  const [egg, show] = useState('')
  useEffect(() => {
    let timer = 0
    const trigger = (e: Event) => {
      if (!cache.get(client.key + 'eggs', true)) return
      const type = String((e as CustomEvent).detail)
      if (Date.now() - (last.current.get(type) || 0) < 60000) return
      if (['feather', 'peek'].includes(type)) {
        const key = client.key + 'egg:' + type
        if (cache.get(key, false)) return
        cache.set(key, true)
      }
      last.current.set(type, Date.now())
      const label = (
        {
          home: t('小鸟归巢'),
          spin: t('今天也转得很稳'),
          night: t('晚安，小鸟'),
          peek: t('悄悄探头'),
          catch: t('接住了'),
          feather: '🪶',
        } as Record<string, string>
      )[type]
      if (!label) return
      const spot = document.querySelector('.version-card button,.club-brand .logo')
      spot?.animate?.(
        matchMedia('(prefers-reduced-motion: reduce)').matches
          ? []
          : type === 'spin'
            ? [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }]
            : [{ transform: 'translateY(-5px)' }, { transform: 'translateY(0)' }],
        { duration: 500, easing: 'ease-out' },
      )
      const popup = document.querySelector('dialog[open] .dialog-inner')
      if (popup) {
        const tag = document.createElement('span')
        tag.className = 'egg-toast'
        tag.textContent = label
        popup.appendChild(tag)
        setTimeout(() => tag.remove(), 1600)
      } else {
        show(label)
        clearTimeout(timer)
        timer = window.setTimeout(() => show(''), 1500)
      }
    }
    window.addEventListener('ducky-egg', trigger)
    const start = () => {
      if (!cache.get(client.key + 'dnd', false)) play('press')
    }
    window.addEventListener('dragstart', start)
    return () => {
      window.removeEventListener('ducky-egg', trigger)
      window.removeEventListener('dragstart', start)
      clearTimeout(timer)
    }
  }, [client])
  return egg ? (
    <span role="status" className="egg-toast">
      {egg}
    </span>
  ) : null
}
export function surprise(detail: string) {
  window.dispatchEvent(new CustomEvent('ducky-egg', { detail }))
}
export function AboutBird({ children }: { children: React.ReactNode }) {
  const hits = useRef<number[]>([])
  return (
    <button
      className="about-bird"
      onClick={() => {
        const now = Date.now()
        hits.current = [...hits.current.filter((x) => now - x < 1100), now]
        if (hits.current.length === 3) {
          surprise('spin')
          hits.current = []
        } else if (document.documentElement.dataset.theme === 'dark') surprise('night')
      }}
    >
      {children}
    </button>
  )
}
