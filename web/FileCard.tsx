import { useSyncExternalStore } from 'react'
import {
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  FolderOpen,
  RotateCcw,
  X,
} from 'lucide-react'
import { bytes, errorText, native, uuid, type Client, type Message } from './model'
import { t } from './i18n'
import './file-card.css'

type Kind = 'file' | 'image' | 'original'
type Action = 'start' | 'chunk' | 'end' | 'cancel' | 'reveal'
type Command =
  | { action: 'start'; id: string; name: string; size: number }
  | { action: 'chunk'; id: string; data: string }
  | { action: 'end' | 'cancel' | 'reveal'; id: string }
type Ack = { id: string; action: Action; ok: boolean; cancelled?: boolean }
type Transport = { reveal: boolean; send: (command: Command) => void }
type Phase = 'receiving' | 'saving' | 'ready' | 'error' | 'missing'
type State = { phase: Phase; percentage?: number; error?: string; nativeId?: string }
type Downloads = {
  states: Map<string, State>
  requests: Map<string, AbortController>
  listeners: Set<() => void>
}

const byClient = new WeakMap<Client, Downloads>()
const keyFor = (id: number, kind: Kind) => `${id}:${kind}`
let saveQueue = Promise.resolve()

function downloads(client: Client) {
  let store = byClient.get(client)
  if (!store) {
    store = { states: new Map(), requests: new Map(), listeners: new Set() }
    byClient.set(client, store)
  }
  return store
}

function change(store: Downloads, key: string, state?: State) {
  if (state) store.states.set(key, state)
  else store.states.delete(key)
  store.listeners.forEach((listener) => listener())
}

function bridge(): Transport | undefined {
  const host = window as Window & {
    chrome?: { webview?: { postMessage: (value: string) => void } }
    duckyFiles?: { postMessage: (value: string) => void }
    webkit?: { messageHandlers?: { duckyFiles?: { postMessage: (value: Command) => void } } }
  }
  if (native === 'windows' && host.chrome?.webview)
    return {
      reveal: true,
      send: (command) => host.chrome!.webview!.postMessage('ducky:file:' + JSON.stringify(command)),
    }
  if (native === 'android' && host.duckyFiles)
    return { reveal: false, send: (command) => host.duckyFiles!.postMessage(JSON.stringify(command)) }
  if (native === 'ios' && host.webkit?.messageHandlers?.duckyFiles)
    return { reveal: false, send: (command) => host.webkit!.messageHandlers!.duckyFiles!.postMessage(command) }
}

const cancellation = () => new DOMException(t('已取消下载'), 'AbortError')

function send(transport: Transport, command: Command, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(cancellation())
    const finish = (error?: unknown) => {
      clearTimeout(timer)
      window.removeEventListener('ducky-file', received)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(cancellation())
    const received = (event: Event) => {
      const ack = (event as CustomEvent<Ack>).detail
      if (ack?.id !== command.id || ack.action !== command.action) return
      finish(ack.ok ? undefined : ack.cancelled ? cancellation() : new Error(t('无法保存文件')))
    }
    const timeout = command.action === 'start' || command.action === 'end' ? 240_000 : 20_000
    const timer = window.setTimeout(() => finish(new Error(t('保存超时，请重试'))), timeout)
    window.addEventListener('ducky-file', received)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      transport.send(command)
    } catch (error) {
      finish(error)
    }
  })
}

function filename(value: string) {
  const safe = value
    .replace(/[\\/:*?"<>|\p{Cc}\p{Bidi_Control}]/gu, '_')
    .trim()
    .replace(/[. ]+$/, '')
  if (!safe) return t('聊天附件')
  return /^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i.test(safe) ? '_' + safe : safe
}

function base64(chunk: ArrayBuffer) {
  const bytes = new Uint8Array(chunk)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x2000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x2000))
  return window.btoa(binary)
}

