import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Camera,
  Mic,
  ChevronLeft,
  ChevronRight,
  FileText,
  GripHorizontal,
  Undo2,
  ImagePlus,
  Paperclip,
  Plus,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { egg, useSortHandle } from './MediaReorder'
import { bytes, native } from './model'
import { Dialog, IconButton, useObjectURL } from './ui'
import { number } from './i18n'
import './MediaPicker.css'

type LocalItem = { file: File; photo: boolean }
export type MediaDraft = { attachments?: LocalItem[]; original?: boolean }
type PickProps = {
  media: MediaDraft
  change: (next: MediaDraft & { missing?: boolean }) => void
  notice: (s: string) => void
  fileIssue?: string
  enabled: boolean
}
type IOSPhoto = { name: string; type: string; data?: string; token?: string; size?: number }
type PhotoBridge = {
  postMessage(mode: 'pick' | 'camera'): Promise<IOSPhoto[]>
  postMessage(mode: `read:${string}:${number}`): Promise<string>
  postMessage(mode: 'clear'): Promise<boolean>
}
function decodePhotoChunk(data: string) {
  const raw = atob(data)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}
async function readPhoto(bridge: PhotoBridge, { name, type, token, data, size }: IOSPhoto) {
  if (data) return new File([decodePhotoChunk(data)], name, { type })
  if (!token || !size || size > 32 * MIB || !Number.isSafeInteger(size)) throw new Error('Invalid photo')
  const chunks: BlobPart[] = []
  let offset = 0
  while (offset < size) {
    const bytes = decodePhotoChunk(await bridge.postMessage(`read:${token}:${offset}`))
    if (!bytes.length || bytes.length > 192 * 1024 || bytes.length > size - offset)
      throw new Error('Invalid photo range')
    chunks.push(bytes)
    offset += bytes.length
  }
  return new File(chunks, name, { type })
}
const MIB = 1024 ** 2
const maxPhotos = 9
const photoType = /^image\/(png|jpe?g|webp|heic|heif|avif)$/i
const originalType = /^image\/(png|jpe?g|webp)$/i
export const hasMedia = (draft: MediaDraft) => !!draft.attachments?.length

export function addMedia(
  { media, change, notice, enabled, fileIssue }: PickProps,
  files: File[],
  mode: 'photo' | 'file' | 'mixed' = 'photo',
) {
  if (!files.length) return
  if (files.length + (media.attachments?.length || 0) > maxPhotos) return notice('一次最多选择 9 个附件')
  const incoming = files.map((file) => ({
    file,
    photo: mode === 'photo' || (mode === 'mixed' && photoType.test(file.type)),
  }))
  for (const { file, photo } of incoming) {
    if (!photo) {
      if (!enabled) return notice(fileIssue || '当前服务暂不支持文件')
      if (!file.size || file.size > 16 * MIB) return notice('文件不能为空或超过 16 MiB')
    } else {
      if (!photoType.test(file.type)) return notice('请选择相册中的静态照片或截图')
      if (!file.size) return notice('没有读取到图片，请选择已保存在设备上的照片')
      if (file.size > 32 * MIB) return notice('请选用不超过 32 MB 的图片')
      if (media.original && (!originalType.test(file.type) || file.size > 16 * MIB))
        return notice('原图仅支持不超过 16 MiB 的 JPG、PNG 或 WebP')
    }
  }
  change({ attachments: [...(media.attachments || []), ...incoming], missing: false })
}

