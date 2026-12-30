import { getLocale, t } from './i18n'
export type Gender = 'male' | 'female' | 'private'
export type Profile = {
  expectedAvatarVersion?: string | null
  name: string
  gender: Gender
  avatar: number
  avatarData?: string
  email?: string
  code?: string
}
export type MailReceipt = { ok: true; expiresIn: number; retryAfter: number; delivery: string }
export type DeviceSession = {
  id: string
  current: boolean
  device: string
  createdAt: number | null
  expiresAt: number
}
export type Decision = 'dismiss' | 'remove' | 'mute' | 'remove_mute'
export type Report = { id: number; message: Message; reason: string; createdAt: number }
export type Mute = { user: User; mutedUntil: number }
export type Action = {
  id: number
  action: Decision | 'unmute'
  createdAt: number
  moderatorId: number | null
  userId: number | null
  messageId: number | null
}
export interface User {
  bot?: boolean
  moderator?: boolean
  mutedUntil?: number | null
  gender?: Gender | null
  needsEmail?: boolean
  avatarVersion?: string | null
  id: number
  name: string
  avatar: number
}
export type Availability = 'online' | 'away' | 'busy' | 'invisible'
export type Presence = { status: Availability; dnd: boolean }
export type Sticker = {
  id: number
  name: string
  keywords: string[]
  pinned: boolean
  width: number
  height: number
  animated: boolean
  bytes: number
}
export type StickerChange = {
  expectedOrder?: number[]
  id?: number
  name?: string
  keywords?: string[]
  pinned?: boolean
  order?: number[]
  remove?: number[]
}
export interface Member extends User {
  status?: Exclude<Availability, 'invisible'> | 'offline'
  dnd?: boolean
  online: boolean
}
export interface Photo {
  mime?: string
  original?: { bytes: number; mime: string }
  width: number
  height: number
  bytes: number
}
export interface Quote {
  fileName?: string
  officialSticker?: string
  stickerId?: number
  id: number
  user: User
  text: string
  hasVoice?: boolean
  hasImage: boolean
  recalled?: boolean
}
export type Mention = { userId: number; start: number; end: number }
export type Voice = { duration: number; mime: string; file?: File }
export type Inbox = { count: number; ids: number[] }
export interface Message {
  expired?: boolean
  xPost?: { id: string; createdAt: string }
  document?: { name: string; bytes: number; mime: string }
  officialSticker?: string
  stickerId?: number
  animated?: boolean
  mentions?: Mention[]
  voice?: Voice
  recalled?: boolean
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
  kind?: 'direct' | 'group' | 'plaza'
  role?: 'owner' | 'admin' | 'member'
  peer?: User
  faces?: Pick<User, 'id' | 'avatar' | 'avatarVersion'>[]
  mutedUntil?: number | null
  pinned?: boolean
  pinOrder?: number
  hidden?: boolean
  dnd?: boolean
  version?: number
  floor?: number
  announcement?: string
  intro?: string
  history?: 'since' | 'all'
  peerDeliveredThrough?: number
  peerReadThrough?: number
  readThrough?: number
  id: number
  name: string
  code: string
  cover: number
  ownerId: number
  isPlaza?: boolean
  memberCount: number
  onlineCount: number
  lastMessage: Message | null
  unread: number
  createdAt: number
}
export type Session = { fresh?: boolean; base: string; user: User; token: string; remember?: boolean }
export type RoomInfo = { room: Room; members: Member[] }
export type Query = {
  filters?: string
  repliesTo?: number
  around?: number
  clientId?: string
  ids?: string
  beforeScore?: number
  before?: number
  after?: number
  images?: 1
  q?: string
  limit?: number
}
export type Page = {
  total?: number
  previousScore?: number
  micro?: boolean
  nextScore?: number
  messages: Message[]
  more: boolean
  moreAfter?: boolean
}
export type Attachment = { file: File; info: Photo }
export type Post = {
  source?: { file: File; original: boolean; compact: boolean }
  document?: File
  stickerId?: number
  sticker?: Sticker
  officialSticker?: string
  mentions?: Mention[]
  voice?: Voice & { file: File }
  clientId: string
  text: string
  file?: Attachment
  replyTo?: Pick<Quote, 'id'>
}
export type FeedbackItem = {
  id: number
  text: string
  private: boolean
  hasScreenshot: boolean
  createdAt: number
  status: 'pending' | 'done'
  reply?: string
  updates: string[]
}
export type Incoming =
  | { type: 'social'; cursor: number }
  | { type: 'receipt'; roomId: number; userId: number; deliveredThrough: number; readThrough: number }
  | { type: 'feedback' }
  | { type: 'stickers' }
  | ({ type: 'myPresence' } & Presence)
  | ({ type: 'mentions'; roomId: number } & Inbox)
  | { type: 'message' | 'recall'; message: Message }
  | { type: 'profile'; user: User }
  | { type: 'rooms'; roomId: number; readThrough?: number }
  | { type: 'presence'; roomId: number; onlineCount: number }
  | { type: 'typing'; active?: boolean; roomId: number; user: User }
  | { type: 'blocks' | 'reports' }
  | { type: 'accountDeleted'; userId: number }
  | { type: 'mute'; mutedUntil: number | null }
  | { type: 'ready' | 'down' | 'expired' }