export async function saveBlob(blob: Blob, name: string, signal: AbortSignal): Promise<string | undefined> {
  if (signal.aborted) throw cancellation()
  const target = bridge()
  if (!target) {
    const link = document.createElement('a')
    const url = URL.createObjectURL(blob)
    link.href = url
    link.download = filename(name)
    link.hidden = true
    const dialogs = document.querySelectorAll('dialog[open]')
    ;(dialogs[dialogs.length - 1] || document.body).append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000)
    return
  }

  const transfer = saveQueue.then(async () => {
    const id = uuid()
    if (signal.aborted) throw cancellation()
    try {
      await send(target, { action: 'start', id, name: filename(name), size: blob.size }, signal)
      const chunkSize = 128 * 1024
      for (let offset = 0; offset < blob.size; offset += chunkSize) {
        const data = base64(await blob.slice(offset, offset + chunkSize).arrayBuffer())
        await send(target, { action: 'chunk', id, data }, signal)
      }
      await send(target, { action: 'end', id }, signal)
      return target.reveal ? id : undefined
    } catch (error) {
      try {
        target.send({ action: 'cancel', id })
      } catch {
        /* The host may already be closed. */
      }
      throw error
    }
  })
  saveQueue = transfer.then(
    () => undefined,
    () => undefined,
  )
  return transfer
}

export function photoDownload(message: Message) {
  const mime = message.image?.original?.mime
  const extension = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp'
  return {
    kind: message.image?.original ? ('original' as const) : ('image' as const),
    name: `photo-${message.id}.${extension}`,
  }
}

function mediaFilename(name: string, blob: Blob) {
  const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[
    blob.type
  ]
  return extension ? name.replace(/\.[a-z]+$/i, '.' + extension) : name
}

export async function downloadFile(client: Client, message: Message, kind: Kind, name: string) {
  const store = downloads(client)
  const key = keyFor(message.id, kind)
  if (store.requests.has(key)) return false
  const controller = new AbortController()
  store.requests.set(key, controller)
  change(store, key, { phase: 'receiving' })
  try {
    let blob: Blob
    if (!client.imV4 && kind === 'image') {
      const photo = await client.photo(message, true, controller.signal)
      if (typeof photo === 'string') throw new Error(t('此图片无法保存'))
      blob = photo
    } else {
      blob = await client.download(message, kind, controller.signal, (received, total) => {
        const percentage = total ? Math.min(100, Math.floor((received * 100) / total)) : undefined
        if (!controller.signal.aborted && store.states.get(key)?.percentage !== percentage)
          change(store, key, { phase: 'receiving', percentage })
      })
    }
    if (controller.signal.aborted) return false
    change(store, key, { phase: 'saving' })
    const nativeId = await saveBlob(blob, kind === 'file' ? name : mediaFilename(name, blob), controller.signal)
    if (controller.signal.aborted) return false
    change(store, key, { phase: 'ready', nativeId })
    return true
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      if (store.requests.get(key) === controller) change(store, key)
      return false
    }
    const status = typeof error === 'object' && error && 'status' in error ? error.status : 0
    change(store, key, {
      phase: status === 403 || status === 404 || status === 410 ? 'missing' : 'error',
      error:
        status === 410
          ? t('文件已过期')
          : status === 403 || status === 404
            ? t('资源已撤回或不可用')
            : errorText(error),
    })
    return false
  } finally {
    if (store.requests.get(key) === controller) store.requests.delete(key)
  }
}

export function cancelFileDownloads(client: Client, ids?: Iterable<number>) {
  const store = byClient.get(client)
  if (!store) return
  const subset = ids && new Set(ids)
  let changed = false
  for (const [key] of store.states) {
    if (subset && !subset.has(Number(key.split(':', 1)[0]))) continue
    store.requests.get(key)?.abort()
    store.requests.delete(key)
    store.states.delete(key)
    changed = true
  }
  if (changed) store.listeners.forEach((listener) => listener())
}

export function useFileDownload(client: Client, message: Message, kind: Kind) {
  const store = downloads(client)
  const key = keyFor(message.id, kind)
  return useSyncExternalStore(
    (callback) => {
      store.listeners.add(callback)
      return () => store.listeners.delete(callback)
    },
    () => store.states.get(key),
  )
}

