export interface User {
  id: number
  name: string
  avatar: number
}
export interface Member extends User {
  online: boolean
}
export interface Photo {
  width: number
  height: number
  bytes: number
}
export interface Quote {
  id: number
  user: User
  text: string
  hasImage: boolean
}
export interface Message {
  id: number
  roomId: number
  clientId: string
  user: User
  text: string
  image: Photo | null
  replyTo: Quote | null
  createdAt: number
}
export interface Room {
  id: number
  name: string
  code: string
  cover: number
  ownerId: number
  memberCount: number
  onlineCount: number
  lastMessage: Message | null
  unread: number
  createdAt: number
}
export type Session = { base: string; user: User; token: string }
export type RoomInfo = { room: Room; members: Member[] }
export type Query = { before?: number; after?: number; images?: 1; q?: string; limit?: number }
export type Page = { messages: Message[]; more: boolean }
export type Attachment = { file: File; info: Photo }
export type Post = { clientId: string; text: string; file?: Attachment; replyTo?: Quote }
export type Incoming =
  | { type: 'message'; message: Message }
  | { type: 'rooms'; roomId: number; readThrough?: number }
  | { type: 'typing'; roomId: number; user: User }
  | { type: 'ready' | 'down' | 'expired' }
export type Link = { disconnect: () => void; typing: (id: number) => void; retry: () => void }
export interface Client {
  demo: boolean
  key: string
  user: User
  base: string
  me(): Promise<User>
  profile(avatar: number): Promise<User>
  rooms(): Promise<Room[]>
  info(id: number): Promise<RoomInfo>
  create(name: string, cover: number): Promise<Room>
  join(code: string): Promise<Room>
  rotate(id: number): Promise<Room>
  leave(id: number): Promise<void>
  read(id: number, messageId: number): Promise<void>
  history(id: number, params?: Query): Promise<Page>
  post(room: number, post: Post): Promise<Message>
  photo(message: Message, large: boolean): Promise<Blob | string>
  connect(event: (e: Incoming) => void): Link
  logout(): Promise<void>
}
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请稍后重试'
}
export function quote(m: Message): Quote {
  return { id: m.id, user: m.user, text: m.text, hasImage: !!m.image }
}
export function excerpt(m: Pick<Message, 'image' | 'text'>) {
  return ((m.image ? '[图片] ' : '') + m.text).trim()
}
export function bytes(n: number) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
  return Math.max(1, Math.round(n / 1024)) + ' KB'
}
export function time(n: number) {
  return new Date(n).toTimeString().slice(0, 5)
}
export function day(n: number, short = false) {
  const d = new Date(n),
    today = new Date()
  if (today.toDateString() === d.toDateString()) return short ? time(n) : '今天'
  today.setDate(today.getDate() - 1)
  if (today.toDateString() === d.toDateString()) return '昨天'
  return (
    (d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '年') +
    (d.getMonth() + 1) +
    '月' +
    d.getDate() +
    '日'
  )
}
const embeddedArt = (window as Window & { duckytwisterPreviewArt?: Record<string, string> }).duckytwisterPreviewArt
export const offlineReview = !!embeddedArt && location.protocol === 'about:'
export function asset(name: string) {
  return offlineReview ? embeddedArt![name] : './art/' + name
}
export function art(type: 'room' | 'avatar', id: number) {
  return asset(`${type}-${id}.webp`)
}
export const params = new URLSearchParams(location.search)
export const native = params.get('native') || (location.protocol === 'duckytwister:' ? 'ios' : '')
export const nativeApp = ['android', 'windows', 'ios'].includes(native)
export const defaultServer = offlineReview
  ? ''
  : nativeApp
    ? native === 'windows' ? 'http://127.0.0.1:47831' : ''
    : new URL('.', location.href).href.replace(/\/$/, '')
export const cache = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem('duckytwister:' + key)
      return v !== null ? JSON.parse(v) : fallback
    } catch {
      return fallback
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem('duckytwister:' + key, JSON.stringify(value))
      return true
    } catch {
      return false
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem('duckytwister:' + key)
    } catch {
      /* Private WebView storage can be disabled. */
    }
  },
}
export function normalizeServer(value: string) {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('请输入完整的服务地址')
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('请使用 HTTPS 服务地址')
  if (native === 'android' && url.protocol === 'http:' && url.origin !== 'http://127.0.0.1:47831')
    throw new Error('本地调试只支持 http://127.0.0.1:47831')
  if (native === 'ios' && url.protocol !== 'https:') throw new Error('请使用 HTTPS 服务地址')
  if (url.username || url.password || url.search || url.hash)
    throw new Error('服务地址中不能带账号、密码或查询参数')
  return url.href.replace(/\/+$/, '')
}
export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  return Array.from(b, (v, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + v.toString(16).padStart(2, '0')).join(
    '',
  )
}
export async function copy(text: string) {
  const bridge = (
    window as Window & {
      webkit?: { messageHandlers?: { duckytwisterClipboard?: { postMessage: (s: string) => void } } }
    }
  ).webkit?.messageHandlers?.duckytwisterClipboard
  if (native === 'ios' && bridge) {
    bridge.postMessage(text)
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    /* fallback for older WebViews */
  }
  const el = document.createElement('textarea')
  el.readOnly = true
  el.value = text
  el.style.cssText = 'position:fixed;left:-100vw;top:0;opacity:0'
  const prev = document.activeElement
  ;(document.querySelector('dialog[open]') || document.body).append(el)
  el.select()
  const ok = document.execCommand('copy')
  el.remove()
  if (prev instanceof HTMLElement) prev.focus()
  if (!ok) throw new Error('未能复制，请长按文字手动复制')
}
export async function optimize(file: File, compact: boolean): Promise<Attachment> {
  if (!/^image\/(png|jpe?g|webp|heic|heif|avif)$/i.test(file.type))
    throw new Error('请选择相册中的静态照片或截图')
  if (!file.size) throw new Error('没有读取到图片，请选择已保存在设备上的照片')
  if (file.size > 32 * 1024 ** 2) throw new Error('请选用不超过 32 MB 的图片')
  const img = new Image()
  const url = URL.createObjectURL(file)
  const canvas = document.createElement('canvas')
  try {
    img.src = url
    try {
      await img.decode()
    } catch {
      throw new Error('这张图片无法读取，请换一张 JPG 或 PNG 图片')
    }
    const bound = compact ? 960 : 1600
    const ratio = Math.min(bound / Math.max(img.naturalWidth, img.naturalHeight), 1)
    const width = (canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio)))
    const height = (canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio)))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('暂时无法处理这张图片')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, width, height)
    const encode = (type: string, quality: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))
    let blob = await encode('image/webp', compact ? 0.68 : 0.83)
    if (!blob || blob.type !== 'image/webp' || blob.size > 4 * 1024 ** 2) {
      // Some WebViews silently return PNG when the requested encoder is unavailable.
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, width, height)
      blob = await encode('image/jpeg', compact ? 0.7 : 0.82)
    }
    if (!blob || blob.size > 4 * 1024 ** 2) throw new Error('图片处理后仍大于 4 MB，请裁剪后再试')
    return {
      file: new File([blob], blob.type === 'image/webp' ? 'photo.webp' : 'photo.jpg', { type: blob.type }),
      info: { width, height, bytes: blob.size },
    }
  } finally {
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 1
  }
}