export type Link = {
  activity: (away: boolean) => void
  disconnect: () => void
  typing: (id: number, active?: boolean) => void
  focus: (roomId: number) => void
  delivered: (roomId: number, messageId: number) => void
  retry: () => void
}
export interface Client {
  imV5?: boolean
  fresh?: boolean
  social<T>(path: string, body?: unknown): Promise<T>
  clearMedia(): void
  mediaCache(): Promise<number>
  imV4?: boolean
  botEnabled?: boolean
  feedback(): Promise<FeedbackItem[]>
  submitFeedback(text: string, screenshot?: File): Promise<{ id: number }>
  download(
    message: Message,
    kind: 'file' | 'image' | 'original',
    signal?: AbortSignal,
    onProgress?: (received: number, total: number) => void,
  ): Promise<Blob>
  imV3?: boolean
  presence(patch?: Partial<Presence>): Promise<Presence>
  stickers(): Promise<Sticker[]>
  addSticker(source: File | number, name?: string): Promise<{ sticker: Sticker; duplicate: boolean }>
  editStickers(patch: StickerChange): Promise<Sticker[]>
  sticker(id: number, large?: boolean): Promise<Blob>
  key: string
  user: User
  base: string
  me(): Promise<User>
  profile(profile: Profile): Promise<User>
  emailCode(email: string): Promise<MailReceipt>
  changePassword(currentPassword: string, password: string): Promise<void>
  sessions(): Promise<DeviceSession[]>
  revokeSessions(id?: string): Promise<void>
  deleteAccount(password: string): Promise<void>
  blocks(): Promise<User[]>
  block(userId: number, blocked: boolean): Promise<void>
  report(message: Message, reason: string): Promise<void>
  reports(): Promise<Report[]>
  decide(id: number, action: Decision, minutes?: number): Promise<void>
  mutes(): Promise<Mute[]>
  unmute(userId: number): Promise<void>
  actions(): Promise<Action[]>
  portrait(user: User): Promise<Blob>
  recall(m: Message): Promise<Message>
  rooms(): Promise<Room[]>
  info(id: number): Promise<RoomInfo>
  read(id: number, messageId: number): Promise<void>
  imV2?: boolean
  members(id: number, q?: string, after?: number, signal?: AbortSignal): Promise<Member[]>
  lookup(id: number, userId: number): Promise<Member | undefined>
  mentions(id: number, messageId?: number): Promise<Inbox>
  voice(message: Message): Promise<Blob>
  history(id: number, params?: Query, signal?: AbortSignal): Promise<Page>
  post(room: number, post: Post, progress?: (percent: number) => void): Promise<Message>
  albumPreview?(message: Message, micro: boolean, signal: AbortSignal, force: boolean): Promise<HTMLImageElement>
  photo(message: Message, large: boolean, signal?: AbortSignal): Promise<Blob | string>
  connect(event: (e: Incoming) => void): Link
  logout(): Promise<void>
}
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请稍后重试'
}
export function quote(m: Message): Quote {
  return {
    fileName: m.document?.name,
    officialSticker: m.officialSticker,
    stickerId: m.stickerId,
    id: m.id,
    user: m.user,
    text: m.text,
    hasImage: !!m.image,
    hasVoice: !!m.voice,
  }
}
export function excerpt(
  m: Pick<Message, 'image' | 'text' | 'voice' | 'document' | 'stickerId' | 'officialSticker'>,
) {
  return (
    (m.document
      ? t('文件') + ' · ' + m.document.name + ' '
      : m.officialSticker || m.stickerId
        ? t('[表情]') + ' '
        : m.voice
          ? t('[语音]') + ' '
          : m.image
            ? t('[图片]') + ' '
            : '') + m.text
  ).trim()
}
export function bytes(n: number) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB'
  return Math.max(1, Math.round(n / 1024)) + ' KB'
}
const clocks = new Map<string, Intl.DateTimeFormat>()
export function time(n: number) {
  const locale = getLocale()
  if (!clocks.has(locale))
    clocks.set(locale, new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }))
  return clocks.get(locale)!.format(n)
}
export function day(n: number, short = false) {
  const d = new Date(n),
    today = new Date()
  if (today.toDateString() === d.toDateString()) return short ? time(n) : t('今天')
  today.setDate(today.getDate() - 1)
  if (today.toDateString() === d.toDateString()) return t('昨天')
  return d.toLocaleDateString(getLocale(), {
    year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
    month: 'short',
    day: 'numeric',
    weekday: short ? undefined : 'short',
  })
}
export const asset = (name: string) => './art/' + name
export const portrait = (id: number) => asset('avatar-' + id + '.webp')
export const params = new URLSearchParams(location.search)
declare const __DUCKY_SERVER_WEB__: boolean
export const native = __DUCKY_SERVER_WEB__
  ? ''
  : params.get('native') || (location.protocol === 'duckytwister:' ? 'ios' : '')
