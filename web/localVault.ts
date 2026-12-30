import { businessFetch as fetch } from './compat'
import { host } from './WindowChrome'
import { accountStore, cache } from './model'

export const vaultSupported = !!host
type Kind = 'chats' | 'images' | 'voice' | 'files'
export type VaultStatus = {
  root: string
  defaultRoot: string
  previous: string[]
  sizes: Record<Kind, number>
  free: number
  plan?: { token: string; source: string; target: string; bytes: number; free: number }
}
export type VaultAction =
  | 'status'
  | 'open'
  | 'browse'
  | 'preview'
  | 'default'
  | 'move'
  | 'relocate'
  | 'clean'
  | 'purge'
type Progress = (stage: string, done: number, total: number) => void
type Meta = { tag: string; mime: string }
type Reply = {
  type: string
  id: string
  chunk?: string
  stage?: string
  done: number
  total: number
  result: unknown
  error?: string
}
const requests = new Map<string, (reply: Reply) => void>()
host?.addEventListener('message', (e) => {
  const reply = (e as MessageEvent<Reply>).data
  if (reply?.type === 'ducky:vault') requests.get(reply.id)?.(reply)
})
async function hash(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
async function send<T>(account: string, action: string, fields: object = {}, progress?: Progress) {
  if (!host) throw Error('UNAVAILABLE')
  const owner = await hash(account)
  const id = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const chunks: Uint8Array<ArrayBuffer>[] = []
    const finish = () => {
      requests.delete(id)
      clearTimeout(timer)
    }
    const timeout = () => {
      finish()
      reject(Error('TIMEOUT'))
    }
    let timer = window.setTimeout(timeout, progress ? 600000 : 30000)
    requests.set(id, (r) => {
      if (r.stage) {
        clearTimeout(timer)
        timer = window.setTimeout(timeout, 600000)
        progress?.(r.stage, r.done, r.total)
        return
      }
      if (r.chunk) {
        try {
          chunks.push(Uint8Array.from(atob(r.chunk), (c) => c.charCodeAt(0)))
        } catch {
          finish()
          reject(Error('INTEGRITY'))
        }
        return
      }
      finish()
      if (r.error)
        return reject(r.error === 'CANCELLED' ? new DOMException('Cancelled', 'AbortError') : Error(r.error))
      if (action === 'get' && r.result !== null) {
        const blob = new Blob(chunks)
        if (blob.size !== r.result) return reject(Error('INTEGRITY'))
        return resolve(blob as T)
      }
      resolve(r.result as T)
    })
    try {
      host!.postMessage('ducky:vault:' + JSON.stringify({ ...fields, account: owner, id, action }))
    } catch (e) {
      finish()
      reject(e)
    }
  })
}
let queued = Promise.resolve()
let generation = 0
function enqueue<T>(run: () => Promise<T>) {
  const promise = queued.then(run)
  queued = promise.then(
    () => {},
    () => {},
  )
  return promise
}
function store(account: string, category: Kind, key: string, meta: Meta, data: Blob) {
  const run = async () => {
    const tx = crypto.randomUUID()
    for (let offset = 0; offset < data.size; offset += 240000) {
      const block = data.slice(offset, offset + 240000)
      const chunk = await new Promise<string>((res, rej) => {
        const reader = new FileReader()
        reader.onerror = () => rej(reader.error)
        reader.onload = () => res(String(reader.result).split(',')[1])
        reader.readAsDataURL(block)
      })
      await send(account, 'put', { category, key, ...meta, offset, size: data.size, tx, chunk })
    }
  }
  return enqueue(run)
}

// A reserved authenticated tag keeps unsent media outside the evictable file cache.
async function pendingMeta(id: string) {
  const match = /^([0-9]+):[a-z0-9-]+$/i.exec(id)
  if (!match) throw Error('UNSAFE')
  const room = await hash('pending-room:' + match[1])
  const key = await hash('pending-file:' + id)
  return { key, room, tag: 'pending-v1:' + room, mime: 'application/octet-stream' }
}
export async function putPendingBlob(account: string, id: string, data: Blob): Promise<void> {
  if (!data.size || data.size > 17 * 1048576) throw Error('SIZE')
  const meta = await pendingMeta(id)
  await store(account, 'files', meta.key, meta, data)
}
export async function getPendingBlob(account: string, id: string) {
  const meta = await pendingMeta(id)
  return enqueue(() => send<Blob | null>(account, 'get', { category: 'files', ...meta }))
}
export async function deletePendingBlob(account: string, id: string): Promise<void> {
  const { room, key } = await pendingMeta(id)
  await enqueue(() => send(account, 'deletePending', { scope: 'item', room, key }))
}
export async function deletePendingRoom(account: string, room?: number): Promise<void> {
  const fields =
    room === undefined ? { scope: 'all' } : { scope: 'room', room: await hash('pending-room:' + room) }
  await enqueue(() => send(account, 'deletePending', fields))
}
const stateKey = '0'.repeat(64)
const stateMeta = { category: 'chats', key: stateKey, tag: 'state-v1', mime: 'application/json' }
let active = ''
let flush: (() => Promise<void>) | undefined