function stop(client: Client, message: Message, kind: Kind) {
  const store = downloads(client)
  const key = keyFor(message.id, kind)
  store.requests.get(key)?.abort()
  store.requests.delete(key)
  change(store, key)
}

async function reveal(client: Client, message: Message, kind: Kind, id: string) {
  const target = bridge()
  if (!target?.reveal) return
  try {
    await send(target, { action: 'reveal', id })
  } catch {
    change(downloads(client), keyFor(message.id, kind), { phase: 'ready', error: t('无法打开所在文件夹') })
  }
}

export function DownloadAction({
  client,
  message,
  kind,
  name,
  photo = false,
}: {
  client: Client
  message: Message
  kind: Kind
  name: string
  photo?: boolean
}) {
  const state = useFileDownload(client, message, kind)
  const pending = state?.phase === 'receiving' || state?.phase === 'saving'
  return (
    <div
      className="file-action"
      onContextMenu={(event) => {
        if (!photo) event.stopPropagation()
      }}
    >
      {pending ? (
        <>
          <span role="status">
            {state.phase === 'saving'
              ? t('正在保存')
              : state.percentage === undefined
                ? t('正在下载')
                : `${state.percentage}%`}
          </span>
          {state.phase === 'receiving' && (
            <progress max="100" value={state.percentage} aria-label={t('下载进度')} />
          )}
          <button
            type="button"
            className="file-icon-btn"
            aria-label={t('取消下载')}
            title={t('取消下载')}
            onClick={() => stop(client, message, kind)}
          >
            <X size={17} />
          </button>
        </>
      ) : state?.phase === 'missing' ? (
        <span role="status">{state.error}</span>
      ) : (
        <>
          {state?.phase === 'ready' && <span role="status">{bridge() ? t('已保存') : t('已提交下载')}</span>}
          {state?.error && (
            <span className="file-error" role="alert">
              {state.error}
            </span>
          )}
          {state?.nativeId && (
            <button
              type="button"
              className="file-icon-btn"
              title={t('打开所在文件夹')}
              aria-label={t('打开所在文件夹')}
              onClick={() => void reveal(client, message, kind, state.nativeId!)}
            >
              <FolderOpen size={17} />
            </button>
          )}
          <button
            type="button"
            className="file-icon-btn"
            aria-label={state?.phase === 'error' ? t('重试下载') : photo ? t('保存图片') : t('下载文件')}
            title={state?.phase === 'error' ? t('重试下载') : photo ? t('保存图片') : t('下载文件')}
            onClick={() => void downloadFile(client, message, kind, name)}
          >
            {state?.phase === 'error' ? <RotateCcw size={17} /> : <Download size={17} />}
          </button>
        </>
      )}
    </div>
  )
}

function iconFor(name: string, mime: string) {
  const extension = name.split('.').at(-1)?.toLowerCase() || ''
  if (mime.startsWith('image/')) return FileImage
  if (mime.startsWith('audio/')) return FileAudio
  if (mime.startsWith('video/')) return FileVideo
  if (/^(zip|rar|7z|tar|gz|bz2|xz)$/.test(extension)) return FileArchive
  if (/^(csv|xls|xlsx|numbers|ods|tsv)$/.test(extension)) return FileSpreadsheet
  if (/^(pdf|doc|docx|txt|md|rtf|odt|pages)$/.test(extension)) return FileText
  if (/^(js|html|json|css|yaml|yml|xml|py|java|ts)$/.test(extension)) return FileCode
  return File
}

export function FileCard({ client, message }: { client: Client; message: Message }) {
  const file = message.document
  if (!file) return null
  const Icon = iconFor(file.name, file.mime)
  return (
    <div className="file-card">
      <span className="file-card-icon" aria-hidden="true">
        <Icon size={23} />
      </span>
      <div className="file-card-copy">
        <strong dir="auto" title={file.name}>
          {file.name}
        </strong>
        <small>{bytes(file.bytes)}</small>
      </div>
      <DownloadAction client={client} message={message} kind="file" name={file.name} />
    </div>
  )
}
