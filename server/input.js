import sharp from 'sharp'
import { MAX_VOICE_BYTES, validateVoice } from './voice.js'

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function publicError(error) {
  if (error instanceof HttpError) return error
  if (error.errcode === 13) return new HttpError(507, 'STORAGE_FULL', '服务存储已满，请联系管理员')
  console.error('请求失败', error.code ?? error.name)
  return new HttpError(500, 'INTERNAL', '服务暂时不可用，请稍后再试')
}

export function check(condition, message = '请求参数有误', status = 400, code = 'INVALID_INPUT') {
  if (!condition) throw new HttpError(status, code, message)
}

export function numberId(value) {
  check(/^[1-9]\d*$/.test(String(value)) && ['number', 'string'].includes(typeof value)
    && Number.isSafeInteger(Number(value)), '编号无效')
  return Number(value)
}

export function label(value, min, max, message) {
  check(typeof value === 'string', message)
  const name = value.normalize('NFKC').trim()
  const size = [...name].length
  check(size >= min && size <= max && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(name)
    && /[^\p{Cf}\s]/u.test(name), message)
  return name
}

export function choice(value, max) {
  check(Number.isInteger(value) && value >= 0 && value <= max)
  return value
}

// A bounded, process-local fixed window, including for failed requests.
export function rateLimiter() {
  const windows = new Map()
  return (key, limit, duration = 60_000) => {
    const now = Date.now()
    let bucket = windows.get(key)
    if (!bucket || bucket.until <= now) {
      if (windows.size >= 10000) {
        for (const [k, v] of windows) if (v.until <= now) windows.delete(k)
        check(windows.size < 10000 || windows.has(key), '服务繁忙，请稍后重试', 429, 'RATE_LIMIT')
      }
      bucket = { count: 0, until: now + duration }
      windows.set(key, bucket)
    }
    check(++bucket.count <= limit, '操作太频繁，请稍后重试', 429, 'RATE_LIMIT')
  }
}

export function concurrency(limit) {
  let active = 0
  return async task => {
    check(active < limit, '服务繁忙，请稍后重试', 503, 'BUSY')
    active++
    try { return await task() } finally { active-- }
  }
}

const fileLimit = 4 * 1024 * 1024

async function read(req, max) {
  const validate = n => check(n <= max, '请求过大', 413, 'TOO_LARGE')
  validate(Number(req.headers['content-length'] ?? 0))
  let length = 0
  const parts = []
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    length += part.length
    validate(length)
    parts.push(part)
  }
  return Buffer.concat(parts, length)
}

export async function jsonBody(req, max = 16 * 1024) {
  check(/^application\/json(?:;|$)/i.test(req.headers['content-type']), '需要 JSON 请求', 415, 'CONTENT_TYPE')
  const bytes = await read(req, max)
  let value
  try { value = JSON.parse(bytes.toString()) } catch { check(false, 'JSON 格式有误') }
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value
}

export function validateClientId(clientId) {
  check(typeof clientId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(clientId),
    '消息编号需要使用 UUID')
  return clientId
}

const attachmentLimit = 16 * 1024 * 1024

export async function multipart(req, max = fileLimit) {
  const type = req.headers['content-type']
  check(/^multipart\/form-data\s*;/i.test(type), '需要使用表单发送消息', 415, 'CONTENT_TYPE')
  const bytes = await read(req, max + 16 * 1024)
  let form
  try {
    form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData()
  } catch { check(false, '无法读取表单') }
  return form
}

function stickerFields(stickerId, officialSticker) {
  check(stickerId == null || officialSticker == null, '一次只能发送一个表情')
  if (stickerId != null) return { stickerId: numberId(stickerId) }
  if (officialSticker != null) {
    check(typeof officialSticker === 'string' && /^bird-(0[1-9]|1[0-9]|2[0-4])$/.test(officialSticker), '无效的官方贴纸')
    return { officialSticker }
  }
}

