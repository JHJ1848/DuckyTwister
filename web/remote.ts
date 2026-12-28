import type { Client, Incoming, Link, Message, Page, Post, Query, Room, RoomInfo, Session, User } from './model'
import { normalizeServer } from './model'

export class RequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message)
  }
}
type Options = { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; raw?: boolean }
async function request<T>(base: string, token: string, path: string, opts: Options = {}): Promise<T> {
  const headers = new Headers()
  if (token) headers.set('Authorization', 'Bearer ' + token)
  const { method = 'GET', body, raw } = opts
  const multipart = body instanceof FormData
  if (body !== undefined && !multipart) headers.set('Content-Type', 'application/json')
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), multipart || raw ? 45000 : 15000)
  try {
    const res = await fetch(base + '/api' + path, {
      method,
      headers,
      body: multipart ? body : JSON.stringify(body),
      credentials: 'omit',
      signal: abort.signal,
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
    if (!res.ok) {
      const error = await res.json().catch(() => ({}))
      throw new RequestError(error.error || '服务请求失败，请核对服务地址', error.code || 'HTTP', res.status)
    }
    if (raw) {
      if (!res.headers.get('Content-Type')?.startsWith('image/webp')) throw new Error('invalid image')
      return (await res.blob()) as T
    }
    return await res.json()
  } catch (e) {
    if (e instanceof RequestError) throw e
    throw new RequestError(
      abort.signal.aborted ? '连接超时，请重试' : '无法连接到Ducky Twister，请检查网络和服务地址',
      'CONNECTION',
      0,
    )
  } finally {
    clearTimeout(timer)
  }
}
export async function enter(
  address: string,
  register: boolean,
  credentials: { name: string; password: string; invite?: string; avatar: number },
): Promise<Session> {
  const base = normalizeServer(address)
  const { user, token } = await request<Session>(base, '', register ? '/register' : '/login', {
    method: 'POST',
    body: credentials,
  })
  if (!token || !user?.id) throw new Error('未识别到Ducky Twister服务，请检查地址')
  return { base, user, token }
}
export class Remote implements Client {
  readonly demo = false
  readonly key: string
  readonly base: string
  user: User
  private token: string
  private notify?: (event: Incoming) => void
  // A bounded, in-memory cache prevents downloading a thumbnail again on every room switch.
  private thumbs = new Map<string, Promise<Blob>>()
  constructor(session: Session) {
    this.base = normalizeServer(session.base)
    this.key = this.base + ':' + session.user.id
    this.user = session.user
    this.token = session.token
  }
  private async call<T>(path: string, opts?: Options): Promise<T> {
    try {
      return await request<T>(this.base, this.token, path, opts)
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) this.notify?.({ type: 'expired' })
      throw e
    }
  }
  async me() {
    return (await this.call<{ user: User }>('/me')).user
  }
  async profile(avatar: number) {
    return (await this.call<{ user: User }>('/me', { method: 'PATCH', body: { avatar } })).user
  }
  async rooms() {
    return (await this.call<{ rooms: Room[] }>('/rooms')).rooms
  }
  async info(id: number) {
    return this.call<RoomInfo>('/rooms/' + id)
  }
  async create(name: string, cover: number) {
    return (await this.call<{ room: Room }>('/rooms', { method: 'POST', body: { name, cover } })).room
  }
  async join(code: string) {
    return (await this.call<{ room: Room }>('/join', { method: 'POST', body: { code } })).room
  }
  async rotate(id: number) {
    return (await this.call<{ room: Room }>(`/rooms/${id}/rotate`, { method: 'POST' })).room
  }
  async leave(id: number) {
    await this.call('/rooms/' + id, { method: 'DELETE' })
    this.thumbs.clear()
  }
  async read(id: number, messageId: number) {
    await this.call(`/rooms/${id}/read`, { method: 'POST', body: { messageId } })
  }
  async history(id: number, params: Query = {}) {
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value))
    return this.call<Page>(`/rooms/${id}/messages?${search}`)
  }
  async post(id: number, post: Post) {
    const data = new FormData()
    data.set('text', post.text)
    data.set('clientId', post.clientId)
    if (post.file) data.set('image', post.file.file)
    if (post.replyTo) data.set('replyTo', String(post.replyTo.id))
    return (await this.call<{ message: Message }>(`/rooms/${id}/messages`, { method: 'POST', body: data }))
      .message
  }
  async photo(m: Message, large: boolean) {
    const path = `/rooms/${m.roomId}/messages/${m.id}/image?size=` + (large ? 'full' : 'thumb')
    if (large) return this.call<Blob>(path, { raw: true })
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
  async logout() {
    this.thumbs.clear()
    await this.call('/logout', { method: 'POST' })
  }
  connect(emit: (e: Incoming) => void): Link {
    this.notify = emit
    let socket: WebSocket | undefined
    let closed = false,
      delay = 800,
      timer = 0
    const schedule = () => {
      if (closed) return
      emit({ type: 'down' })
      clearTimeout(timer)
      timer = window.setTimeout(open, delay + Math.random() * 400)
      delay = Math.min(delay * 1.7, 15000)
    }
    const open = () => {
      if (closed || socket) return
      clearTimeout(timer)
      let ws: WebSocket
      try {
        ws = socket = new WebSocket(this.base.replace(/^http/, 'ws') + '/ws')
      } catch {
        schedule()
        return
      }
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: this.token }))
      ws.onmessage = ({ data }) => {
        if (closed || ws !== socket) return
        let event: Incoming
        try {
          event = JSON.parse(data)
        } catch {
          return
        }
        if (event.type === 'ready') delay = 800
        emit(event)
      }
      ws.onclose = ({ code }) => {
        if (closed || socket !== ws) return
        socket = undefined
        if (code === 4401) {
          emit({ type: 'expired' })
          return
        }
        schedule()
      }
    }
    const retry = () => {
      if (!closed && (!socket || socket.readyState > 1)) {
        socket = undefined
        open()
      }
    }
    const foreground = () => {
      if (!document.hidden) retry()
    }
    window.addEventListener('online', retry)
    document.addEventListener('visibilitychange', foreground)
    open()
    return {
      retry,
      disconnect: () => {
        closed = true
        clearTimeout(timer)
        this.notify = undefined
        socket?.close()
        window.removeEventListener('online', retry)
        document.removeEventListener('visibilitychange', foreground)
      },
      typing: (roomId) => {
        if (socket?.readyState === 1) socket.send(JSON.stringify({ type: 'typing', roomId }))
      },
    }
  }
}