export const nativeApp = ['android', 'windows', 'ios'].includes(native)
declare const __DUCKY_ORIGIN__: string
declare const __DUCKY_VERSION__: string
export const version = __DUCKY_VERSION__
declare const __DUCKY_BUILD__: number
declare const __DUCKY_TRACK__: 'stable' | 'beta' | 'dev'
export const build = __DUCKY_BUILD__
export const track = __DUCKY_TRACK__
export const production = __DUCKY_SERVER_WEB__ || Boolean(__DUCKY_ORIGIN__)
export let defaultServer =
  __DUCKY_ORIGIN__ ||
  (nativeApp && location.protocol !== 'http:'
    ? native === 'ios'
      ? ''
      : 'http://127.0.0.1:47831'
    : new URL('.', location.href).href.replace(/\/$/, ''))
export function selectService(url: string) {
  defaultServer = url
}
const transient = new Map<string, string>()
let transientPrefix = ''
export const accountStore: {
  current?: {
    accepts: (key: string) => boolean
    values: Map<string, string>
    edit: (key: string, value: string | null) => void
  }
} = {}
export const cache = {
  clearPrefix(prefix: string) {
    for (const key of transient.keys()) if (key.startsWith(prefix)) transient.delete(key)
    try {
      const store = accountStore.current
      if (store?.accepts(prefix)) {
        for (const name of [...store.values.keys()]) if (name.startsWith(prefix)) store.edit(name, null)
        return
      }
      for (const k of Object.keys(localStorage))
        if (k.startsWith('duckytwister:' + prefix)) localStorage.removeItem(k)
    } catch {}
  },
  isPrivate(account: string) {
    return transientPrefix === account
  },
  privateSession(prefix = '') {
    transient.clear()
    transientPrefix = prefix
  },
  get<T>(key: string, fallback: T): T {
    try {
      if (transientPrefix && key.startsWith(transientPrefix)) {
        const value = transient.get(key)
        return value === undefined ? fallback : JSON.parse(value)
      }
      const store = accountStore.current
      const v = store?.accepts(key)
        ? (store.values.get(key) ?? null)
        : localStorage.getItem('duckytwister:' + key)
      return v !== null ? JSON.parse(v) : fallback
    } catch {
      return fallback
    }
  },
  set(key: string, value: unknown) {
    try {
      if (transientPrefix && key.startsWith(transientPrefix)) {
        transient.set(key, JSON.stringify(value))
        return true
      }
      const store = accountStore.current
      if (store?.accepts(key)) store.edit(key, JSON.stringify(value))
      else localStorage.setItem('duckytwister:' + key, JSON.stringify(value))
      return true
    } catch {
      return false
    }
  },
  remove(key: string) {
    transient.delete(key)
    try {
      const store = accountStore.current
      if (store?.accepts(key)) store.edit(key, null)
      else localStorage.removeItem('duckytwister:' + key)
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
    throw new Error('服务配置异常，请更新应用')
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('无法建立安全连接，请更新应用')
  if (native === 'android' && url.protocol === 'http:' && url.origin !== 'http://127.0.0.1:47831')
    throw new Error('无法建立安全连接，请更新应用')
  if (native === 'ios' && url.protocol !== 'https:') throw new Error('无法建立安全连接，请更新应用')
  if (url.username || url.password || url.search || url.hash) throw new Error('服务配置异常，请更新应用')
  const base = url.href.replace(/\/+$/, '')
  if (base !== defaultServer) throw new Error('服务已变更，请重新登录')
  return base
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
    let blob = await encode('image/webp', compact ? 0.52 : 0.78)
    if (!blob || blob.type !== 'image/webp' || blob.size > 4 * 1024 ** 2) {
      // Some WebViews silently return PNG when the requested encoder is unavailable.
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, width, height)
      blob = await encode('image/jpeg', compact ? 0.56 : 0.78)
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
