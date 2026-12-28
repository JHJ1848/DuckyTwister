import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, ButtonHTMLAttributes } from 'react'
import { ArrowLeft, Check, ChevronRight, Copy, ImageOff, LoaderCircle, Search, X } from 'lucide-react'
import type { Client, Message, User } from './model'
import { art, asset, copy, errorText } from './model'

export function IconButton({
  label,
  className = '',
  children,
  ...button
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={'icon-btn ' + className} {...button}>
      {children}
    </button>
  )
}
export function Avatar({ user, size = 36 }: { user: User; size?: number }) {
  return (
    <img
      className="avatar"
      src={art('avatar', user.avatar)}
      width={size}
      height={size}
      alt=""
      draggable={false}
    />
  )
}
export function Cover({ id, size = 48 }: { id: number; size?: number }) {
  return <img className="cover" src={art('room', id)} width={size} height={size} alt="" draggable={false} />
}
export function Logo({ size = 38 }: { size?: number }) {
  return (
    <img className="logo" src={asset('duckytwister.svg')} alt="Ducky Twister" width={size} height={size} draggable={false} />
  )
}
export const Spinner = () => <LoaderCircle aria-label="加载中" size={19} className="spin" />
export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span>{icon}</span>
      <strong>{title}</strong>
      {children}
    </div>
  )
}
export function Dialog({
  close,
  title,
  className = '',
  children,
  back,
}: {
  close: () => void
  title: string
  className?: string
  children: ReactNode
  back?: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const closeRef = useRef(close)
  closeRef.current = close
  useLayoutEffect(() => {
    const dialog = ref.current!
    const prev = document.activeElement
    dialog.showModal()
    const field = dialog.querySelector<HTMLElement>('[data-focus]')
    if (field) field.focus({ preventScroll: true })
    const back = (e: Event) => {
      if (Array.from(document.querySelectorAll('dialog[open]')).at(-1) !== dialog) return
      e.preventDefault()
      closeRef.current()
    }
    window.addEventListener('duckytwister-back', back)
    return () => {
      window.removeEventListener('duckytwister-back', back)
      dialog.close()
      if (prev instanceof HTMLElement && prev.isConnected) prev.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={'dialog ' + className}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="dialog-inner">
        <header className="dialog-header">
          {back && (
            <IconButton label="返回" onClick={back}>
              <ArrowLeft />
            </IconButton>
          )}
          <h2>{title}</h2>
          <IconButton label="关闭" onClick={close}>
            <X />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Row({
  icon,
  label,
  detail,
  onClick,
  danger = false,
  children,
  disabled = false,
  checked,
}: {
  icon: ReactNode
  label: string
  detail?: ReactNode
  onClick?: () => void
  danger?: boolean
  children?: ReactNode
  disabled?: boolean
  checked?: boolean
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? undefined : 'switch'}
      aria-checked={checked}
      className={'row-btn' + (danger ? ' danger' : '')}
      onClick={onClick}
      disabled={disabled}
    >
      {icon}
      <span>{label}</span>
      {detail && <small>{detail}</small>}
      {checked !== undefined ? (
        <span aria-hidden="true" className={'switch ' + (checked ? 'on' : '')} />
      ) : (
        (children ?? <ChevronRight size={16} />)
      )}
    </button>
  )
}
export function ArtPicker({
  value,
  change,
  rooms = false,
}: {
  value: number
  change: (value: number) => void
  rooms?: boolean
}) {
  return (
    <div className={'picker ' + (rooms ? 'covers' : 'faces')}>
      {Array.from({ length: rooms ? 10 : 12 }, (_, i) => (
        <button
          type="button"
          key={i}
          className={value === i ? 'chosen' : ''}
          aria-pressed={value === i}
          aria-label={(rooms ? '封面' : '头像') + (i + 1)}
          onClick={() => change(i)}
        >
          <img src={art(rooms ? 'room' : 'avatar', i)} alt="" />
          {value === i && <Check size={14} strokeWidth={3} />}
        </button>
      ))}
    </div>
  )
}
export function SearchField({
  value,
  change,
  placeholder,
  auto = false,
  inputRef,
  shortcut,
  max = 100,
}: {
  value: string
  change: (text: string) => void
  placeholder: string
  auto?: boolean
  shortcut?: ReactNode
  max?: number
  inputRef?: React.RefObject<HTMLInputElement | null>
}) {
  return (
    <div className="search-box">
      <Search size={17} />
      <input
        ref={inputRef}
        type="text"
        data-focus={auto ? 'true' : undefined}
        enterKeyHint="search"
        aria-label={placeholder}
        value={value}
        placeholder={placeholder}
        maxLength={max}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault()
            change('')
          }
        }}
      />
      {value ? (
        <IconButton
          label="清空搜索"
          onClick={() => {
            change('')
            inputRef?.current?.focus()
          }}
        >
          <X size={15} />
        </IconButton>
      ) : (
        shortcut
      )}
    </div>
  )
}
export function CopyButton({
  value,
  fail,
  label = '复制',
}: {
  value: string
  fail: (text: string) => void
  label?: string
}) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (done) {
      const id = setTimeout(() => setDone(false), 1800)
      return () => clearTimeout(id)
    }
  }, [done])
  return (
    <IconButton
      label={done ? '已复制' : label}
      onClick={() =>
        copy(value)
          .then(() => setDone(true))
          .catch((e) => fail(errorText(e)))
      }
    >
      {done ? <Check className="accent" /> : <Copy />}
    </IconButton>
  )
}
export function useObjectURL(file?: Blob) {
  const [url, set] = useState('')
  useEffect(() => {
    if (!file) {
      set('')
      return
    }
    const src = URL.createObjectURL(file)
    set(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  return url
}
export function PhotoView({
  client,
  message,
  large = false,
  open,
}: {
  client: Client
  message: Message
  large?: boolean
  open?: () => void
}) {
  const [src, setSrc] = useState('')
  const [error, fail] = useState(false)
  const [tries, retry] = useState(0)
  const ref = useRef<HTMLButtonElement>(null)
  const [visible, show] = useState(large)
  useEffect(() => {
    if (visible) return
    const element = ref.current!
    if (!window.IntersectionObserver) {
      show(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          show(true)
          observer.disconnect()
        }
      },
      { rootMargin: '180px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [visible])
  useEffect(() => {
    if (!visible) return
    let disposed = false,
      owned = ''
    fail(false)
    setSrc('')
    client
      .photo(message, large)
      .then((value) => {
        if (disposed) return
        setSrc(typeof value === 'string' ? value : (owned = URL.createObjectURL(value)))
      })
      .catch(() => {
        if (!disposed) fail(true)
      })
    return () => {
      disposed = true
      if (owned) URL.revokeObjectURL(owned)
    }
  }, [client, message.id, large, tries, visible])
  const ratio = message.image!.width / message.image!.height
  const width = Math.max(112, Math.min(376, Math.round(296 * ratio), message.image!.width))
  return (
    <button
      type="button"
      ref={ref}
      className={'chat-photo ' + (large ? 'full' : '')}
      style={large ? undefined : { width, aspectRatio: String(Math.max(0.55, Math.min(3.2, ratio))) }}
      aria-label={error ? '重试加载图片' : large ? '关闭大图' : '查看大图'}
      onClick={() => (error ? retry((n) => n + 1) : open?.())}
    >
      {error ? (
        <span>
          <ImageOff size={20} />
          点击重试
        </span>
      ) : src ? (
        <img src={src} alt={message.user.name + ' 分享的图片'} onError={() => fail(true)} draggable={false} />
      ) : (
        <Spinner />
      )}
    </button>
  )
}
