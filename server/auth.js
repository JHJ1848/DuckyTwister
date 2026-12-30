import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { check, choice, concurrency, convertAvatar, label } from './input.js'
import { normalizeEmail } from './verification.js'

const derive = promisify(scrypt)
const digest = value => createHash('sha256').update(value).digest('hex')
const keyOptions = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 ** 2 }

function nickname(value) {
  const name = label(value, 2, 20, '昵称需要 2 至 20 个字符')
  check(!name.includes('@'), '请使用不含 @ 的公开昵称，避免泄露邮箱')
  check(name.toLowerCase().replace(/\p{Default_Ignorable_Code_Point}/gu, '') !== 'tibo', '此昵称为官方助手保留', 409, 'NAME_TAKEN')
  return name
}
function gender(value) {
  check(['male', 'female', 'private'].includes(value), '请选择性别或保密')
  return value
}

function passwordFormat(value) {
  check(typeof value === 'string' && [...value].length >= 8 && [...value].length <= 128,
    '密码需要 8 至 128 个字符')
}

function deviceName(ua = '') {
  const system = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' :
    /Windows/i.test(ua) ? 'Windows' : /Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : ''
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' :
    /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : ''
  return [system, browser].filter(Boolean).join(' · ') || '其他设备'
}

export function createAuth({ sql, transaction, ensurePlaza, erase }, { invite, registration, sessionMs, verification, moderation, lifecycle }) {
  const hash = concurrency(3)
  const resize = concurrency(2)
  const dummySalt = randomBytes(16)
  const lookup = sql('SELECT id, salt, password_hash FROM users WHERE id > 0 AND deleted = 0 AND id NOT IN (SELECT user_id FROM bot_identity) AND name_key = ?')
  const byEmail = sql(`SELECT u.id, u.salt, u.password_hash FROM verified_emails e
    JOIN users u ON u.id = e.user_id WHERE e.email_hash = ? AND u.id > 0`)

  function session(token, includeStatus = false) {
    const key = typeof token === 'string' && /^[\w-]{43}$/.test(token) && digest(token)
    const row = key && sql(`SELECT u.id, u.name, u.avatar, u.avatar_version AS avatarVersion, u.gender,
      e.user_id IS NULL AS needsEmail, s.expires_at FROM users u
      JOIN sessions s ON u.id = s.user_id LEFT JOIN verified_emails e ON e.user_id = u.id
      WHERE u.id > 0 AND u.deleted = 0 AND u.id NOT IN (SELECT user_id FROM bot_identity) AND s.digest = ? AND s.expires_at > ?`).get(key, Date.now())
    check(row, '登录已失效，请重新登录', 401, 'UNAUTHORIZED')
    const { expires_at: expires, needsEmail, ...user } = row
    user.needsEmail = !!needsEmail
    if (includeStatus) {
      user.moderator = moderation.isModerator(user.id)
      user.mutedUntil = moderation.mutedUntil(user.id)
    }
    return { user, key, expires }
  }

  function requireProfile(user) {
    check(user.gender && !user.needsEmail && !user.name.includes('@'),
      '请先补全个人资料', 403, 'PROFILE_REQUIRED')
  }

  function gate(body) {
    check(registration === 'open', '暂未开放注册', 403, 'REGISTRATION_CLOSED')
    check(!invite || (typeof body.invite === 'string' && timingSafeEqual(
      Buffer.from(digest(invite)), Buffer.from(digest(body.invite)))),
    '需要有效的注册口令', 403, 'INVITE_REQUIRED')
  }

  function sendCode(body, ip, user, locale) {
    if (user) {
      check(user.needsEmail, '账号已经绑定邮箱', 409, 'EMAIL_BOUND')
      check(Object.keys(body).every(k => k === 'email'), '仅支持绑定邮箱')
    } else {
      gate(body)
      check(Object.keys(body).every(k => k === 'email' || k === 'invite'), '仅支持注册邮箱与注册口令')
      if (body.invite !== undefined) check(typeof body.invite === 'string', '注册口令格式错误')
    }
    return verification.issue(normalizeEmail(body.email), ip, user ? 'bind' : 'register', user?.id, locale)
  }

  function checkEmail(email, id) {
    const other = lookup.get(email)
    check(!byEmail.get(digest(email)) && (!other || other.id === id),
      '此邮箱已绑定账号，请登录', 409, 'EMAIL_TAKEN')
  }
  function bindEmail(email, id) {
    sql('INSERT INTO verified_emails (email_hash, user_id) VALUES (?, ?)').run(digest(email), id)
  }
  async function decodeAvatar(value) {
    if (value === undefined || value === '') return value
    return resize(() => convertAvatar(value))
  }
  function saveAvatar(id, data) {
    if (data === undefined) return
    if(data) lifecycle.checkUpload(id,{avatar:data})
    if (data === '') sql('DELETE FROM avatars WHERE user_id = ?').run(id)
    else sql(`INSERT INTO avatars (user_id, data) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET data = excluded.data`).run(id, data)
    const version = data === '' ? null : randomBytes(12).toString('base64url')
    sql('UPDATE users SET avatar_version = ? WHERE id = ?').run(version, id)
  }

  async function enter(register, body, userAgent) {
    if (register) { gate(body); lifecycle.validate(body.consent) }
    const name = register ? nickname(body.name) : label(body.name, 2, 254, '请输入邮箱或昵称')
    const nameKey = name.toLowerCase()
    const { password } = body
    passwordFormat(password)
    const avatar = register ? choice(body.avatar, 35) : undefined
    const selected = register ? gender(body.gender) : undefined
    const email = register ? normalizeEmail(body.email) : null
    const consume = register ? verification.validate(email, body.code) : null
    const data = register ? await decodeAvatar(body.avatarData) : undefined
    const old = !register && nameKey.includes('@') ? byEmail.get(digest(nameKey)) ?? lookup.get(nameKey) : lookup.get(nameKey)
    const salt = register ? randomBytes(16) : old?.salt ?? dummySalt
    const computed = await hash(() => derive(password, salt, 32, keyOptions))
    if (!register) {
      check(old && old.password_hash.length === computed.length && timingSafeEqual(computed, old.password_hash), '账号或密码不正确', 401, 'BAD_CREDENTIALS')
    }

    return transaction(() => {
      let id = old?.id
      if (!register) unchanged(old)
      if (register) {
        check(!lookup.get(nameKey), '昵称已注册，请更换或直接登录', 409, 'NAME_TAKEN')
        checkEmail(email)
        consume()
        id = sql(`INSERT INTO users (name, name_key, avatar, gender, salt, password_hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(name, nameKey, avatar, selected, salt, computed, Date.now()).lastInsertRowid
        bindEmail(email, id)
        lifecycle.record(id,body.consent,'register')
        saveAvatar(id, data)
      }
      ensurePlaza(id)
      const token = randomBytes(32).toString('base64url')
      sql('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now())
      const ttl = body.remember === false ? Math.min(sessionMs, 12 * 3600_000) : sessionMs
      sql('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)')
        .run(digest(token), id, Date.now() + ttl)
      device(digest(token), deviceName(userAgent), Date.now())
      return { token, user: session(token, true).user }
    })
  }

  async function update(token, body) {
    const data = await decodeAvatar(body.avatarData)
    // Re-read after decoding so concurrent partial edits cannot undo one another.
    return transaction(() => {
      const { user } = session(token)
      const { id } = user
      if((body.avatar!==undefined||body.avatarData!==undefined)&&Object.hasOwn(body,'expectedAvatarVersion'))
        check((user.avatarVersion??null)===body.expectedAvatarVersion,'头像已在其他设备更改，请刷新后重试',409,'STALE_VERSION')
      const name = nickname(body.name === undefined ? user.name : body.name)
      const selected = gender(body.gender === undefined ? user.gender : body.gender)
      const avatar = choice(body.avatar === undefined ? user.avatar : body.avatar, 35)
      const owner = lookup.get(name.toLowerCase())
      check(!owner || owner.id === id, '昵称已注册，请更换', 409, 'NAME_TAKEN')
      if (user.needsEmail) {
        const email = normalizeEmail(body.email)
        const consume = verification.validate(email, body.code, 'bind', id)
        checkEmail(email, id)
        consume()
        bindEmail(email, id)
      } else {
        check(body.email === undefined && body.code === undefined, '账号已经绑定邮箱', 409, 'EMAIL_BOUND')
      }
      sql('UPDATE users SET name = ?, name_key = ?, avatar = ?, gender = ? WHERE id = ?')
        .run(name, name.toLowerCase(), avatar, selected, id)
      saveAvatar(id, data)
      ensurePlaza(id)
      const updated = session(token, true).user
      const changed = user.name !== name || user.avatar !== avatar || updated.avatarVersion !== user.avatarVersion
      return { updated, changed }
    })
  }

  function avatar(id) {
    const row = sql('SELECT data FROM avatars WHERE user_id = ?').get(id)
    check(row, '头像不存在', 404, 'AVATAR_MISSING')
    return row.data
  }
  function device(key, name, time) {
    sql('INSERT INTO session_devices (session_digest, public_id, device, created_at) VALUES (?, ?, ?, ?)')
      .run(key, randomBytes(18).toString('base64url'), name, time)
  }
  function sessions(id, key) {
    const rows = sql('SELECT s.digest, s.expires_at AS expiresAt, d.public_id AS id, d.device, d.created_at AS createdAt ' +
      'FROM sessions s LEFT JOIN session_devices d ON s.digest = d.session_digest ' +
      'WHERE s.user_id = ? AND s.expires_at > ? ORDER BY s.digest = ? DESC, s.expires_at DESC').all(id, Date.now(), key)
    return rows.map(({ digest, ...row }) => {
      if (!row.id) {
        device(digest, '旧版设备', null)
        row.id = sql('SELECT public_id FROM session_devices WHERE session_digest = ?').get(digest).public_id
        row.device = '旧版设备'
      }
      return { ...row, current: digest === key }
    })
  }
  function revoke(id, key, publicId) {
    if (publicId) {
      const target = sql('SELECT digest FROM sessions JOIN session_devices ON digest = session_digest ' +
        'WHERE user_id = ? AND public_id = ?').get(id, publicId)
      check(target, '会话不存在或已退出', 404, 'SESSION_MISSING')
      logout(target.digest)
      return target.digest
    }
    sql('DELETE FROM sessions WHERE user_id = ? AND digest <> ?').run(id, key)
  }
  function logout(key) {
    sql('DELETE FROM sessions WHERE digest = ?').run(key)
  }

  function unchanged(account) {
    check(sql('SELECT 1 FROM users WHERE id = ? AND password_hash = ? AND deleted = 0')
      .get(account.id, account.password_hash), '账号状态已变更，请重新登录', 401, 'UNAUTHORIZED')
  }
  async function reauthenticate(token, password) {
    passwordFormat(password)
    const { user } = session(token)
    const account = sql('SELECT id, salt, password_hash FROM users WHERE id = ?').get(user.id)
    const computed = await hash(() => derive(password, account.salt, 32, keyOptions))
    check(account.password_hash.length === computed.length && timingSafeEqual(computed, account.password_hash),
      '当前密码不正确', 403, 'BAD_CREDENTIALS')
    session(token)
    unchanged(account)
    return account
  }

  function resetOwner(account) {
    // Any subsequent password change also invalidates outstanding reset codes.
    return account ? account.id + ':' + digest(account.salt) : ''
  }
  function resetCode(body, ip, locale) {
    check(Object.keys(body).every(k => k === 'email'), '仅支持邮箱字段')
    const email = normalizeEmail(body.email)
    return verification.issue(email, ip, 'reset', resetOwner(byEmail.get(digest(email))), locale)
  }
  async function replacePassword(account, password, token, consume) {
    const salt = randomBytes(16)
    const computed = await hash(() => derive(password, salt, 32, keyOptions))
    return transaction(() => {
      const key = token ? session(token).key : ''
      if (consume) consume()
      unchanged(account)
      sql('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(computed, salt, account.id)
      revoke(account.id, key)
      return account.id
    })
  }
  async function reset(body) {
    passwordFormat(body.password)
    const email = normalizeEmail(body.email)
    const account = byEmail.get(digest(email))
    const consume = verification.validate(email, body.code, 'reset', resetOwner(account))
    return replacePassword(account, body.password, null, consume)
  }
  async function changePassword(token, body) {
    passwordFormat(body.password)
    check(body.currentPassword !== body.password, '新密码不能与当前密码相同')
    const account = await reauthenticate(token, body.currentPassword)
    return replacePassword(account, body.password, token)
  }
  async function remove(token, body) {
    check(body.confirm === 'DELETE', '请确认注销账号')
    const account = await reauthenticate(token, body.password)
    transaction(() => {
      session(token)
      unchanged(account)
      moderation.erase(account.id)
      erase(account.id)
    })
  }
  return { session, requireProfile, enter, logout, update, avatar, sendCode, sessions, revoke,
    changePassword, remove, resetCode, reset }
}
