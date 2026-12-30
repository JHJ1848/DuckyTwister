import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { check, convertImage, jsonBody, multipart, numberId } from './input.js'

const retention = 90 * 86400_000
const decimal = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
const hash = value => createHash('sha256').update(value).digest()
const allowed = (value, keys) => Object.keys(value).every(k => keys.includes(k))

function checkedText(value, max) {
  check(typeof value === 'string' && value.trim() && [...value].length <= max &&
    !/[\p{Cs}\p{Bidi_Control}\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value), '请检查文字长度或格式')
  return value.trim().replace(/\r\n?/g, '\n')
}

// Date.parse alone normalizes impossible dates such as February 30.
function validTimestamp(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return false
  const day = value.slice(0, 10)
  return new Date(day + 'T00:00:00Z').toISOString().startsWith(day)
}

// Detached vocatives are stronger than a bare name somewhere in a sentence.
// For unpunctuated names, require a greeting, request or second-person cue.
function addressedText(text) {
  if (text.startsWith('/')) return
  const leading = /^(?:(?:hey|hi|hello|你好|嗨|哈喽)[,，\s]+)?[tｔ][iｉ][bｂ][oｏ](?![a-z0-9_])([\s,，:：!！?？、。~～…—-]*)(.*)$/isu.exec(text)
  if (leading) {
    const [, separator, rest] = leading
    if (!rest) return '你好'
    if (/^刚才(?:那个|那件|说的|的)?(?:问题|建议|反馈|那条)/u.test(rest)) return rest
    if (/^刚才/u.test(rest) && separator.trim() && /[?？吗呢]|修好|进度|补充/u.test(rest)) return rest
    if (/^(?:的|是个|是一个|昨天|今天说|刚才|说过|好像|似乎|这个名字|is\b|was\b|said\b|has\b|seems\b|'s\b|’s\b)/iu.test(rest)) return
    if (separator.trim() || /^(?:你|您好|请|帮|麻烦|在吗|怎么|为啥|为什么|能|可以|有没有|我想|我的|遇到|谢谢|你好|登录|注册|消息|图片|表情|安卓|安装|上传|下载|更新|hi\b|hello\b|please\b|help\b|how\b|can\b|could\b|why\b|what\b|thanks\b)/iu.test(rest)) return rest
    return
  }
  const trailing = /[tｔ][iｉ][bｂ][oｏ][\s,，!！?？。~～…]*$/iu.exec(text)
  if (!trailing) return
  const before = text.slice(0, trailing.index)
  if (/[@＠\w]$/u.test(before)) return
  const rest = before.replace(/[\s,，:：!！?？、。~～…—-]+$/u, '')
  if (before.slice(rest.length).trim() || /^(?:你好|您好|请帮|帮我|麻烦|怎么|为什么|能不能|可以帮|谢谢|嗨|哈喽|hi\b|hey\b|hello\b|please\b|help\b|how\b|can you\b|could you\b|thanks\b|thank you\b)/iu.test(rest)) return rest

}

function configure(token) {
  if (!token) return () => false
  if (typeof token !== 'string' || !/^[!-~]{32,256}$/.test(token)) throw new Error('服务令牌格式无效')
  const digest = hash(token)
  return value => typeof value === 'string' && value.length <= 256 && timingSafeEqual(hash(value), digest)
}

export function createBot(store, { botToken, xRelayToken, xAuthorId, rate, moderation }) {
  const { sql, transaction, plazaId } = store
  const authorize = configure(botToken)
  const authorizeRelay = configure(xRelayToken)
  if (xRelayToken && (!decimal(xAuthorId) || authorize(xRelayToken))) throw new Error('转发账号或独立令牌配置无效')
  const enabled = !!botToken
  let identity
  let live
  let nextCleanup = 0

  // This account has no password, email, session, or moderator role. A legacy
  // account named Tibo is never adopted or modified. Only bot_identity grants the badge.
  async function initialize() {
    if (!enabled && !xRelayToken) return
    const avatar = await sharp(fileURLToPath(new URL('./tibo.png', import.meta.url)))
      .resize(192, 192).flatten({ background: 'white' }).jpeg({ quality: 88 }).toBuffer()
    const avatarVersion = hash(avatar).subarray(0, 12).toString('base64url')
    identity = transaction(() => {
      let id = sql("SELECT user_id FROM bot_identity WHERE handle='tibo'").get()?.user_id
      if (!id) {
        id = sql("INSERT INTO users(name,name_key,avatar,gender,salt,password_hash,created_at) VALUES('Tibo',char(1)||'tibo',0,'private',X'',X'',?)")
          .run(Date.now()).lastInsertRowid
        sql("INSERT INTO bot_identity(user_id,handle) VALUES(?,'tibo')").run(id)
      }
      if (sql('SELECT avatar_version FROM users WHERE id=?').get(id).avatar_version !== avatarVersion) {
        sql('INSERT INTO avatars(user_id,data) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(id, avatar)
        sql('UPDATE users SET avatar_version=? WHERE id=?').run(avatarVersion, id)
      }
      store.ensurePlaza(id)
      return { id, name: 'Tibo', avatar: 0, avatarVersion, bot: true }
    })
    cleanup()
  }

  function cleanup() {
    if (Date.now() < nextCleanup) return
    sql('DELETE FROM feedback_events WHERE created_at<?').run(Date.now() - retention)
    nextCleanup = Date.now() + 3600_000
  }

  function throttle(uid, ip) {
    rate('feedback-user:' + uid, 12)
    rate('feedback-ip:' + ip, 60)
    rate('feedback-all', 300)
  }

  function trigger(uid, body, ip) {
    if (!enabled || uid === identity.id) return
    const tags = body.mentions?.filter(m => m.userId === identity.id) ?? []
    const direct = body.replyTo && sql('SELECT 1 FROM messages WHERE id=? AND room_id=? AND user_id=? AND recalled=0')
      .get(body.replyTo, plazaId, identity.id)
    let text = body.text
    for (const { start, end } of tags.reverse()) text = text.slice(0, start) + text.slice(end)
    if (tags.length) text = text.replace(/^[\s,，:：、]+/u, '').trim()
    const addressed = addressedText(text)
    if (!tags.length && !direct && !addressed) return
    if (!store.visible(uid, identity.id)) return
    throttle(uid, ip)
    return addressed || text || '你好'
  }
  function enqueue(uid, messageId, text, context, screenshot) {
    cleanup()
    const createdAt = Date.now()
    const id = sql('INSERT INTO feedback_events(user_id,message_id,text,context,created_at,screenshot) VALUES(?,?,?,?,?,?)')
      .run(uid, messageId, text, context ? JSON.stringify(context) : null, createdAt, screenshot ?? null).lastInsertRowid
    return { id, createdAt, status: 'pending' }
  }
  function notify(uid) {
    live.pending()
    live.notify(uid, { type: 'feedback' })
  }

  async function feedback(req, uid, ip, recheck) {
    cleanup()
    if (req.method === 'GET') {
      const rows = sql("SELECT id,text,created_at AS createdAt,done,reply,message_id IS NULL AS private,screenshot IS NOT NULL AS hasScreenshot FROM feedback_events WHERE user_id=? AND created_at>=? ORDER BY id DESC LIMIT 50")
        .all(uid, Date.now() - retention)
      const progress = new Map()
      const ids = JSON.stringify(rows.map(row => row.id))
      for (const { event_id, text } of sql('SELECT event_id,text FROM feedback_updates WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY rowid').iterate(ids)) {
        if (!progress.has(event_id)) progress.set(event_id, [])
        progress.get(event_id).push(text)
      }
      return { feedback: rows.map(({ done, hasScreenshot, private: hidden, ...item }) => ({
        ...item, private: !!hidden, hasScreenshot: !!hasScreenshot, status: done ? 'done' : 'pending',
        updates: progress.get(item.id) ?? [],
      })) }
    }
    check(req.method === 'POST' && enabled, '反馈服务未启用', 503, 'BOT_DISABLED')
    throttle(uid, ip)
    let body, screenshot
    if (/^multipart\/form-data/i.test(req.headers['content-type'])) {
      const form = await multipart(req)
      check([...form.keys()].every(k => ['text', 'context', 'screenshot'].includes(k)))
      body = { text: form.get('text') }
      if (form.has('context')) {
        try { body.context = JSON.parse(form.get('context')) } catch { check(false) }
      }
      if (form.has('screenshot')) {
        const file = form.get('screenshot')
        check(file instanceof File && file.size <= 4 * 1024 * 1024)
        screenshot = (await convertImage(file)).full
      }
    } else body = await jsonBody(req, 32 * 1024)
    recheck()
    check(allowed(body, ['text', 'context']))
    const text = checkedText(body.text, 4000)
    const context = body.context ?? {}
    check(typeof context === 'object' && !Array.isArray(context) && allowed(context, ['platform', 'version', 'build', 'network']))
    for (const [key, value] of Object.entries(context)) {
      if (key === 'build' && Number.isSafeInteger(value) && value >= 0) continue
      check(typeof value === 'string' && value.length <= 100 && !/[\p{C}]/u.test(value))
    }
    const result = enqueue(uid, null, text, context, screenshot)
    notify(uid)
    return result
  }

  function post(text, replyTo = null) {
    moderation.checkMuted(identity.id)
    rate('assistant-posts', 120)
    return store.append(plazaId, identity.id, { text, replyTo, clientId: randomUUID() })
  }

  async function relay(req) {
    check(req.method === 'POST')
    rate('x-relay', 60)
    const body = await jsonBody(req, 16 * 1024)
    const { id, authorId, text, createdAt } = body
    check(allowed(body, ['id', 'authorId', 'text', 'createdAt']) && decimal(id) && authorId === xAuthorId &&
      validTimestamp(createdAt))
    const content = checkedText(text, 1800)
    if (sql('SELECT 1 FROM x_relay_posts WHERE post_id=?').get(id)) return { ok: true, duplicate: true }
    const message = transaction(() => {
      const item = post(content + '\nhttps://x.com/thsottiaux/status/' + id)
      const published = new Date(createdAt).toISOString()
      sql('INSERT INTO x_relay_posts(post_id,message_id,created_at) VALUES(?,?,?)').run(id, item.id, published)
      return { ...item, xPost: { id, createdAt: published } }
    })
    live.broadcast({ type: 'message', message })
    return { ok: true, duplicate: false }
  }

  async function route(req, path, ip) {
    const isRelay = path === '/api/bot/x-relay'
    rate('bot-api:' + ip, 600)
    const token = /^Bearer ([!-~]{32,256})$/i.exec(req.headers.authorization)?.[1]
    check(isRelay ? authorizeRelay(token) : authorize(token), '服务未授权', 401, 'UNAUTHORIZED')
    if (isRelay) return relay(req)
    cleanup()
    if (req.method === 'GET' && path === '/api/bot/events') {
      // Resolve context on the server. A reply to another user's assistant
      // message can trigger a new conversation but may never inherit their ticket.
      const events = sql(`SELECT e.id,e.user_id AS userId,e.message_id AS messageId,e.text,e.created_at AS createdAt,
        e.context,e.screenshot IS NOT NULL AS hasScreenshot,b.user_id AS direct,prior.id AS parent
        FROM feedback_events e
        LEFT JOIN messages m ON m.id=e.message_id
        LEFT JOIN messages r ON r.id=m.reply_to
        LEFT JOIN bot_identity b ON b.user_id=r.user_id
        LEFT JOIN feedback_events prior ON prior.message_id=r.reply_to AND prior.user_id=e.user_id
          AND r.recalled=0 AND prior.created_at>=?
        WHERE e.done=0 AND e.created_at>=? ORDER BY e.id LIMIT 20`)
        .all(Date.now() - retention, Date.now() - retention).map(({ direct, parent, ...row }) => ({
          ...row, private: row.messageId === null, context: row.context ? JSON.parse(row.context) : undefined,
          hasScreenshot: !!row.hasScreenshot, ...(direct && { replyEventId: parent }),
        }))
      return { events }
    }
    const match = /^\/api\/bot\/events\/(\d+)\/(reply|ack|progress|screenshot)$/.exec(path)
    check(match, '接口不存在', 404, 'NOT_FOUND')
    const id = numberId(match[1])
    const action = match[2]
    if (action === 'screenshot' && req.method === 'GET') {
      const row = sql('SELECT screenshot FROM feedback_events WHERE id=? AND message_id IS NULL AND created_at>=?').get(id, Date.now() - retention)
      check(row?.screenshot, '截图不存在', 404, 'IMAGE_MISSING')
      return row.screenshot
    }
    check(req.method === 'POST' && action !== 'screenshot')
    const body = await jsonBody(req, 8192)
    const progress = action === 'progress'
    check(allowed(body, action === 'ack' ? [] : progress ? ['text', 'updateId'] : ['text']))
    const text = action === 'ack' ? null : checkedText(body.text, 1000)
    if (progress) check(typeof body.updateId === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(body.updateId))
    const event = sql('SELECT user_id AS uid,message_id AS messageId,done FROM feedback_events WHERE id=? AND created_at>=?')
      .get(id, Date.now() - retention)
    check(event, '反馈已失效', 404, 'FEEDBACK_MISSING')
    if (progress) {
      const existing = sql('SELECT count(*) AS n, max(update_id=?) AS duplicate FROM feedback_updates WHERE event_id=?').get(body.updateId, id)
      if (existing.duplicate) return { ok: true }
      check(existing.n < 32, '进度记录已满', 409, 'UPDATE_LIMIT')
      sql('INSERT INTO feedback_updates(event_id, update_id, text) VALUES(?,?,?)').run(id, body.updateId, text)
    } else {
      if (event.done) return { ok: true }
      const message = transaction(() => {
        const result = text && event.messageId && store.visible(event.uid, identity.id) ? post(text, event.messageId) : null
        sql('UPDATE feedback_events SET done=1,reply=? WHERE id=?').run(text, id)
        return result
      })
      if (message) live.broadcast({ type: 'message', message })
    }
    live.notify(event.uid, { type: 'feedback' })
    return { ok: true }
  }
  return { initialize, enabled, authorize, trigger, enqueue, notify, feedback, route,
    get identity() { return identity }, attach(value) { live = value } }
}