export function MediaPicker(props: PickProps & { openVoice: () => void }) {
  const [more, setMore] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const photos = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const opening = useRef(false)
  const current = useRef(props)
  current.current = props
  useEffect(() => {
    if (!more) return
    const outside = (e: Event) => {
      if (!anchor.current?.contains(e.target as Node)) setMore(false)
    }
    const back = (e: Event) => {
      e.preventDefault()
      setMore(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') back(e)
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('duckytwister-back', back)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('duckytwister-back', back)
      window.removeEventListener('keydown', escape)
    }
  }, [more])
  async function pick(mode: 'pick' | 'camera') {
    setMore(false)
    if ((props.media.attachments?.length || 0) >= maxPhotos) return props.notice('一次最多选择 9 个附件')
    const ios = (window as Window & { webkit?: { messageHandlers?: { duckyPhotos?: PhotoBridge } } }).webkit
      ?.messageHandlers?.duckyPhotos
    if (native !== 'ios' || !ios) {
      ;(mode === 'pick' ? photos : camera).current?.click()
      return
    }
    if (opening.current) return
    opening.current = true
    try {
      const items = await ios.postMessage(mode)
      if (!anchor.current) return
      if (items.length + (current.current.media.attachments?.length || 0) > maxPhotos)
        return props.notice('一次最多选择 9 个附件')
      const files: File[] = []
      for (const item of items) {
        if (!anchor.current) return
        files.push(await readPhoto(ios, item))
      }
      addMedia(current.current, files)
    } catch {
      if (anchor.current) props.notice('无法读取，请检查照片或相机权限后重试')
    } finally {
      await ios.postMessage('clear').catch(() => false)
      opening.current = false
    }
  }
  function selected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    addMedia(props, files, e.target === file.current ? 'file' : 'photo')
  }
  function chooseFile() {
    setMore(false)
    if (!props.enabled) return props.notice(props.fileIssue || '当前服务暂不支持文件')
    if ((props.media.attachments?.length || 0) >= maxPhotos) return props.notice('一次最多选择 9 个附件')
    file.current?.click()
  }
  return (
    <>
      <input
        hidden
        type="file"
        accept="image/*"
        multiple
        ref={photos}
        aria-label="选取图片"
        onChange={selected}
      />
      <input
        hidden
        type="file"
        accept="image/*"
        capture="environment"
        ref={camera}
        aria-label="相机"
        onChange={selected}
      />
      <input hidden type="file" multiple ref={file} aria-label="选择文件" onChange={selected} />
      <IconButton label="发送图片" className="add-picture" onClick={() => void pick('pick')}>
        <ImagePlus />
      </IconButton>
      <IconButton label="发送文件" className="pick-document" onClick={chooseFile}>
        <Paperclip size={21} />
      </IconButton>
      <div className="media-more" ref={anchor}>
        <IconButton label="更多附件" aria-expanded={more} onClick={() => setMore(!more)}>
          <Plus size={22} />
        </IconButton>
        {more && (
          <div className="media-options">
            <button className="menu-photo" type="button" onClick={() => void pick('pick')}>
              <ImagePlus size={19} />
              发送图片
            </button>
            <button
              className="menu-voice"
              type="button"
              onClick={() => {
                setMore(false)
                props.openVoice()
              }}
            >
              <Mic size={19} />
              语音消息
            </button>
            <button type="button" onClick={() => void pick('camera')}>
              <Camera size={19} />
              拍照
            </button>
            <button type="button" onClick={chooseFile}>
              <Paperclip size={19} />
              发送文件
            </button>
          </div>
        )}
      </div>
    </>
  )
}

type Preview = { thumb?: Blob; width: number; height: number }
function usePreviews(files?: File[]) {
  const [previews, update] = useState(new Map<File, Preview>())
  const latest = useRef(previews)
  useEffect(() => {
    if (!files) {
      latest.current = new Map()
      update(latest.current)
      return
    }
    const active = new Map([...latest.current].filter(([item]) => files.includes(item)))
    let stopped = false
    const image = new Image()
    // Decode one source at a time. Only tiny previews remain resident.
    async function load() {
      for (const item of files || []) {
        if (stopped) return
        if (active.has(item)) continue
        const src = URL.createObjectURL(item)
        try {
          image.src = src
          await image.decode()
          if (stopped) return
          const width = image.naturalWidth,
            height = image.naturalHeight
          const canvas = document.createElement('canvas')
          const ratio = Math.min(144 / Math.max(width, height), 1)
          canvas.width = Math.max(1, Math.round(width * ratio))
          canvas.height = Math.max(1, Math.round(height * ratio))
          canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
          const thumb = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
          active.set(item, { thumb: thumb || undefined, width, height })
        } catch {
          active.set(item, { width: 0, height: 0 })
        } finally {
          URL.revokeObjectURL(src)
          image.removeAttribute('src')
        }
        if (stopped) return
        latest.current = new Map(active)
        update(latest.current)
      }
      if (!stopped) {
        latest.current = active
        update(active)
      }
    }
    void load()
    return () => {
      stopped = true
      image.removeAttribute('src')
    }
  }, [files])
  return previews
}