// The WebView journal covers edits still waiting for a durable native write, including deletes.
export async function loadLocalAccount(account: string) {
  if (!vaultSupported || !cache.get('remember', true)) return
  const previous = flush
  if (previous) await previous().catch(() => {})
  const state = await send<Blob | null>(account, 'get', stateMeta)
  const values = new Map<string, string>(state ? JSON.parse(await state.text()) : [])
  const namespace = 'duckytwister:'
  const prefix = namespace + account
  const accepts = (key: string) =>
    key.startsWith(account) &&
    /^(?:draft|outbox|position|recent-searches|saved|local-cutoffs|grants)(?:$|:)/.test(
      key.slice(account.length),
    )
  const pending = new Map<string, string>()
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith(prefix) || !accepts(k.slice(namespace.length))) continue
    const item = localStorage.getItem(k)
    if (item === null) continue
    const name = k.slice(namespace.length)
    if (item === '!deleted') values.delete(name)
    else {
      JSON.parse(item)
      values.set(name, item)
    }
    pending.set(name, item)
  }
  let timer = 0
  let writing: Promise<void> | undefined
  async function commit() {
    clearTimeout(timer)
    if (writing) await writing
    if (!pending.size) return
    const batch = new Map(pending)
    const data = new Blob([JSON.stringify([...values])])
    writing = store(account, 'chats', stateKey, stateMeta, data)
    try {
      await writing
      for (const [k, value] of batch) {
        if (pending.get(k) !== value) continue
        pending.delete(k)
        if (localStorage.getItem('duckytwister:' + k) === value) localStorage.removeItem('duckytwister:' + k)
      }
    } finally {
      writing = undefined
    }
  }
  function edit(k: string, value: string | null) {
    const marker = value ?? '!deleted'
    localStorage.setItem('duckytwister:' + k, marker)
    pending.set(k, marker)
    if (value === null) values.delete(k)
    else values.set(k, value)
    clearTimeout(timer)
    timer = window.setTimeout(() => void commit().catch(() => {}), 180)
  }
  active = account
  flush = commit
  accountStore.current = { accepts, values, edit }
  if (pending.size) await commit()
}
export function detachLocalAccount() {
  const old = active
  active = ''
  accountStore.current = undefined
  void flush?.().catch(() => {})
  flush = undefined
  if (old) generation++
}
export async function vaultAction(account: string, action: VaultAction, progress: Progress, path?: string) {
  if (active === account && action !== 'relocate') await flush?.()
  if (action === 'purge') generation++
  const run = () => send<VaultStatus>(account, action, { path }, progress)
  // Queue durable writes behind the cutover. The WebView journal remains live.
  if (action === 'move') return enqueue(run)
  await queued
  const result = await run()
  if (action === 'relocate' && active === account) await flush?.()
  return result
}
export function cancelVaultMigration(account: string, token: string) {
  return send(account, 'cancel', { path: token })
}

// A local copy can only be consumed after the authenticated server authorizes this exact representation.
export async function cachedFetch(
  account: string,
  category: Kind,
  url: string,
  init: RequestInit,
  representation?: string,
  force = false,
): Promise<Response> {
  if (!vaultSupported || active !== account || !new Headers(init.headers).has('Authorization'))
    return fetch(url, init)
  const version = generation
  const key = await hash(representation ? url + '\0' + representation : url)
  const lookup = force
    ? Promise.resolve(null)
    : send<Meta | null>(account, 'head', { category, key }).catch(() => null)
  const meta = await Promise.race([lookup, new Promise<null>((resolve) => setTimeout(() => resolve(null), 90))])
  const headers = new Headers(init.headers)
  if (meta && /^(?:W\/)?"[a-z0-9._:-]{1,145}"$/i.test(meta.tag)) headers.set('If-None-Match', meta.tag)
  let response = await fetch(url, { ...init, headers })
  if (response.status === 304) {
    if (meta && response.headers.get('etag') === meta.tag) {
      const data = await send<Blob | null>(account, 'get', { category, key, ...meta }).catch(() => null)
      if (init.signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
      if (data && version === generation && active === account)
        return new Response(data, {
          headers: { 'Content-Type': meta.mime, 'Content-Length': String(data.size), ETag: meta.tag },
        })
    }
    if (version !== generation || active !== account) throw new DOMException('Cancelled', 'AbortError')
    response = await fetch(url, init)
  }
  const tag = response.headers.get('etag') || 'legacy-no-validator'
  const mime = response.headers.get('content-type') || 'application/octet-stream'
  if (response.status === 200 && tag.length <= 160 && mime.length <= 160) {
    void response
      .clone()
      .blob()
      .then((blob) => {
        if (blob.size && blob.size <= 17 * 1048576 && version === generation && account === active)
          return store(account, category, key, { tag, mime }, blob)
      })
      .catch(() => {})
  }
  return response
}