export async function messageBody(req) {
  const form = await multipart(req, attachmentLimit)
  const clientId = form.get('clientId')
  validateClientId(clientId)
  const image = form.get('image')
  check(!image || image instanceof File, '图片格式无效')
  const original = form.get('original') === '1'
  check(!original || image instanceof File, '请选择原图')
  check(!image || image.size <= (original ? attachmentLimit : fileLimit),
    original ? '原图不能超过 16 MiB' : '图片不能超过 4 MiB', 413, 'TOO_LARGE')
  const file = form.get('file')
  check(file === null || (file instanceof File && file.size > 0 && !image && !form.has('voice')), '请单独发送非空文件')
  check(!file || file.size <= attachmentLimit, '文件不能超过 16 MiB', 413, 'TOO_LARGE')
  const voice = form.get('voice')
  check(voice === null || (voice instanceof File && !image), '请单独发送语音文件')
  check(!voice || voice.size <= MAX_VOICE_BYTES, '语音不能超过 2 MiB', 413, 'TOO_LARGE')
  const sticker = stickerFields(form.get('stickerId'), form.get('officialSticker'))
  check(!sticker || (!image && !voice && !file), '表情不能与图片或语音一同发送')
  const text = messageText(form.get('text') ?? '', image || voice || file || sticker)
  let mentions
  if (form.has('mentions')) {
    try { mentions = JSON.parse(form.get('mentions')) } catch { check(false, '提及列表无效') }
  }
  const replyTo = form.get('replyTo')
  return { clientId, text, image, voice, file, original, ...sticker, mentions: mentionRanges(text, mentions), replyTo: replyTo ? numberId(replyTo) : null }
}

export async function parseDocument(file) {
  const name = file.name.normalize('NFC').replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}<>:"/\\|?*]/gu, '_')
    .trim().replace(/[ .]+$/, '')
  check(name && Buffer.byteLength(name) <= 240 && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name),
    '请使用较短的有效文件名')
  const extension = /\.([a-z0-9]{1,20})$/i.exec(name)?.[1].toLowerCase() ?? ''
  const mime = /^[a-z0-9.+_-]{1,40}\/[a-z0-9.+_-]{1,80}$/i.test(file.type) ? file.type : 'application/octet-stream'
  return { kind: 'file', name, extension, mime, data: Buffer.from(await file.arrayBuffer()) }
}

export async function parseVoice(file) {
  try {
    const { data, mime, durationMs } = await validateVoice(Buffer.from(await file.arrayBuffer()))
    return { data, mime, duration: durationMs / 1000 }
  } catch {
    throw new HttpError(400, 'VOICE_INVALID', '请选择 0.4 至 60 秒的有效语音')
  }
}

function mentionRanges(text, items = []) {
  check(Array.isArray(items) && items.length <= 20, '一条消息最多提及 20 次')
  let previous = 0
  return items.map(item => {
    const { userId, start, end } = item ?? {}
    check(Number.isSafeInteger(userId) && userId > 0 &&
      Number.isInteger(start) && Number.isInteger(end) && start >= previous &&
      end > start + 1 && end <= text.length && text[start] === '@', '提及位置无效')
    previous = end
    return { userId, start, end }
  })
}

export function textPost(frame) {
  const { clientId, text, replyTo } = frame
  validateClientId(clientId)
  check(!('image' in frame) && !('file' in frame) && !('voice' in frame) && (replyTo === undefined || typeof replyTo === 'number'))
  const sticker = stickerFields(frame.stickerId, frame.officialSticker)
  const normalized = messageText(text ?? '', sticker)
  return {
    clientId, text: normalized, ...sticker, mentions: mentionRanges(normalized, frame.mentions),
    replyTo: replyTo === undefined ? null : numberId(replyTo),
  }
}