function MediaTile({
  item,
  photo,
  index,
  show,
  remove,
  move,
  handle,
}: {
  item: LocalItem
  photo?: Preview
  index: number
  show: () => void
  remove: () => void
  move: (n: number) => void
  handle: (e: React.PointerEvent<HTMLElement>, index: number) => void
}) {
  const src = useObjectURL(photo?.thumb)
  return (
    <div className="media-tile" data-sort-item={index}>
      <button
        type="button"
        onClick={show}
        title={item.file.name}
        aria-label={(item.photo ? '预览图片' : '查看文件信息') + ' ' + number(index + 1)}
      >
        {item.photo ? (
          src ? (
            <img src={src} alt="待发送图片" draggable={false} />
          ) : photo ? (
            '!'
          ) : (
            '…'
          )
        ) : (
          <>
            <FileText size={21} />
            <small>{item.file.name}</small>
          </>
        )}
        <b>{number(index + 1)}</b>
      </button>
      <IconButton label={item.photo ? '移除图片' : '移除文件'} onClick={remove}>
        <X size={13} />
      </IconButton>
      <button
        type="button"
        className="sort-handle"
        aria-label={'拖动排序' + ' ' + number(index + 1)}
        aria-keyshortcuts="ArrowLeft ArrowRight"
        title="拖动或按左右方向键排序"
        onPointerDown={(e) => handle(e, index)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            move(index + (e.key === 'ArrowLeft' ? -1 : 1))
          }
        }}
      >
        <GripHorizontal size={16} />
      </button>
    </div>
  )
}

function PhotoPreview({
  files,
  index,
  move,
  close,
  remove,
}: {
  files: File[]
  index: number
  move: (index: number) => void
  close: () => void
  remove: () => void
}) {
  const [zoom, setZoom] = useState(false)
  const src = useObjectURL(files[index])
  const origin = useRef<{ id: number; x: number; y: number } | null>(null)
  useEffect(() => {
    const cancel = () => {
      origin.current = null
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' && index < files.length - 1) move(index + 1)
      if (e.key === 'ArrowLeft' && index > 0) move(index - 1)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', cancel)
    }
  }, [files, index, move])
  useEffect(() => setZoom(false), [index, files])
  return (
    <Dialog
      title={'预览图片' + ' · ' + number(index + 1) + ' / ' + number(files.length)}
      className="media-preview"
      close={close}
    >
      <div
        className={'media-stage' + (zoom ? ' enlarged' : '')}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary || zoom) {
            origin.current = null
            return
          }
          origin.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerCancel={() => {
          origin.current = null
        }}
        onLostPointerCapture={() => {
          origin.current = null
        }}
        onPointerUp={(e) => {
          const initial = origin.current
          if (zoom || !initial || initial.id !== e.pointerId) return
          origin.current = null
          const dx = e.clientX - initial.x,
            dy = e.clientY - initial.y
          if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
            if (dx < 0 && index < files.length - 1) move(index + 1)
            else if (dx > 0 && index > 0) move(index - 1)
          }
        }}
        onDoubleClick={() => setZoom(!zoom)}
      >
        {src && <img src={src} alt="待发送图片" draggable={false} />}
      </div>
      <footer>
        <IconButton label="上一张" disabled={!index} onClick={() => move(index - 1)}>
          <ChevronLeft />
        </IconButton>
        <IconButton label={zoom ? '缩小' : '放大'} onClick={() => setZoom(!zoom)}>
          {zoom ? <ZoomOut /> : <ZoomIn />}
        </IconButton>
        <IconButton label="移除图片" onClick={remove}>
          <Trash2 size={20} />
        </IconButton>
        <IconButton label="下一张" disabled={index === files.length - 1} onClick={() => move(index + 1)}>
          <ChevronRight />
        </IconButton>
      </footer>
    </Dialog>
  )
}

