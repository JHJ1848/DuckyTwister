import { cache, type Post, type Session } from './model'
import {
  deletePendingBlob,
  deletePendingRoom,
  getPendingBlob,
  putPendingBlob,
  vaultSupported,
} from './localVault'

type Media = Pick<Post, 'document' | 'voice' | 'source' | 'file'>
const encoder = new TextEncoder()
const limit = 17 * 1024 ** 2
const writes = new Set<Promise<void>>()

// An upgrade may close the WebView while other rooms are still preparing uploads.
export function trackPendingWrite(job: Promise<void>) {
  writes.add(job)
  void job.finally(() => writes.delete(job))
}
export async function flushPendingMedia() {
  while (writes.size) await Promise.allSettled(writes)
}

// Keep names, MIME types and voice information inside the protected payload.
function pack(post: Media) {
  const file = post.document ?? post.source?.file ?? post.file?.file ?? post.voice?.file
  if (!file?.size) throw Error('EMPTY')
  const header = new Blob([
    JSON.stringify({
      name: file.name,
      type: file.type,
      size: file.size,
      lastModified: file.lastModified,
      kind: post.voice ? 'voice' : post.source ? 'original' : post.file ? 'image' : 'document',
      duration: post.voice?.duration,
      info: post.file?.info,
    }),
  ])
  if (header.size > 8192 || file.size > 16 * 1024 ** 2) throw Error('SIZE')
  return new Blob([String(header.size).padStart(4, '0'), header, file])
}
async function unpack(data: Blob): Promise<Media> {
  if (!data.size || data.size > limit) throw Error('SIZE')
  const n = Number(await data.slice(0, 4).text())
  if (!Number.isSafeInteger(n) || n <= 0 || n > 8192) throw Error('HEADER')
  const meta = JSON.parse(await data.slice(4, 4 + n).text())
  const bytes = data.slice(4 + n)
  if (!bytes.size || bytes.size !== meta.size || typeof meta.name !== 'string' || typeof meta.type !== 'string')
    throw Error('INTEGRITY')
  const file = new File([bytes], meta.name, { type: meta.type, lastModified: meta.lastModified })
  switch (meta.kind) {
    case 'document':
      return { document: file }
    case 'image':
      return { file: { file, info: meta.info } }
    case 'original':
      return { source: { file, original: true, compact: false } }
    case 'voice':
      return { voice: { file, duration: meta.duration, mime: file.type } }
    default:
      throw Error('KIND')
  }
}

// Web and mobile use a session-bound key. No token or decryption key is written to IndexedDB.
async function cipher(account: string, id: string, iv: Uint8Array<ArrayBuffer>) {
  const session = cache.get<Session | null>('session', null)
  if (!session?.token || session.base + ':' + session.user.id !== account) throw Error('SESSION')
  const secret = await crypto.subtle.importKey('raw', encoder.encode(session.token), 'HKDF', false, [
    'deriveKey',
  ])
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(account), info: encoder.encode('ducky-outbox-v1') },
    secret,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  return { key, algorithm: { name: 'AES-GCM', iv, additionalData: encoder.encode(id) } }
}

function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('ducky-outbox-v1', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('media')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('media', mode)
        tx.onabort = () => reject(tx.error)
        const request = action(tx.objectStore('media'))
        tx.oncomplete = () => resolve(request.result)
      } catch (e) {
        reject(e)
      } finally {
        db.close()
      }
    }
  })
}

export async function saveMedia(account: string, room: number, post: Post, active: () => boolean) {
  if (!cache.get('remember', true) || cache.isPrivate(account)) return false
  const data = pack(post)
  const id = room + ':' + post.clientId
  if (vaultSupported) await putPendingBlob(account, id, data)
  else {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const { key, algorithm } = await cipher(account, id, iv)
    const sealed = await crypto.subtle.encrypt(algorithm, key, await data.arrayBuffer())
    if (!active()) return false
    await transaction('readwrite', (store) => store.put({ iv, sealed }, [account, room, post.clientId]))
  }
  if (!active()) {
    await removeMedia(account, room, post.clientId)
    return false
  }
  return true
}
export async function readMedia(account: string, room: number, clientId: string) {
  if (!cache.get('remember', true) || cache.isPrivate(account)) throw Error('SESSION')
  const id = room + ':' + clientId
  if (vaultSupported) {
    const data = await getPendingBlob(account, id)
    if (!data) throw Error('MISSING')
    return unpack(data)
  }
  const value = await transaction('readonly', (store) => store.get([account, room, clientId]))
  if (!value || value.sealed.byteLength > limit + 16) throw Error('MISSING')
  const { key, algorithm } = await cipher(account, id, value.iv)
  return unpack(new Blob([await crypto.subtle.decrypt(algorithm, key, value.sealed)]))
}
export async function removeMedia(account: string, room?: number, clientId?: string) {
  if (vaultSupported) {
    if (clientId) return deletePendingBlob(account, room + ':' + clientId)
    return deletePendingRoom(account, room)
  }
  const prefix = room === undefined ? [account] : [account, room]
  const range = clientId ? [...prefix, clientId] : IDBKeyRange.bound(prefix, [...prefix, []])
  await transaction('readwrite', (store) => store.delete(range))
}
