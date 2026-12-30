import {
  admit,
  allowed,
  checkPolicy,
  refused,
  socketQuery,
  observe,
  transportHeaders,
  businessFetch as fetch,
} from './compat'
import { getLocale } from './i18n'
import { AlbumCache } from './albumCache'
import { cachedFetch, vaultSupported } from './localVault'
import type {
  FeedbackItem,
  Action,
  Sticker,
  StickerChange,
  Presence,
  Member,
  Inbox,
  Client,
  Decision,
  DeviceSession,
  Incoming,
  Link,
  MailReceipt,
  Profile,
  Message,
  Mute,
  Page,
  Post,
  Query,
  Report,
  Room,
  RoomInfo,
  Session,
  User,
} from './model'
import { build, version, native, normalizeServer } from './model'

export class RequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super(message)
  }
}
type Options = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
  raw?: boolean
  keepalive?: boolean
  preview?: (url: string, init: RequestInit) => Promise<Response>
  vault?: { account: string; category: Parameters<typeof cachedFetch>[1] }
}
async function request<T>(base: string, token: string, path: string, opts: Options = {}): Promise<T> {
  const headers = new Headers()
  if (path.endsWith('/email-code')) headers.set('Accept-Language', getLocale())
  if (token) headers.set('Authorization', 'Bearer ' + token)
  const { method = 'GET', body, raw } = opts
  const multipart = body instanceof FormData
  if (body !== undefined && !multipart) headers.set('Content-Type', 'application/json')
  const abort = new AbortController()
  const cancel = () => abort.abort()
  if (opts.signal?.aborted) cancel()
  else opts.signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(
    () => abort.abort(),
    multipart || raw || path.endsWith('/email-code') ? 45000 : 15000,
  )
  try {
    const url = base + '/api' + path
    const init: RequestInit = {
      method,
      headers,
      body: multipart ? body : JSON.stringify(body),
      credentials: 'omit',
      signal: abort.signal,
      cache: 'no-store',
      redirect: 'error',
      keepalive: opts.keepalive,
      referrerPolicy: 'no-referrer',
    }
    const res = opts.preview
      ? await opts.preview(url, init)
      : vaultSupported && opts.vault && method === 'GET' && token
        ? await cachedFetch(opts.vault.account, opts.vault.category, url, init)
        : await fetch(url, init)
    if (opts.preview && (res.status === 200 || res.status === 304)) return res as T
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new RequestError(
        error.error || '服务暂时不可用，请稍后重试',
        error.code || 'HTTP',
        res.status,
        error.retryAfter,
      )
    }
    if (raw) {
      const mime = res.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
      if (
        path.endsWith('/voice')
          ? !['audio/webm', 'audio/mp4', 'audio/ogg'].includes(mime || '')
          : mime !== 'image/webp'
      )
        throw new Error('invalid media')
      return (await res.blob()) as T
    }
    return await res.json()
  } catch (e) {
    if (e instanceof RequestError) throw e
    throw new RequestError(
      abort.signal.aborted ? '连接超时，请重试' : '暂时无法连接，请检查网络后重试',
      'CONNECTION',
      0,
    )
  } finally {
    opts.signal?.removeEventListener('abort', cancel)
    clearTimeout(timer)
  }
}
export async function sendEmailCode(address: string, email: string, invite: string) {
  return request<MailReceipt>(normalizeServer(address), '', '/registration/email-code', {
    method: 'POST',
    body: { email, invite },
  })
}
export function sendResetCode(address: string, email: string) {
  return request<MailReceipt>(normalizeServer(address), '', '/password/email-code', {
    method: 'POST',
    body: { email },
  })
}
export async function resetPassword(address: string, email: string, code: string, password: string) {
  await request(normalizeServer(address), '', '/password/reset', {
    method: 'POST',
    body: { email, code, password },
  })
}
export async function enter(
  address: string,
  register: boolean,
  credentials: {
    name: string
    password: string
    invite?: string
    email?: string
    code?: string
    avatar?: number
    avatarData?: string
    gender?: Profile['gender']
    consent?: Record<string, string>
    remember?: boolean
  },
): Promise<Session> {
  const base = normalizeServer(address)
  const { user, token } = await request<Session>(base, '', register ? '/register' : '/login', {
    method: 'POST',
    body: credentials,
  })
  if (!token || !user?.id) throw new Error('服务响应异常，请稍后重试')
  return { base, user, token, fresh: register }
}
export class Remote implements Client {
  readonly key: string
  readonly base: string
  user: User
  private token: string
  private leaving = false
  private expiredWhileLeaving = false
  private textSocket?: WebSocket
  private postErrors = new Map<string, (e: RequestError) => void>()
  private acknowledgements = new Map<string, (m: Message) => void>()
  private notify?: (event: Incoming) => void
  private portraits = new Map<string, Promise<Blob>>()
  // Cache only during the active session. Purge revoked photos on recall and reconnect.
  private album: AlbumCache
  private thumbs = new Map<string, Promise<Blob>>()
  imV5 = false
  fresh = false
  social<T>(path: string, body?: unknown) {
    if (!path.startsWith('/') || path.includes('..') || path.startsWith('//')) throw Error('Invalid path')
    return this.call<T>(path, body === undefined ? {} : { method: 'POST', body })
  }
  constructor(session: Session) {
    this.fresh = !!session.fresh
    this.base = normalizeServer(session.base)
    this.key = this.base + ':' + session.user.id
    this.album = new AlbumCache(this.key, (path, options) => this.call<Response>(path, options))
    this.user = session.user
    this.token = session.token
  }
  private async call<T>(path: string, opts?: Options): Promise<T> {
    try {
      return await request<T>(this.base, this.token, path, opts)
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) this.expired()
      throw e
    }
  }
  private expired() {
    if (this.leaving) this.expiredWhileLeaving = true
    else this.notify?.({ type: 'expired' })
  }
  async me() {
    return (await this.call<{ user: User }>('/me')).user
  }
  async profile(profile: Profile) {
    return (await this.call<{ user: User }>('/me', { method: 'PATCH', body: profile })).user
  }
  emailCode(email: string) {
    return this.call<MailReceipt>('/me/email-code', { method: 'POST', body: { email } })
  }
  async changePassword(currentPassword: string, password: string) {
    await this.call('/me/password', { method: 'POST', body: { currentPassword, password } })
  }
  async sessions() {
    return (await this.call<{ sessions: DeviceSession[] }>('/me/sessions')).sessions
  }
  async revokeSessions(id?: string) {
    await this.call('/me/sessions' + (id ? '/' + encodeURIComponent(id) : ''), { method: 'DELETE' })
  }
  async deleteAccount(password: string) {
    this.leaving = true
    try {
      await this.call('/me', { method: 'DELETE', body: { password, confirm: 'DELETE' } })
    } catch (e) {
      this.leaving = false
      if (this.expiredWhileLeaving) this.expired()
      throw e
    }
  }
  async blocks() {
    return (await this.call<{ users: User[] }>('/me/blocks')).users
  }
  async block(userId: number, blocked: boolean) {
    await this.call('/me/blocks/' + userId, { method: blocked ? 'POST' : 'DELETE' })
    this.clearMedia()
  }
  async report(message: Message, reason: string) {
    await this.call('/rooms/' + message.roomId + '/messages/' + message.id + '/report', {
      method: 'POST',
      body: { reason },
    })
  }
  async reports() {
    return (await this.call<{ reports: Report[] }>('/moderation/reports')).reports
  }
  async decide(id: number, action: Decision, minutes?: number) {
    await this.call('/moderation/reports/' + id, { method: 'POST', body: { action, minutes } })
  }
  async mutes() {
    return (await this.call<{ mutes: Mute[] }>('/moderation/mutes')).mutes
  }
  async unmute(userId: number) {
    await this.call('/moderation/mutes/' + userId, { method: 'DELETE' })
  }
  async actions() {
    return (await this.call<{ actions: Action[] }>('/moderation/actions')).actions
  }
  portrait(user: User) {
    const key = user.id + ':' + user.avatarVersion
    let pending = this.portraits.get(key)
    if (!pending) {
      pending = this.call<Blob>('/users/' + user.id + '/avatar', { raw: true }).catch((e) => {
        this.portraits.delete(key)
        throw e
      })
      if (this.portraits.size >= 128) this.portraits.delete(this.portraits.keys().next().value!)
      this.portraits.set(key, pending)
    }
    return pending
  }
  private forget(m: Message) {
    this.album.clear(false, m)
    this.thumbs.delete('/rooms/' + m.roomId + '/messages/' + m.id + '/image?size=thumb')
  }
  async recall(m: Message) {
    const { message } = await this.call<{ message: Message }>(
      '/rooms/' + m.roomId + '/messages/' + m.id + '/recall',
      { method: 'POST', body: {} },
    )
    this.forget(message)
    return message
  }
  async rooms() {
    return (await this.call<{ rooms: Room[] }>(this.imV5 ? '/rooms?imV5=1' : '/rooms')).rooms
  }
  async info(id: number) {
    return this.call<RoomInfo>('/rooms/' + id)
  }
  async read(id: number, messageId: number) {
    await this.call(`/rooms/${id}/read`, { method: 'POST', body: { messageId } })
  }
  imV4 = false
  botEnabled = false
  async feedback() {
    return (await this.call<{ feedback: FeedbackItem[] }>('/me/feedback')).feedback
  }
  submitFeedback(text: string, screenshot?: File) {
    const context = {
      platform: native || 'web',
      version,
      build,
      network: navigator.onLine ? 'online' : 'offline',
    }
    const data = new FormData()
    if (screenshot) {
      data.set('screenshot', screenshot)
      data.set('text', text)
      data.set('context', JSON.stringify(context))
    }
    return this.call<{ id: number }>('/me/feedback', {
      method: 'POST',
      body: screenshot ? data : { text, context },
    })
  }
  async download(
    m: Message,
    kind: 'file' | 'image' | 'original',
    signal?: AbortSignal,
    progress?: (n: number, total: number) => void,
  ) {
    const size =
      kind === 'file' ? m.document?.bytes : kind === 'original' ? m.image?.original?.bytes : m.image?.bytes
    if (!size || m.recalled) throw new Error('资源已不可用')
    const path =
      '/rooms/' +
      m.roomId +
      '/messages/' +
      m.id +
      (kind === 'file' ? '/file' : '/image?size=' + (kind === 'original' ? 'original' : 'full'))
    const abort = new AbortController()
    const cancel = () => abort.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(cancel, 180000)
    try {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
      const url = this.base + '/api' + path
      const init: RequestInit = {
        method: 'GET',
        signal: abort.signal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { Authorization: 'Bearer ' + this.token },
      }
      const res = vaultSupported
        ? await cachedFetch(this.key, kind === 'file' ? 'files' : 'images', url, init)
        : await fetch(url, init)
      if (res.status === 401) this.expired()
      if (!res.ok || !res.body) throw new RequestError('资源已不可用', 'RESOURCE', res.status)
      const reader = res.body.getReader(),
        chunks: BlobPart[] = []
      let total = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > size) {
          await reader.cancel()
          throw new Error('文件大小不匹配')
        }
        chunks.push(value as BlobPart)
        progress?.(total, size)
      }
      if (total !== size) throw new Error('文件下载不完整')
      return new Blob(chunks, {
        type:
          kind === 'file'
            ? 'application/octet-stream'
            : kind === 'original'
              ? m.image!.original!.mime
              : 'image/webp',
      })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }
  imV3 = false
  private stickerCache = new Map<string, Promise<Blob>>()
  presence(patch?: Partial<Presence>) {
    return this.call<Presence>('/me/presence', patch ? { method: 'PATCH', body: patch } : {})
  }
  async stickers() {
    return (await this.call<{ stickers: Sticker[] }>('/me/stickers')).stickers
  }
  async addSticker(source: File | number, name?: string) {
    const body = new FormData()
    if (typeof source !== 'number') body.set('image', source)
    if (name) body.set('name', name)
    return this.call<{ sticker: Sticker; duplicate: boolean }>('/me/stickers', {
      method: 'POST',
      body: typeof source === 'number' ? { messageId: source, name } : body,
    })
  }
  async editStickers(patch: StickerChange) {
    const result = await this.call<{ stickers: Sticker[] }>('/me/stickers', { method: 'PATCH', body: patch })
    if (patch.remove) this.stickerCache.clear()
    return result.stickers
  }
  sticker(id: number, large = false) {
    const path = '/me/stickers/' + id + '?size=' + (large ? 'full' : 'thumb')
    return this.cachedSticker(path, path)
  }
  private cachedSticker(key: string, path: string) {
    let p = this.stickerCache.get(key)
    if (!p) {
      p = this.call<Blob>(path, { raw: true }).catch((e) => {
        this.stickerCache.delete(key)
        throw e
      })
      if (this.stickerCache.size >= 40) this.stickerCache.delete(this.stickerCache.keys().next().value!)
      this.stickerCache.set(key, p)
    }
    return p
  }
  imV2 = false
  private memberReady = false
  private checkMembers(id: number) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('会话已切换，请重试')
    if (!this.memberReady) throw new Error('正在连接…')
    if (!this.imV2) throw new Error('服务未启用提及，请重试连接或联系管理员')
  }
  async members(id: number, q = '', after = 0, signal?: AbortSignal) {
    this.checkMembers(id)
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('该用户目前不可见')
    const query = new URLSearchParams({ q, limit: '40' })
    if (after) query.set('after', String(after))
    return this.directory(id, query.toString(), signal)
  }
  async lookup(id: number, userId: number) {
    this.checkMembers(id)
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('该用户目前不可见')
    const members = await this.directory(id, 'ids=' + userId)
    return members.find((member) => member.id === userId && !!member.name)
  }
  private async directory(id: number, query: string, signal?: AbortSignal) {
    const unavailable = () =>
      new RequestError('成员服务暂不可用，请联系管理员检查路由', 'DIRECTORY_UNAVAILABLE', 404)
    try {
      const { members } = await this.call<{ members: Member[] }>('/rooms/' + id + '/members?' + query, {
        signal,
      })
      if (!Array.isArray(members)) throw unavailable()
      return members
    } catch (e) {
      if (e instanceof RequestError) {
        if (e.code === 'DIRECTORY_UNAVAILABLE' || (e.status === 404 && ['HTTP', 'NOT_FOUND'].includes(e.code)))
          throw unavailable()
        if (e.status === 403 || e.status === 404) throw new Error('无法查看该会话成员，请检查会话权限')
      }
      throw e
    }
  }
  mentions(id: number, messageId?: number) {
    return this.call<Inbox>(
      '/rooms/' + id + '/mentions',
      messageId ? { method: 'POST', body: { messageId } } : {},
    )
  }
  voice(m: Message) {
    return this.call<Blob>('/rooms/' + m.roomId + '/messages/' + m.id + '/voice', {
      raw: true,
      vault: { account: this.key, category: 'voice' },
    })
  }
  async history(id: number, params: Query = {}, signal?: AbortSignal) {
    if (params.filters) {
      const { filters, ...rest } = params
      return this.call<Page>('/rooms/' + id + '/search', {
        method: 'POST',
        body: { ...JSON.parse(filters), ...rest },
        signal,
      })
    }
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value))
    return this.call<Page>(`/rooms/${id}/messages?${search}`, {
      signal,
      vault: { account: this.key, category: 'chats' },
    })
  }
  private upload(path: string, data: FormData, progress: (percent: number) => void) {
    return new Promise<{ message: Message }>((resolve, reject) => {
      const request = new XMLHttpRequest()
      request.open('POST', this.base + '/api' + path)
      for (const [name, value] of Object.entries(transportHeaders())) request.setRequestHeader(name, value)
      const unsubscribe = observe(() => {
        if (!allowed()) request.abort()
      })
      request.addEventListener('loadend', unsubscribe, { once: true })
      request.timeout = 45000
      request.responseType = 'json'
      request.setRequestHeader('Authorization', 'Bearer ' + this.token)
      request.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total) progress(Math.floor((e.loaded / e.total) * 100))
      }
      request.onerror =
        request.ontimeout =
        request.onabort =
          () => reject(new RequestError('上传中断', 'CONNECTION', 0))
      request.onload = () => {
        const { message, error, code, retryAfter } = request.response || {}
        if (request.status >= 200 && request.status < 300 && message) return resolve({ message })
        if (request.status === 426) refused(request.response)
        if (request.status === 401) this.expired()
        reject(new RequestError(error || '上传未确认', code || 'HTTP', request.status, retryAfter))
      }
      request.send(data)
    })
  }
  async post(id: number, post: Post, progress?: (percent: number) => void) {
    await admit()
    if ((post.document || post.source?.original) && !this.imV4) throw new Error('当前服务不支持文件或原图')
    if ((post.stickerId || post.officialSticker) && !this.imV3) throw new Error('当前服务暂不支持贴纸')
    if ((post.voice || post.mentions?.length) && !this.imV2) throw new Error('当前服务尚未启用语音和提及')
    const http = async () => {
      await admit()
      const data = new FormData()
      data.set('text', post.text)
      data.set('clientId', post.clientId)
      if (post.stickerId) data.set('stickerId', String(post.stickerId))
      if (post.officialSticker) data.set('officialSticker', post.officialSticker)
      if (post.voice) data.set('voice', post.voice.file)
      if (post.mentions?.length) data.set('mentions', JSON.stringify(post.mentions))
      if (post.document) data.set('file', post.document)
      if (post.source?.original) {
        data.set('image', post.source.file)
        data.set('original', '1')
      }
      if (post.file) data.set('image', post.file.file)
      if (post.replyTo) data.set('replyTo', String(post.replyTo.id))
      const path = '/rooms/' + id + '/messages'
      return (
        progress && (post.voice || post.file || post.document || post.source)
          ? this.upload(path, data, progress)
          : this.call<{ message: Message }>(path, { method: 'POST', body: data })
      )
        .then(({ message }) => message)
        .catch(async (e) => {
          if (
            !this.acknowledgements.has(post.clientId) ||
            !(e instanceof RequestError) ||
            (e.status > 0 && e.status < 500)
          )
            throw e
          const page = await this.history(id, { clientId: post.clientId }).catch(() => undefined)
          const confirmed = page?.messages.find(
            (m) => m.user.id === this.user.id && m.clientId === post.clientId,
          )
          if (!confirmed) throw e
          return confirmed
        })
    }
    // A live echo is authoritative even when a proxy loses the HTTP response.
    const echo = new Promise<Message>((resolve) => this.acknowledgements.set(post.clientId, resolve))
    const ws = this.textSocket
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (
        !post.file &&
        !post.voice &&
        !post.source &&
        !post.document &&
        ws?.readyState === WebSocket.OPEN &&
        ws.bufferedAmount < 65536
      ) {
        const reply = new Promise<Message>((resolve, reject) => {
          // A lost echo is ambiguous. Replay the same UUID through the
          // compatible endpoint, which also returns an existing commit.
          const fallback = () => {
            if (this.acknowledgements.has(post.clientId) && !this.leaving) resolve(http())
            else reject(new RequestError('连接已关闭', 'CONNECTION', 0))
          }
          this.postErrors.set(post.clientId, reject)
          try {
            ws.send(
              JSON.stringify({
                type: 'post',
                roomId: id,
                clientId: post.clientId,
                text: post.text,
                stickerId: post.stickerId,
                officialSticker: post.officialSticker,
                mentions: post.mentions?.length ? post.mentions : undefined,
                replyTo: post.replyTo?.id,
              }),
            )
            timer = setTimeout(fallback, 3000)
          } catch {
            fallback()
          }
        })
        return await Promise.race([echo, reply])
      }
      return await Promise.race([echo, http()])
    } finally {
      clearTimeout(timer)
      this.postErrors.delete(post.clientId)
      this.acknowledgements.delete(post.clientId)
    }
  }
  albumPreview(m: Message, micro: boolean, signal: AbortSignal, force: boolean) {
    return this.album.read(m, micro, signal, force)
  }
  async photo(m: Message, large: boolean, signal?: AbortSignal) {
    const path = `/rooms/${m.roomId}/messages/${m.id}/image?size=` + (large ? 'full' : 'thumb')
    // A message sticker is room-scoped too. Session caches must not bypass revalidation.
    if (vaultSupported)
      return this.call<Blob>(path, { raw: true, signal, vault: { account: this.key, category: 'images' } })
    if (m.stickerId) return this.cachedSticker('msg:' + m.stickerId + ':' + large, path)
    if (large) return this.call<Blob>(path, { raw: true, signal })
    let pending = this.thumbs.get(path)
    if (!pending) {
      pending = this.call<Blob>(path, { raw: true }).catch((e) => {
        this.thumbs.delete(path)
        throw e
      })
      if (this.thumbs.size >= 72) this.thumbs.delete(this.thumbs.keys().next().value!)
      this.thumbs.set(path, pending)
    }
    return pending
  }
  async mediaCache() {
    const blobs = await Promise.allSettled([
      ...this.stickerCache.values(),
      ...this.thumbs.values(),
      ...this.portraits.values(),
    ])
    return this.album.bytes + blobs.reduce((sum, b) => sum + (b.status === 'fulfilled' ? b.value.size : 0), 0)
  }
  clearMedia(purgeAlbum = true) {
    this.album.clear(purgeAlbum)
    this.stickerCache.clear()
    this.thumbs.clear()
    this.portraits.clear()
  }
  async logout() {
    this.clearMedia()
    if (this.leaving) return
    this.leaving = true
    await this.call('/logout', { method: 'POST', keepalive: true })
  }
  connect(emit: (e: Incoming) => void): Link {
    this.memberReady = false
    this.notify = emit
    let socket: WebSocket | undefined
    let closed = false,
      delay = 800,
      timer = 0,
      handshake = 0,
      lastRetry = 0,
      hiddenAt = 0
    let opening = false,
      initial = true
    const schedule = () => {
      if (closed) return
      clearTimeout(handshake)
      this.memberReady = false
      emit({ type: 'down' })
      clearTimeout(timer)
      if (!allowed()) return
      timer = window.setTimeout(open, delay + Math.random() * 400)
      delay = Math.min(delay * 1.7, 15000)
    }
    const open = async () => {
      if (closed || socket || opening || !allowed()) return
      opening = true
      clearTimeout(timer)
      try {
        await admit(!initial)
      } catch {
        return
      } finally {
        opening = false
      }
      initial = false
      if (closed || socket || !allowed()) return
      let ws: WebSocket
      try {
        ws = socket = new WebSocket(this.base.replace(/^http/, 'ws') + '/ws' + socketQuery())
      } catch {
        schedule()
        return
      }
      handshake = window.setTimeout(() => {
        if (!closed && ws === socket) reset()
      }, 12000)
      ws.onopen = () => {
        if (!closed && ws === socket && allowed())
          ws.send(JSON.stringify({ type: 'auth', token: this.token, textV1: true, imV5: true }))
      }
      ws.onmessage = ({ data }) => {
        if (closed || ws !== socket) return
        let event:
          | Incoming
          | {
              type: 'postError'
              clientId: string
              error: string
              code: string
              status: number
              retryAfter?: number
            }
        try {
          const decoded = JSON.parse(data)
          if (decoded.type === 'upgrade') {
            if (decoded.status === 'compatible') void checkPolicy(true)
            else refused(decoded)
            return
          }
          event = decoded
        } catch {
          return
        }
        if (event.type === 'postError') {
          this.postErrors.get(event.clientId)?.(
            new RequestError(event.error, event.code, event.status, event.retryAfter),
          )
          return
        }
        if (event.type === 'ready') {
          this.memberReady = true
          this.imV5 = 'imV5' in event && event.imV5 === true
          this.imV4 = 'imV4' in event && event.imV4 === true
          this.botEnabled = 'bot' in event && event.bot === true
          this.imV3 = 'imV3' in event && event.imV3 === true
          this.imV2 = 'imV2' in event && event.imV2 === true
          this.textSocket = 'textV1' in event && event.textV1 === true ? ws : undefined
          clearTimeout(handshake)
          delay = 800
          this.clearMedia(false)
        } else if (event.type === 'message' && event.message.user.id === this.user.id) {
          this.acknowledgements.get(event.message.clientId)?.(event.message)
        } else if (event.type === 'accountDeleted' || event.type === 'blocks') {
          this.clearMedia()
        } else if (event.type === 'recall') {
          this.stickerCache.clear()
          this.forget(event.message)
        } else if (event.type === 'stickers') this.stickerCache.clear()
        emit(event)
      }
      ws.onclose = ({ code }) => {
        if (closed || socket !== ws) return
        this.textSocket = undefined
        clearTimeout(handshake)
        socket = undefined
        if (code === 4406) {
          refused(null)
          void checkPolicy(true)
          return
        }
        if (code === 4401 || code === 4403) {
          this.expired()
          return
        }
        schedule()
      }
    }
    const reset = () => {
      this.textSocket = undefined
      const old = socket
      socket = undefined
      old?.close()
      schedule()
    }
    const retry = () => {
      if (!closed && (!socket || socket.readyState > 1)) {
        socket = undefined
        open()
      }
    }
    const foreground = () => {
      if (document.hidden) {
        hiddenAt = Date.now()
        return
      }
      // Mobile WebViews may wake with a stale OPEN TCP connection.
      if (native !== 'windows' && socket && hiddenAt && Date.now() - hiddenAt > 25000) reset()
      hiddenAt = 0
      retry()
    }
    let suspended = !allowed()
    const stopWatching = observe(() => {
      if (!allowed()) {
        suspended = true
        reset()
      } else if (suspended) {
        suspended = false
        initial = true
        retry()
      }
    })
    window.addEventListener('online', retry)
    window.addEventListener('offline', reset)
    window.addEventListener('pageshow', foreground)
    document.addEventListener('visibilitychange', foreground)
    open()
    return {
      retry: () => {
        if (closed || Date.now() - lastRetry < 5000 || (socket && socket.readyState < 2 && !this.memberReady))
          return
        lastRetry = Date.now()
        if (socket) reset()
        retry()
      },
      disconnect: () => {
        closed = true
        stopWatching()
        this.memberReady = false
        clearTimeout(timer)
        clearTimeout(handshake)
        this.clearMedia(false)
        this.textSocket = undefined
        for (const reject of this.postErrors.values()) reject(new RequestError('连接已关闭', 'CONNECTION', 0))
        this.postErrors.clear()
        this.acknowledgements.clear()
        this.notify = undefined
        socket?.close()
        window.removeEventListener('online', retry)
        window.removeEventListener('offline', reset)
        window.removeEventListener('pageshow', foreground)
        document.removeEventListener('visibilitychange', foreground)
      },
      activity: (away) => {
        if (allowed() && this.imV3 && socket?.readyState === 1)
          socket.send(JSON.stringify({ type: 'activity', away }))
      },
      focus: (roomId) => {
        if (allowed() && this.imV5 && socket?.readyState === 1)
          socket.send(JSON.stringify({ type: 'focus', roomId }))
      },
      delivered: (roomId, messageId) => {
        if (allowed() && this.imV5 && socket?.readyState === 1)
          socket.send(JSON.stringify({ type: 'delivered', roomId, messageId }))
      },
      typing: (roomId, active = true) => {
        if (allowed() && socket?.readyState === 1 && (active || this.imV5))
          socket.send(JSON.stringify({ type: 'typing', roomId, ...(this.imV5 ? { active } : {}) }))
      },
    }
  }
}
