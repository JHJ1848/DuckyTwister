import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { check, HttpError, label, numberId, microPreview } from './input.js'

const maxBytes = 4 * 1024 * 1024
const limit = 300
const missing = '表情不存在或已删除'
const nameOf = value => value === '' ? '' : label(value, 1, 32, '表情名称最多 32 个字符')

// Decode only known raster containers. Bound total pixels across frames before
// doing a multi-frame resize. The preview intentionally contains one frame.
export async function convertSticker(file) {
  check(file instanceof File && file.size > 0, '请选择表情图片')
  check(file.size <= maxBytes, '表情不能超过 4 MiB', 413, 'TOO_LARGE')
  const bytes = Buffer.from(await file.arrayBuffer())
  const header = bytes.toString('ascii', 0, 12)
  check((bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ||
    bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
    /^GIF8[79]a/.test(header) || (header.startsWith('RIFF') && header.endsWith('WEBP')),
  '请选择 JPEG、PNG、GIF 或 WebP 图片', 415, 'IMAGE_FORMAT')
  try {
    const options = { limitInputPixels: 32_000_000, failOn: 'warning' }
    const source = sharp(bytes, { ...options, animated: true })
    const info = await source.metadata()
    const frames = info.pages ?? 1
    const h = info.pageHeight ?? info.height
    const animated = frames > 1
    check(['jpeg', 'png', 'webp', 'gif'].includes(info.format) && frames <= 120 &&
      Math.max(info.width, h) <= 4096 && info.width * h <= 12_000_000 &&
      info.width * h * frames <= 32_000_000, '表情尺寸过大或动画帧数过多', 413, 'TOO_LARGE')
    if (!animated) source.autoOrient()
    const size = animated ? 512 : 768
    const { data: full, info: output } = await source.resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 86, effort: 3, ...(animated && { delay: info.delay?.map(ms => Math.max(ms, 30)) }) })
      .timeout({ seconds: 8 }).toBuffer({ resolveWithObject: true })
    check(full.length <= maxBytes, '表情压缩后超过 4 MiB', 413, 'TOO_LARGE')
    const thumb = await sharp(full, options).resize(128, 128, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 }).timeout({ seconds: 3 }).toBuffer()
    return { full, thumb, micro: await microPreview(thumb), animated, width: output.width, height: output.pageHeight ?? output.height }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(422, 'IMAGE_INVALID', '无法读取表情图片')
  }
}

