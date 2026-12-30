import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, statfsSync, statSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { check, HttpError, numberId } from './input.js'

const MiB = 1048576,
  day = 86400000
const sha = (text) => createHash('sha256').update(text).digest('hex')
const kinds = ['service', 'privacy', 'storage']
const draft = {
  service: [
    '运营主体及联系方式待核实。此版本为测试草案，正式提供服务前须按运营地区完成复核。',
    '请使用本人可接收验证码的邮箱注册，妥善保管密码和已登录设备。不得冒用他人身份、发送垃圾信息或传播侵权内容。',
    '广场发言对已加入的成员可见。私聊仅面向会话双方，群聊按成员身份和入群后的历史权限开放。请勿在公开场合发布敏感信息。',
    '可通过消息菜单举报违规内容。对处理有异议，可通过应用内反馈提交申诉。服务可能中断，离线系统通知不保证送达。',
  ],
  privacy: [
    '注册与找回密码使用邮箱验证码。系统保存用于账号匹配的邮箱摘要、经加盐处理的密码验证信息、登录会话和必要的协议记录。',
    '昵称、头像与按设置公开的个人资料和互动可被相应成员看到。好友、群关系、聊天内容与已读状态在服务端保存并跨设备同步。服务端处理消息，不提供端到端加密承诺。',
    '录音只在你主动操作并允许使用麦克风后开始。相机、相册及文件选择按需请求，拒绝不影响基本文字聊天。',
    '邮件服务商处理验证码投递；主动提交反馈或在广场呼叫、提及、回复官方助手时，必要内容可能交由配置的第三方模型处理。请勿发送密码。服务商、运营地区与联系方式待核实。',
    '可在设置导出个人资料和本人可访问的发言、管理授权、注销账号。注销后登录会话失效，相关历史按实际规则清理，其他用户自行保存的副本无法撤回。',
  ],
  storage: [
    '图片、语音、文件可能早于文字到期。请提前保存需要的内容。收藏只保存消息引用，不延长原内容的保留期。个人表情与历史消息分别引用资源，最后一个有效引用移除后才回收。',
    '有效账号、好友与群关系、当前头像按账号及关系状态保留。清空设备缓存不删除云端内容，下载到设备的文件需自行管理。',
    '删除与到期处理会停止原接口访问，已下载内容不受影响。备份可能包含历史副本，备份保留周期和安全审计期限待核实。无法保证删除后恢复或永久保存。',
  ],
}
function settings(env) {
  const num = (key, fallback) => {
    const n = Number(env[key] ?? fallback)
    check(Number.isInteger(n) && n > 0 && n <= 36500, '存储配置无效')
    return n
  }
  return {
    enabled: env.RETENTION_ENABLED === '1',
    plaza: num('PLAZA_RETENTION_DAYS', 90),
    private: num('CHAT_RETENTION_DAYS', 180),
    image: num('MEDIA_RETENTION_DAYS', 30),
    file: num('FILE_RETENTION_DAYS', 15),
    daily: num('DAILY_UPLOAD_MIB', 100) * MiB,
    cloud: num('USER_MEDIA_MIB', 500) * MiB,
    imageMiB: 4,
    fileMiB: 16,
    voiceSeconds: 60,
    voiceMiB: 2,
    stickerMiB: 4,
    stickerCount: 300,
  }
}
export function createLifecycle(
  store,
  { moderation, dataDir, maxMiB = 2048, env = process.env, clock = Date.now } = {},
) {
  const { sql, db, transaction, plazaId } = store
  db.exec(readFileSync(new URL('./lifecycle.sql', import.meta.url), 'utf8'))
  const rules = settings(env)
  check(
    Math.max(rules.image, rules.file) <= Math.min(rules.plaza, rules.private),
    '媒体保留期不能长于所在会话保留期',
  )
  const documents = kinds.map((kind) => {
    const lines = draft[kind]
    const version = '2026-12-30.1'
    const body = JSON.stringify({ kind, version, lines, rules: kind === 'storage' ? rules : undefined })
    const digest = sha(body)
    sql('INSERT OR IGNORE INTO privacy_documents VALUES(?,?,?,?)').run(digest, kind, version, body)
    return { kind, version, lines, digest }
  })
  const consent = Object.fromEntries(documents.map((d) => [d.kind, d.version + '.' + d.digest]))
  const policy = () => ({ documents, consent, rules })
  function validate(value) {
    check(
      value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        kinds.every((k) => typeof value[k] === 'string'),
      '请先阅读并同意三份必要声明',
      422,
      'CONSENT_REQUIRED',
    )
    check(
      kinds.every((k) => value[k] === consent[k]),
      '声明已更新，请重新阅读并确认',
      409,
      'CONSENT_CHANGED',
    )
  }
  const current = (uid, kind) =>
    sql('SELECT digest FROM privacy_records WHERE user_id=? AND kind=? ORDER BY id DESC LIMIT 1').get(uid, kind)
      ?.digest
  function record(uid, value, source = 'renew') {
    validate(value)
    transaction(() => {
      for (const d of documents)
        if (current(uid, d.kind) !== d.digest)
          sql(
            'INSERT INTO privacy_records(user_id,kind,version,digest,accepted_at,source) VALUES(?,?,?,?,?,?)',
          ).run(uid, d.kind, d.version, d.digest, clock(), source)
    })
  }
  const accepted = (uid) => documents.every((d) => current(uid, d.kind) === d.digest)
  function checkUpload(uid, { image, voice, attachment, avatar } = {}) {
    const bytes =
      (image?.full.length || 0) +
      (image?.thumb.length || 0) +
      (image?.micro?.length || 0) +
      (voice?.data.length || 0) +
      (attachment?.data.length || 0) +
      (avatar?.length || 0)
    if (!bytes) return
    quota(uid, bytes, avatar ? sql('SELECT length(data) n FROM avatars WHERE user_id=?').get(uid)?.n || 0 : 0)
  }
  async function route({ path, method, uid, readJson, live, rate }) {
    const action = path.slice('/api/privacy/'.length)
    if (action === 'consent' && method === 'GET') {
      if (!accepted(uid)) return { ...policy(), accepted: false }
      return {
        accepted: true,
        dueSoon: rules.enabled && items(uid).some((r) => r.expiresAt <= clock() + 3 * day),
      }
    }
    if (action === 'accept' && method === 'POST') {
      record(uid, (await readJson()).consent)
      return { accepted: true }
    }
    return management({ action, uid, method, readJson, live, rate })
  }
  const directory =
    dataDir ||
    sql('PRAGMA database_list')
      .get()
      .file.replace(/[\\/][^\\/]+$/, '')
  const usedDaily = (uid) =>
    sql('SELECT bytes FROM storage_daily WHERE day=? AND user_id=?').get(Math.floor(clock() / day), uid)
      ?.bytes || 0
  const parts = ` FROM messages m LEFT JOIN images i ON i.message_id=m.id LEFT JOIN attachments a ON a.message_id=m.id
 LEFT JOIN voices v ON v.message_id=m.id LEFT JOIN message_stickers s ON s.message_id=m.id`
  const imageBytes = `coalesce(length(i.full),0)+coalesce(length(i.thumb),0)+coalesce((SELECT length(data) FROM image_micro WHERE message_id=m.id),0)`
  const stickerBytes = `length(full)+length(thumb)+coalesce((SELECT length(data) FROM sticker_micro WHERE asset_id=sticker_assets.id),0)`
  const quantity = `${imageBytes}+coalesce(length(v.data),0)+coalesce(a.bytes,0)`
  function usage(uid) {
    const own = uid !== undefined
    const media = sql(`SELECT sum(${imageBytes}+CASE WHEN a.kind='original' THEN a.bytes ELSE 0 END) images,
    sum(CASE WHEN a.kind='file' THEN a.bytes ELSE 0 END) files,sum(coalesce(length(v.data),0)) voice,
    sum(length(CAST(m.text AS blob))) text ${parts} WHERE m.recalled=0 ${own ? 'AND m.user_id=?' : ''}`).get(
      ...(own ? [uid] : []),
    )
    const avatars = sql('SELECT sum(length(data)) n FROM avatars' + (own ? ' WHERE user_id=?' : '')).get(
      ...(own ? [uid] : []),
    ).n
    const stickers = sql(
      `SELECT sum(${stickerBytes}) n FROM sticker_assets` +
        (own
          ? ` WHERE id IN (
    SELECT asset_id FROM user_stickers WHERE user_id=? UNION SELECT t.asset_id FROM message_stickers t JOIN messages m ON m.id=t.message_id WHERE m.user_id=? AND t.asset_id IS NOT NULL)`
          : ''),
    ).get(...(own ? [uid, uid] : [])).n
    const values = Object.fromEntries(
      Object.entries({ ...media, avatars, stickers }).map(([k, n]) => [k, n || 0]),
    )
    return { ...values, cloud: Object.values(values).reduce((a, b) => a + b, 0) - values.text }
  }
  function space() {
    const page = sql('PRAGMA page_size').get().page_size
    const allocated = sql('PRAGMA page_count').get().page_count * page
    const used = allocated - sql('PRAGMA freelist_count').get().freelist_count * page
    let free = 0
    try {
      const fs = statfsSync(directory)
      free = fs.bavail * fs.bsize
    } catch {}
    const max = maxMiB * MiB,
      percent = Math.ceil((used * 100) / max)
    const state =
      percent >= 95 || free < 64 * MiB
        ? 'protect'
        : percent >= 90 || free < Math.max(128 * MiB, allocated)
          ? 'restrict'
          : percent >= 80
            ? 'review'
            : percent >= 70
              ? 'notice'
              : 'normal'
    return { used, allocated, max, percent, free, state }
  }
  function quota(uid, bytes, credit = 0) {
    if (!bytes) return
    const disk = space()
    check(
      disk.state !== 'protect' &&
        disk.used + bytes < disk.max &&
        disk.free > bytes * 2 + 32 * MiB &&
        !(disk.state === 'restrict' && bytes >= MiB),
      '存储空间不足，暂时无法上传',
      507,
      'STORAGE_FULL',
    )
    check(usedDaily(uid) + bytes <= rules.daily, '已达到每日上传限额', 413, 'DAILY_LIMIT')
    check(usage(uid).cloud + bytes - credit <= rules.cloud, '已达到个人媒体配额', 413, 'MEDIA_LIMIT')
  }
  const documentsFor = (uid) =>
    sql(
      'SELECT kind,version,digest,accepted_at AS acceptedAt FROM privacy_records WHERE user_id=? ORDER BY id DESC LIMIT 60',
    ).all(uid)
  const expires = `m.created_at + CASE WHEN m.room_id=${plazaId} THEN ${rules.plaza * day} ELSE ${rules.private * day} END`
  const mediaExpiry = `m.created_at + CASE WHEN a.kind='file' THEN ${rules.file * day} ELSE ${rules.image * day} END`
  const hasMedia =
    '(a.message_id IS NOT NULL OR v.message_id IS NOT NULL OR i.message_id IS NOT NULL OR s.asset_id IS NOT NULL)'
  const due = `CASE WHEN ${hasMedia} THEN min(${mediaExpiry},${expires}) ELSE ${expires} END`
  function items(uid, cursor = null) {
    const rows = sql(`SELECT m.id,m.room_id AS roomId,m.created_at AS createdAt,
    ${cursor === null ? '' : "substr(coalesce(nullif(m.text,''),a.name,''),1,72) AS summary,"}
    ${due} AS expiresAt, ${quantity} AS bytes,
    CASE WHEN a.kind='file' THEN 'files' WHEN v.message_id IS NOT NULL THEN 'voice' WHEN s.asset_id IS NOT NULL THEN 'stickers'
    WHEN i.message_id IS NOT NULL THEN 'images' ELSE 'text' END AS kind
    ${parts} JOIN members b ON b.user_id=m.user_id AND b.room_id=m.room_id LEFT JOIN social_members sm ON sm.user_id=b.user_id AND sm.room_id=b.room_id
    WHERE m.user_id=? AND m.recalled=0 AND m.id>coalesce(sm.floor,0)
    ${cursor === null ? 'ORDER BY ' + (rules.enabled ? 'expiresAt,m.id' : 'm.id DESC') : 'AND m.id < ? ORDER BY m.id DESC'} LIMIT 40`).all(
      uid,
      ...(cursor === null ? [] : [cursor]),
    )
    const visible = rows.flatMap((row) => {
      try {
        store.requireMessage(row.roomId, row.id, uid)
        return [{ ...row, expiresAt: rules.enabled ? row.expiresAt : null }]
      } catch {
        return []
      }
    })
    return cursor === null ? visible : { items: visible, before: rows.length === 40 ? rows.at(-1).id : null }
  }
  function plan(at) {
    const rows =
      sql(`SELECT m.id,m.room_id AS room,m.user_id AS author, ${expires}>? AS mediaOnly,${quantity} AS bytes
     ${parts} WHERE m.recalled=0 AND m.created_at<=? AND ${due}<=? ORDER BY m.created_at,m.id LIMIT 26`).all(
        at,
        at - Math.min(rules.file, rules.image, rules.plaza, rules.private) * day,
        at,
      )
    const more = rows.length > 25
    if (more) rows.pop()
    // Count an asset only if this exact batch removes its final live reference.
    const batch = JSON.stringify(rows.map((r) => r.id))
    const reclaimed = sql(`SELECT coalesce(sum(${stickerBytes}),0) n FROM sticker_assets
     WHERE id IN (SELECT asset_id FROM message_stickers WHERE message_id IN (SELECT value FROM json_each(?)))
     AND NOT EXISTS (SELECT 1 FROM user_stickers WHERE asset_id=sticker_assets.id)
     AND NOT EXISTS (SELECT 1 FROM message_stickers WHERE asset_id=sticker_assets.id AND message_id NOT IN (SELECT value FROM json_each(?)))`).get(
      batch,
      batch,
    ).n
    return { rows, more, count: rows.length, bytes: rows.reduce((n, r) => n + r.bytes, reclaimed), cutoff: at }
  }
  const previews = new Map()
  function admin() {
    const disk = space()
    const size = (path) => {
      try {
        return statSync(path).size
      } catch {
        return 0
      }
    }
    const file = sql('PRAGMA database_list').get().file
    const today = Math.floor(clock() / day)
    const history = sql('SELECT day,sum(bytes) n FROM storage_daily WHERE day>=? GROUP BY day').all(today - 29)
    const days = [7, 30].map((n) => {
      const data = history.filter((r) => r.day > today - n)
      const span = data.length ? today - Math.min(...data.map((r) => r.day)) + 1 : 0
      const daily = span ? Math.ceil(data.reduce((s, r) => s + r.n, 0) / span) : 0
      return {
        days: n,
        span,
        daily,
        peak: Math.max(0, ...data.map((r) => r.n)),
        forecast: disk.used + daily * n,
      }
    })
    const backups = []
    let temp = 0
    try {
      for (const f of readdirSync(directory, { withFileTypes: true })) {
        if (!f.isFile()) continue
        const path = join(directory, f.name)
        if (/\.(tmp|partial)$/.test(f.name)) temp += size(path)
        if (/\.(bak|backup|sqlite3?)$/.test(f.name) && path !== file && f.name !== 'duckytwister.sqlite')
          backups.push({ at: statSync(path).mtimeMs, size: size(path) })
      }
    } catch {}
    return {
      disk,
      usage: usage(),
      days,
      db: size(file),
      wal: size(file + '-wal'),
      temp,
      backups: backups.reduce((n, b) => n + b.size, 0),
      backup: backups.sort((a, b) => b.at - a.at)[0] || null,
      audit: sql(
        'SELECT action,created_at AS at,count,bytes FROM storage_audit ORDER BY id DESC LIMIT 6',
      ).all(),
    }
  }
  const audit = (uid, action, count, bytes) =>
    sql('INSERT INTO storage_audit(actor,action,created_at,count,bytes) VALUES(?,?,?,?,?)').run(
      uid,
      action,
      clock(),
      count,
      bytes,
    )
  function publish(live, message) {
    live.broadcast({ type: 'recall', message })
  }
  async function management({ action, uid, method, readJson, live, rate }) {
    rate('privacy:' + uid, action === 'export' ? 400 : 80)
    if ((action === 'data' || action === 'overview') && method === 'GET')
      return {
        rules,
        usage: usage(uid),
        daily: usedDaily(uid),
        items: action === 'data' ? items(uid) : [],
        records: documentsFor(uid),
        admin: moderation.isModerator(uid) ? admin() : null,
      }
    check(method === 'POST', '无此操作', 404)
    const body = await readJson()
    if (action === 'messages')
      return items(uid, body.before == null ? Number.MAX_SAFE_INTEGER : numberId(body.before))
    if (action === 'export') {
      const after = body.after === undefined || body.after === 0 ? 0 : numberId(body.after)
      const batch =
        sql(`SELECT m.id,m.room_id AS roomId,m.created_at AS createdAt,m.text,m.bytes AS imageBytes,a.name AS filename,length(v.data) AS voiceBytes
      ${parts} JOIN members b ON b.user_id=m.user_id AND b.room_id=m.room_id
      WHERE m.user_id=? AND m.id>? AND m.recalled=0 ORDER BY m.id LIMIT 100`).all(uid, after)
      const messages = batch.filter((r) => {
        try {
          store.requireMessage(r.roomId, r.id, uid)
          return true
        } catch {
          return false
        }
      })
      return {
        profile: sql('SELECT id,name,gender,created_at AS createdAt FROM users WHERE id=?').get(uid),
        records: documentsFor(uid),
        messages,
        next: batch.length === 100 ? batch.at(-1).id : null,
      }
    }
    if (action === 'delete') {
      const room = numberId(body.roomId),
        id = numberId(body.id)
      check(body.confirm === String(id), '请确认要删除的消息')
      store.requireMember(room, uid)
      check(store.requireMessage(room, id, uid).userId === uid, '只能删除自己的内容', 403)
      const { message } = transaction(() => {
        const r = store.recall(room, uid, id)
        audit(uid, 'delete', 1, 0)
        return r
      })
      publish(live, message)
      return { ok: true }
    }
    check(moderation.isModerator(uid), '仅管理员可使用此操作', 403)
    if (action === 'preview') {
      const { rows, ...result } = plan(clock())
      const token = randomUUID()
      previews.set(uid, { token, rows, ...result })
      return { ...result, token, enabled: rules.enabled }
    }
    if (action === 'clean') {
      const before = previews.get(uid)
      check(
        rules.enabled &&
          before &&
          before.token === body.token &&
          body.confirm === before.count &&
          before.count > 0 &&
          clock() - before.cutoff < 300000,
        '请重新预演并确认清理范围',
        409,
      )
      const changes = transaction(() => {
        const next = plan(before.cutoff)
        check(
          before.bytes === next.bytes && JSON.stringify(next.rows) === JSON.stringify(before.rows),
          '清理范围已变化，请重新预演',
          409,
        )
        const result = next.rows.map((r) => store.expire(r.room, r.author, r.id, !!r.mediaOnly).message)
        audit(uid, 'expire', next.count, next.bytes)
        return result
      })
      previews.delete(uid)
      for (const message of changes) publish(live, message)
      return { count: changes.length, more: before.more }
    }
    throw new HttpError(404, 'NOT_FOUND', '无此操作')
  }
  return { policy, validate, record, accepted, checkUpload, route }
}
