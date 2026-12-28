import sharp from 'sharp'

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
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
  const validate = n => check(n <= max, '请求过大，图片请控制在 4 MiB 内', 413, 'TOO_LARGE')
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

export async function jsonBody(req) {
  check(/^application\/json(?:;|$)/i.test(req.headers['content-type']), '需要 JSON 请求', 415, 'CONTENT_TYPE')
  const bytes = await read(req, 16 * 1024)
  let value
  try { value = JSON.parse(bytes.toString()) } catch { check(false, 'JSON 格式有误') }
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value
}

export async function messageBody(req) {
  const type = req.headers['content-type']
  check(/^multipart\/form-data\s*;/i.test(type), '需要使用表单发送消息', 415, 'CONTENT_TYPE')
  const bytes = await read(req, fileLimit + 16 * 1024)
  let form
  try {
    form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData()
  } catch { check(false, '无法读取表单') }
  const clientId = form.get('clientId')
  check(typeof clientId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(clientId),
    '消息编号需要使用 UUID')
  const image = form.get('image')
  check(!image || image instanceof File, '图片格式无效')
  check(!image || image.size <= fileLimit, '图片不能超过 4 MiB', 413, 'TOO_LARGE')
  const raw = form.get('text') ?? ''
  check(typeof raw === 'string' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw))
  const text = raw.replace(/\r\n?/g, '\n').trim()
  check(text || image, '请填写消息或选择图片')
  check([...text].length <= 2000, '消息最多 2000 字符')
  const replyTo = form.get('replyTo')
  return { clientId, text, image, replyTo: replyTo ? numberId(replyTo) : null }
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

export async function convertImage(file) {
  const bytes = Buffer.from(await file.arrayBuffer())
  const format = staticFormat(bytes)
  check(format, '请选择静态 JPEG、PNG 或 WebP 图片', 415, 'IMAGE_FORMAT')
  try {
    const source = sharp(bytes, { limitInputPixels: 20_000_000, failOn: 'warning' })
    const info = await source.metadata()
    check(info.format === format && (info.pages ?? 1) === 1 && !info.delay,
      '不支持动态或多页图片', 415, 'IMAGE_FORMAT')
    const { data: full, info: size } = await source.rotate()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 }).timeout({ seconds: 10 }).toBuffer({ resolveWithObject: true })
    const thumb = await sharp(full).resize(360, 360, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 65 }).toBuffer()
    return { full, thumb, width: size.width, height: size.height, bytes: full.length }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(422, 'IMAGE_INVALID', '无法读取图片，请确认文件完整且不超过 2000 万像素')
  }
}
