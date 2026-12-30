import { businessFetch as fetch } from './compat'
import { cache, type Message } from './model'
import { cachedFetch, vaultSupported } from './localVault'

type Preview = { image: HTMLImageElement; tag: string; bytes: number }
type Load = (
  path: string,
  options: {
    signal: AbortSignal
    preview: (url: string, init: RequestInit) => Promise<Response>
  },
) => Promise<Response>
type Pending = { controller: AbortController; value: Promise<HTMLImageElement>; users: number }
const memoryLimit = 6 * 1024 ** 2
const diskLimit = 8 * 1024 ** 2
const valid = (tag: string) => /^(?:W\/)?"[a-z0-9._:-]{1,145}"$/i.test(tag)
const cancelled = () => new DOMException('Cancelled', 'AbortError')
async function digest(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

// Browser fallback only. Windows keeps its existing encrypted, movable per-account vault.
async function storage(account: string) {
  return 'ducky-album-v1-' + (await digest(account))
}
async function browserCopy(account: string, key: string) {
  if (!cache.get('remember', true) || !globalThis.caches || !crypto.subtle) return
  const name = await storage(account)
  const disk = await caches.open(name)
  const path = location.origin + '/.album/' + (await digest(key))
  const hit = await disk.match(path, { ignoreSearch: true })
  return { disk, path, hit, name }
}
type Copy = Awaited<ReturnType<typeof browserCopy>>
let saving = Promise.resolve()
let budget: { name: string; entries: Map<string, number>; bytes: number; changes: number } | undefined
function persist(copy: Copy, blob: Blob, tag: string, signal: AbortSignal) {
  if (!copy || !valid(tag) || blob.size > 256 * 1024) return
  const { disk, path, name } = copy
  saving = saving
    .then(async () => {
      if (signal.aborted) return
      await disk.delete(path, { ignoreSearch: true })
      await disk.put(
        path + '?bytes=' + blob.size,
        new Response(blob, { headers: { ETag: tag, 'Content-Type': 'image/webp' } }),
      )
      // Reconcile other tabs periodically. Do not enumerate the whole cache per preview.
      if (!budget || budget.name !== name || ++budget.changes >= 64) {
        const entries = new Map<string, number>()
        let total = 0
        for (const request of await disk.keys()) {
          const item = new URL(request.url)
          const size = Number(item.searchParams.get('bytes')) || diskLimit
          entries.set(item.origin + item.pathname, size)
          total += size
        }
        budget = { name, entries, bytes: total, changes: 0 }
      } else {
        budget.bytes += blob.size - (budget.entries.get(path) ?? 0)
        budget.entries.delete(path)
        budget.entries.set(path, blob.size)
      }
      const current = budget
      while (current.entries.size && (current.bytes > diskLimit || current.entries.size > 2048)) {
        const [url, size] = current.entries.entries().next().value!
        await disk.delete(url, { ignoreSearch: true })
        current.entries.delete(url)
        current.bytes -= size
      }
    })
    .catch(() => {})
}
export class AlbumCache {
  private entries = new Map<string, Preview>()
  private pending = new Map<string, Pending>()
  private used = 0
  constructor(
    private account: string,
    private load: Load,
  ) {}
  get bytes() {
    return this.used
  }
  private remove(key: string) {
    const hit = this.entries.get(key)
    if (!hit) return
    this.entries.delete(key)
    this.used -= hit.bytes
    URL.revokeObjectURL(hit.image.src)
  }
  clear(purge = false, message?: Message) {
    const matches = (key: string) =>
      !message || key.startsWith('/rooms/' + message.roomId + '/messages/' + message.id + '/')
    for (const key of this.entries.keys()) if (matches(key)) this.remove(key)
    for (const [key, job] of this.pending)
      if (matches(key)) {
        this.pending.delete(key)
        job.controller.abort()
      }
    if (purge && !vaultSupported && globalThis.caches)
      saving = saving
        .then(async () => {
          budget = undefined
          await caches.delete(await storage(this.account))
        })
        .catch(() => {})
  }
  async read(m: Message, micro: boolean, signal: AbortSignal, force = false) {
    const path = '/rooms/' + m.roomId + '/messages/' + m.id + '/image?size=' + (micro ? 'micro' : 'thumb')
    const key = path + '#' + JSON.stringify([m.clientId, m.createdAt, m.image?.bytes])
    if (signal.aborted || m.recalled || !m.image) throw cancelled()
    let job = this.pending.get(key)
    if (!job) {
      const controller = new AbortController()
      const value = this.resolve(key, path, controller.signal, force).finally(() => {
        if (this.pending.get(key)?.controller === controller) this.pending.delete(key)
      })
      job = { controller, value, users: 0 }
      this.pending.set(key, job)
    }
    job.users++
    const release = () => {
      if (--job.users === 0 && this.pending.get(key) === job) {
        this.pending.delete(key)
        job.controller.abort()
      }
    }
    signal.addEventListener('abort', release, { once: true })
    try {
      const image = await job.value
      if (signal.aborted) throw cancelled()
      return image
    } finally {
      signal.removeEventListener('abort', release)
      if (!signal.aborted) release()
    }
  }
  private async resolve(key: string, path: string, signal: AbortSignal, force: boolean) {
    const hot = force ? undefined : this.entries.get(key)
    let copy: Copy
    const response = await this.load(path, {
      signal,
      preview: async (url, init) => {
        if (!hot && vaultSupported) return cachedFetch(this.account, 'images', url, init, key, force)
        if (!hot && !vaultSupported) copy = await browserCopy(this.account, key).catch(() => undefined)
        const tag = force ? '' : hot?.tag || copy?.hit?.headers.get('etag') || ''
        const headers = new Headers(init.headers)
        if (valid(tag)) headers.set('If-None-Match', tag)
        const res = await fetch(url, { ...init, headers })
        if (res.status !== 304) return res
        if (tag && res.headers.get('etag') === tag) {
          if (hot) return res
          if (copy?.hit) return copy.hit
        }
        return fetch(url, init)
      },
    }).catch((error) => {
      if ([401, 403, 404, 410].includes(error?.status)) {
        this.remove(key)
        if (copy) void copy.disk.delete(copy.path, { ignoreSearch: true }).catch(() => {})
      }
      throw error
    })
    if (signal.aborted) throw cancelled()
    if (response.status === 304 && hot) {
      if (this.entries.delete(key)) this.entries.set(key, hot)
      return hot.image
    }
    const tag = response.headers.get('etag') || ''
    const blob = await response.blob()
    if (blob.type !== 'image/webp' || !blob.size || blob.size > 1024 * 1024) throw Error('Invalid preview')
    const image = new Image()
    image.decoding = 'async'
    image.draggable = false
    image.src = URL.createObjectURL(blob)
    try {
      await image.decode()
      if (signal.aborted) throw cancelled()
      if (!image.naturalWidth || Math.max(image.naturalWidth, image.naturalHeight) > 512)
        throw Error('Invalid preview size')
    } catch (e) {
      URL.revokeObjectURL(image.src)
      throw e
    }
    if (response !== copy?.hit) persist(copy, blob, tag, signal)
    this.remove(key)
    const bytes = blob.size + image.naturalWidth * image.naturalHeight * 4
    this.entries.set(key, { image, tag, bytes })
    this.used += bytes
    // Prefer discarding larger hover previews before evicting the micro grid.
    while (this.used > memoryLimit) {
      const oldestThumb = Array.from(this.entries.keys()).find(
        (item) => item.includes('?size=thumb#') && item !== key,
      )
      this.remove(oldestThumb ?? this.entries.keys().next().value!)
    }
    return image
  }
}