function messageText(raw, attachment) {
  check(typeof raw === 'string' && !/\p{Cs}/u.test(raw) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw))
  const text = raw.replace(/\r\n?/g, '\n').trim()
  check(text || attachment, '请填写消息或选择图片')
  check([...text].length <= 2000, '消息最多 2000 字符')
  return text
}

function staticFormat(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg'
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    // libpng may show APNG as a single page. Reject its animation control chunk.
    for (let i = 8; i + 12 <= buf.length; i += 12 + buf.readUInt32BE(i)) {
      const kind = buf.toString('ascii', i + 4, i + 8)
      if (kind === 'acTL') return null
      if (kind === 'IDAT') return 'png'
    }
  }
}

// Only the existing preview is used, including for legacy images. Decode one
// frame even if an older animated sticker has a multi-frame preview.
export async function microPreview(thumb) {
  try {
    const source = sharp(thumb, { page: 0, pages: 1, limitInputPixels: 1_000_000, failOn: 'warning' })
    const info = await source.metadata()
    if (info.format === 'webp' && (info.pages ?? 1) === 1 && !info.delay &&
        Math.max(info.width, info.height) <= 64 && thumb.length <= 4096) return null
    return await source.resize(64, 64, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 72, effort: 3 }).timeout({ seconds: 2 }).toBuffer()
  } catch {
    throw new HttpError(422, 'IMAGE_INVALID', '无法生成图片预览')
  }
}

export async function convertImage(file, original = false) {
  const bytes = Buffer.from(await file.arrayBuffer())
  const format = staticFormat(bytes)
  check(format, '请选择静态 JPEG、PNG 或 WebP 图片', 415, 'IMAGE_FORMAT')
  try {
    const source = sharp(bytes, { limitInputPixels: original ? 48_000_000 : 20_000_000, failOn: 'warning' })
    const info = await source.metadata()
    check(info.format === format && (info.pages ?? 1) === 1 && !info.delay,
      '不支持动态或多页图片', 415, 'IMAGE_FORMAT')
    const { data: full, info: size } = await source.rotate()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 }).timeout({ seconds: 10 }).toBuffer({ resolveWithObject: true })
    const thumb = await sharp(full).resize(360, 360, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 65 }).toBuffer()
    const result = { full, thumb, micro: await microPreview(thumb), width: size.width, height: size.height, bytes: full.length }
    if (original) result.original = { kind: 'original', name: 'photo.' + format, extension: format, mime: 'image/' + format, data: bytes }
    return result
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(422, 'IMAGE_INVALID', original ? '请确认原图完整且不超过 4800 万像素' : '无法读取图片，请确认文件完整且不超过 2000 万像素')
  }
}


export async function convertAvatar(value) {
  const prefix = 'data:image/jpeg;base64,'
  check(typeof value === 'string' && value.startsWith(prefix), '请上传 JPEG 头像', 415, 'IMAGE_FORMAT')
  const encoded = value.slice(prefix.length)
  const bytes = Buffer.from(encoded, 'base64')
  check(bytes.length <= 256 * 1024, '头像不能超过 256 KiB', 413, 'TOO_LARGE')
  check(bytes.toString('base64') === encoded && staticFormat(bytes) === 'jpeg',
    '请上传有效的 JPEG 头像', 415, 'IMAGE_FORMAT')
  try {
    const source = sharp(bytes, { limitInputPixels: 1024 ** 2, failOn: 'warning' })
    const info = await source.metadata()
    check(info.format === 'jpeg' && info.width <= 1024 && info.height <= 1024 && (info.pages ?? 1) === 1,
      '需要不超过 1024 × 1024 的 JPEG 头像', 422, 'IMAGE_INVALID')
    return await source.rotate().resize(192, 192, { fit: 'cover' })
      .webp({ quality: 78 }).timeout({ seconds: 5 }).toBuffer()
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(422, 'IMAGE_INVALID', '请检查头像文件是否完整且不超过 1024 × 1024')
  }
}