export function MediaTray({
  media,
  change,
  enabled,
  notice,
  compact,
  fileIssue,
}: PickProps & { compact: boolean }) {
  const { attachments, original } = media
  const photos = useMemo(() => attachments?.filter((x) => x.photo).map((x) => x.file), [attachments])
  const previews = usePreviews(photos)
  const [preview, show] = useState<number>()
  const [last, undo] = useState<{ before: MediaDraft; after: LocalItem[]; removed: boolean }>()
  const [details, showDetails] = useState<File>()
  useEffect(() => {
    if (!last) return
    if (attachments !== last.after) {
      undo(undefined)
      return
    }
    const timer = setTimeout(() => undo(undefined), 5000)
    return () => clearTimeout(timer)
  }, [last, attachments])
  function update(after: LocalItem[], removed: boolean) {
    undo({ before: { attachments, original }, after, removed })
    change({ attachments: after, original: !!after.some((x) => x.photo) && original })
  }
  function remove(index: number) {
    if (!attachments?.[index]) return
    const remaining = attachments.filter((_, i) => i !== index)
    update(remaining, true)
    if (preview !== undefined) {
      const count = remaining.filter((item) => item.photo).length
      show(count ? Math.min(preview, count - 1) : undefined)
    }
  }
  function move(from: number, to: number | 'remove') {
    if (!attachments?.[from]) return
    if (to === 'remove') return remove(from)
    if (!attachments[to] || to === from) return
    const after = [...attachments]
    after.splice(to, 0, ...after.splice(from, 1))
    update(after, false)
    egg('catch')
  }
  const handle = useSortHandle(attachments, false, move)
  const canUndo = last && last.after === attachments
  const undoControl = canUndo && (
    <button
      type="button"
      className="media-undo"
      onClick={() => {
        if (last.after !== attachments) return
        change(last.before)
        undo(undefined)
      }}
    >
      <Undo2 size={14} />
      {last.removed ? '撤销移除' : '撤销排序'}
    </button>
  )
  if (!attachments?.length || !photos) return undoControl || null
  function projected(file: File) {
    const info = previews.get(file)
    if (!info?.width) return
    const ratio = original ? 1 : Math.min(1, (compact ? 960 : 1600) / Math.max(info.width, info.height))
    return {
      width: Math.max(1, Math.round(info.width * ratio)),
      height: Math.max(1, Math.round(info.height * ratio)),
    }
  }
  const dimensions = photos.length === 1 && attachments.length === 1 ? projected(photos[0]) : undefined
  // Estimate only. Encoding runs later in the outbox, never on selection.
  const estimate = attachments.reduce((sum, { file, photo }) => {
    const size = projected(file)
    if (!photo || original || !size) return sum + file.size
    return sum + Math.min(4 * MIB, Math.round(size.width * size.height * (compact ? 0.2 : 0.32)))
  }, 0)
  function toggle() {
    if (!enabled && !original) return notice(fileIssue || '当前服务暂不支持原图')
    if (!original && photos!.some((f) => !originalType.test(f.type) || f.size > 16 * MIB))
      return notice('原图仅支持不超过 16 MiB 的 JPG、PNG 或 WebP')
    change({ original: !original })
  }
  return (
    <div className="attachment media-tray" data-sort-root>
      <div className="media-strip" data-sort-list>
        {attachments.map((item, i) => (
          <MediaTile
            key={i}
            item={item}
            index={i}
            photo={previews.get(item.file)}
            show={() => (item.photo ? show(photos.indexOf(item.file)) : showDetails(item.file))}
            handle={handle}
            move={(to) => move(i, to)}
            remove={() => remove(i)}
          />
        ))}
      </div>
      <div className="media-summary">
        <span>
          {number(attachments.length)} / 9
          {dimensions && (
            <small>
              {dimensions.width} × {dimensions.height}
            </small>
          )}
        </span>
        <span>
          {original || !photos.length ? '' : '≈ '}
          {bytes(estimate)}
        </span>
        {undoControl}
        {!!photos.length && (
          <button type="button" role="switch" aria-checked={!!original} onClick={toggle}>
            <i />
            {'原图'}
          </button>
        )}
        <div data-sort-remove>
          <Trash2 size={15} />
          松开移除
        </div>
      </div>
      {details && (
        <Dialog title="文件信息" close={() => showDetails(undefined)}>
          <div className="panel-body media-info">
            <FileText />
            <b>{details.name}</b>
            {bytes(details.size)}
          </div>
        </Dialog>
      )}
      {original && <small role="status">原图可能包含拍摄位置等隐私信息</small>}
      {photos.some((f) => previews.has(f) && !previews.get(f)?.width) && (
        <small role="alert">图片无法预览，请移除后重新选择</small>
      )}
      {preview !== undefined && photos[preview] && (
        <PhotoPreview
          files={photos}
          index={preview}
          move={show}
          close={() => show(undefined)}
          remove={() => remove(attachments.findIndex((item) => item.file === photos[preview]))}
        />
      )}
    </div>
  )
}