export function stickerLibrary({ sql, transaction, image, requireMessage }) {
  const select = `SELECT a.id, a.width, a.height, a.bytes, a.animated, s.name, s.keywords, s.pinned
    FROM user_stickers s JOIN sticker_assets a ON a.id = s.asset_id WHERE s.user_id = ?`
  function format(row) {
    check(row, missing, 404, 'STICKER_MISSING')
    return { ...row, pinned: !!row.pinned, animated: !!row.animated, keywords: JSON.parse(row.keywords) }
  }
  function get(uid, id) {
    return format(sql(select + ' AND a.id = ?').get(uid, id))
  }
  function list(uid) {
    return sql(select + ' ORDER BY s.pinned DESC, s.position, a.id DESC').all(uid).map(format)
  }
  function binary(uid, id, size) {
    check(size === 'full' || size === 'thumb', '图片尺寸无效')
    const row = sql('SELECT a.' + size + ` AS data FROM user_stickers s JOIN sticker_assets a ON a.id = s.asset_id
      WHERE s.user_id = ? AND s.asset_id = ?`).get(uid, id)
    check(row, missing, 404, 'STICKER_MISSING')
    return row.data
  }
  function add(uid, rawName = '', upload, messageId, checkUpload) {
    const name = nameOf(rawName)
    return transaction(() => {
      let id
      if (messageId !== undefined) {
        const roomId = sql('SELECT room_id AS roomId FROM messages WHERE id=?').get(numberId(messageId))?.roomId
        check(roomId, '图片不存在', 404, 'IMAGE_MISSING')
        requireMessage(roomId, messageId, uid)
        const source = sql(`SELECT t.asset_id, m.width, m.height FROM messages m
          LEFT JOIN message_stickers t ON t.message_id = m.id
          WHERE m.room_id = ? AND m.id = ? AND m.recalled = 0 AND m.bytes IS NOT NULL
          AND m.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE user_id = ?)`)
          .get(roomId, numberId(messageId), uid)
        check(source, '图片不存在', 404, 'IMAGE_MISSING')
        id = source.asset_id
        if (!id) {
          // Chat pictures have already been decoded and converted to bounded static WebP.
          upload = { full: image(roomId, messageId, 'full', uid), thumb: image(roomId, messageId, 'thumb', uid),
            micro: sql('SELECT data FROM image_micro WHERE message_id=?').get(messageId)?.data,
            width: source.width, height: source.height, animated: false }
        }
      }
      if (!id) {
        const { full, thumb, width, height, animated } = upload
        const digest = createHash('sha256').update(full).digest()
        id = sql('SELECT id FROM sticker_assets WHERE digest = ?').get(digest)?.id
        if (!id) id = sql(`INSERT INTO sticker_assets (digest,width,height,animated,bytes,thumb,full)
          VALUES(?,?,?,?,?,?,?)`).run(digest, width, height, Number(animated), full.length, thumb, full).lastInsertRowid
        if (upload.micro !== undefined) sql('INSERT OR IGNORE INTO sticker_micro(asset_id,data) VALUES(?,?)').run(id, upload.micro)
      }
      const prior = sql(select + ' AND a.id = ?').get(uid, id)
      if (prior) return { sticker: format(prior), duplicate: true }
      if (checkUpload) {
        const resource = upload ?? sql('SELECT bytes,length(thumb) AS preview FROM sticker_assets WHERE id=?').get(id)
        checkUpload(uid, { image: upload ?? { bytes: resource.bytes, full: { length: resource.bytes }, thumb: { length: resource.preview } } })
      }
      const { count, first } = sql('SELECT count(*) AS count, min(position) AS first FROM user_stickers WHERE user_id = ?').get(uid)
      check(count < limit, '最多可收藏 300 个表情', 409, 'STICKER_LIMIT')
      sql("INSERT INTO user_stickers(user_id,asset_id,name,keywords,position) VALUES (?,?,?,'[]',?)")
        .run(uid, id, name, (first ?? 0) - 1)
      return { sticker: get(uid, id), duplicate: false }
    })
  }
  function edit(uid, body) {
    return transaction(() => {
      const { remove, order, id, name, keywords, pinned } = body
      check([remove, order, id].filter(v => v !== undefined).length === 1)
      if (id !== undefined) {
        const prior = get(uid, numberId(id))
        check(pinned === undefined || typeof pinned === 'boolean')
        check(keywords === undefined || (Array.isArray(keywords) && keywords.length <= 12), '最多设置 12 个关键词')
        const words = keywords?.map(k => label(k, 1, 16, '关键词需为 1 至 16 个字符')) ?? prior.keywords
        sql('UPDATE user_stickers SET name=?,keywords=?,pinned=? WHERE user_id=? AND asset_id=?')
          .run(name === undefined ? prior.name : nameOf(name), JSON.stringify([...new Set(words)]),
            Number(pinned ?? prior.pinned), uid, prior.id)
      } else {
        const values = order === undefined ? remove : order
        check(Array.isArray(values) && values.length > 0 && values.length <= limit)
        const ids = values.map(numberId)
        check(new Set(ids).size === ids.length)
        if (order) {
          const currentIds = list(uid).map(s => s.id)
          if (body.expectedOrder !== undefined) {
            const expected = body.expectedOrder
            check(Array.isArray(expected) && expected.length === currentIds.length &&
              currentIds.every((key, i) => expected[i] === key), '表情库已更新，请刷新后重试', 409, 'STALE_ORDER')
          }
          const current = new Set(currentIds)
          check(current.size === ids.length && ids.every(key => current.has(key)), '表情库已更新，请刷新后重试', 409, 'STALE_ORDER')
          ids.forEach((key, i) => sql('UPDATE user_stickers SET position=? WHERE user_id=? AND asset_id=?').run(i, uid, key))
        } else {
          sql('DELETE FROM user_stickers WHERE user_id=? AND asset_id IN (SELECT value FROM json_each(?))')
            .run(uid, JSON.stringify(ids))
        }
      }
      return list(uid)
    })
  }
  return { get, list, binary, add, edit }
}
