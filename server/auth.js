import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { check, choice, concurrency, label } from './input.js'

const derive = promisify(scrypt)
const digest = value => createHash('sha256').update(value).digest('hex')
const keyOptions = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 ** 2 }

export function createAuth({ sql, transaction }, { invite, registration, sessionMs }) {
  const hash = concurrency(3)
  const dummySalt = randomBytes(16)
  function session(token) {
    const key = typeof token === 'string' && /^[\w-]{43}$/.test(token) && digest(token)
    const row = key && sql(`SELECT u.id, u.name, u.avatar, s.expires_at FROM users u
      JOIN sessions s ON u.id = s.user_id WHERE s.digest = ? AND s.expires_at > ?`).get(key, Date.now())
    check(row, '登录已失效，请重新登录', 401, 'UNAUTHORIZED')
    const { expires_at: expires, ...user } = row
    return { user, key, expires }
  }

  async function enter(register, body) {
    if (register) {
      check(registration === 'open', '暂未开放注册', 403, 'REGISTRATION_CLOSED')
      check(!invite || (typeof body.invite === 'string' && timingSafeEqual(
        Buffer.from(digest(invite)), Buffer.from(digest(body.invite)))),
      '需要有效的注册口令', 403, 'INVITE_REQUIRED')
    }
    const name = label(body.name, 2, 20, '昵称需要 2 至 20 个字符')
    const nameKey = name.toLowerCase()
    const { password } = body
    check(typeof password === 'string' && [...password].length >= 8 && [...password].length <= 128,
      '密码需要 8 至 128 个字符')
    const avatar = register ? choice(body.avatar ?? 0, 11) : undefined
    const lookup = sql('SELECT id, salt, password_hash FROM users WHERE name_key = ?')
    const old = lookup.get(nameKey)
    const salt = register ? randomBytes(16) : old?.salt ?? dummySalt
    const computed = await hash(() => derive(password, salt, 32, keyOptions))
    if (!register) {
      check(old && timingSafeEqual(computed, old.password_hash), '昵称或密码不正确', 401, 'BAD_CREDENTIALS')
    }

    return transaction(() => {
      let id = old?.id
      if (register) {
        check(!lookup.get(nameKey), '昵称已注册，请更换或直接登录', 409, 'NAME_TAKEN')
        id = sql(`INSERT INTO users (name, name_key, avatar, salt, password_hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`).run(name, nameKey, avatar, salt, computed, Date.now()).lastInsertRowid
      }
      const token = randomBytes(32).toString('base64url')
      sql('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now())
      sql('INSERT INTO sessions (digest, user_id, expires_at) VALUES (?, ?, ?)')
        .run(digest(token), id, Date.now() + sessionMs)
      return { token, user: session(token).user }
    })
  }

  function logout(key) {
    sql('DELETE FROM sessions WHERE digest = ?').run(key)
  }
  function avatar(user, value) {
    sql('UPDATE users SET avatar = ? WHERE id = ?').run(choice(value, 11), user.id)
    return { ...user, avatar: value }
  }
  return { session, enter, logout, avatar }
}
