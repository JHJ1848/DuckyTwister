import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { isMailbox } from './mailer.js'
import { check, concurrency, HttpError, rateLimiter } from './input.js'

export function normalizeEmail(value) {
  check(typeof value === 'string' && !/[\s\p{Cc}]/u.test(value) && isMailbox(value),
    '请输入有效的邮箱地址', 400, 'EMAIL_INVALID')
  return value.toLowerCase()
}

// The in-memory verifier is invalidated on process restart.
export function verification(mailer, clock = Date.now) {
  const key = randomBytes(32)
  const entries = new Map()
  const sending = concurrency(4)
  const pending = new Set()
  const rate = rateLimiter()
  const proof = (email, code) => createHmac('sha256', key).update(email + '\0' + code).digest()
  const lifetime = 300_000
  function sweep() {
    const now = clock()
    for (const [email, challenge] of entries)
      if (challenge.expires <= now) entries.delete(email)
  }
  const interval = setInterval(sweep, 30_000)
  interval.unref()
  async function issue(email, ip, purpose = 'register', owner = '', locale) {
    const scope = purpose + ':' + email
    check(mailer, '邮件服务暂未启用，请联系管理员', 503, 'MAIL_UNAVAILABLE')
    rate('minute:' + ip, 10)
    const now = clock()
    const current = entries.get(scope)
    if (current && ((current.pending && purpose !== 'reset') || current.retry > now)) {
      const error = new HttpError(429, 'CODE_COOLDOWN', '验证码已申请，请稍后重新获取')
      error.retryAfter = Math.max(1, Math.ceil((current.retry - now) / 1000))
      throw error
    }
    rate('address:' + email, 5, 3600_000)
    rate('hour:' + ip, 30, 3600_000)
    rate('global', 100)
    rate('day', 1500, 86400_000)
    const code = String(randomInt(1_000_000)).padStart(6, '0')
    const challenge = { retry: now + 60_000, expires: now + lifetime, pending: true,
      proof: proof(scope, code), remaining: 5, owner }
    entries.set(scope, challenge)
    const receipt = { ok: true, expiresIn: 300, retryAfter: 60 }
    async function deliver() {
      await sending(() => mailer.send({ email, code, purpose, ...(locale && { locale }) }))
      challenge.pending = false
    }
    if (purpose === 'reset') {
      // Don't expose account lookup, delivery latency or per-address SMTP errors.
      // Even a failed delivery must enforce exactly the same cooldown.
      if (owner) {
        const task = deliver().catch(() => { challenge.remaining = 0 })
          .finally(() => pending.delete(task))
        pending.add(task)
      } else challenge.remaining = 0
      return receipt
    }
    try {
      await deliver()
      return receipt
    } catch (error) {
      if (entries.get(scope) === challenge) entries.delete(scope)
      if (error instanceof HttpError) throw error
      throw new HttpError(503, 'MAIL_UNAVAILABLE', '验证码暂时无法发送，请稍后重试')
    }
  }
  function validate(email, code, purpose = 'register', owner = '') {
    const scope = purpose + ':' + email
    const entry = entries.get(scope)
    const reject = () => { throw new HttpError(400, 'CODE_INVALID', '验证码错误或已失效，请检查邮箱或重新获取') }
    if (!entry || entry.pending || entry.owner !== owner || !entry.remaining || clock() >= entry.expires) reject()
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) || !timingSafeEqual(entry.proof, proof(scope, code))) {
      entry.remaining--
      reject()
    }
    // Recheck after asynchronous password hashing, inside the account transaction.
    return () => {
      if (entries.get(scope) !== entry || !entry.remaining || clock() >= entry.expires) reject()
      entry.remaining = 0
    }
  }
  return { issue, validate, close() { clearInterval(interval); entries.clear(); mailer?.close?.(); return Promise.allSettled([...pending]) } }
}
