import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import nodemailer from 'nodemailer'

const template = JSON.parse(readFileSync(new URL('./mail-template.json', import.meta.url), 'utf8'))

const lifetime = 5 * 60_000
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const atom = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i

export function isMailbox(value) {
  if (typeof value !== 'string' || value.length > 254) return false
  const parts = value.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  const labels = domain.split('.')
  return local.length <= 64 && local.split('.').every(part => atom.test(part))
    && labels.length >= 2 && labels.every(label => dnsLabel.test(label))
}

// One local process owns this private folder. Keep replacement and expiry checks
// synchronous so cleanup cannot unlink a newly delivered code for the same mailbox.
function localInbox(dir) {
  if (!isAbsolute(dir)) throw Error()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw Error()

  function sweep() {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(dir, entry.name)
      try {
        if (/^[a-f0-9]{64}\.[a-f0-9-]{36}\.tmp$/.test(entry.name)) {
          rmSync(path, { force: true })
        } else if (/^[a-f0-9]{64}\.json$/.test(entry.name)) {
          const { expiresAt } = JSON.parse(readFileSync(path, 'utf8'))
          if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) rmSync(path, { force: true })
        }
      } catch {
        // Windows readers can temporarily lock a file. Retry on the next pass.
      }
    }
  }
  sweep()
  const timer = setInterval(() => {
    try { sweep() } catch { /* Retry if the directory is temporarily unavailable. */ }
  }, 15_000)
  timer.unref()
  return {
    send(email, code) {
      const base = join(dir, createHash('sha256').update(email).digest('hex'))
      const temp = base + '.' + randomUUID() + '.tmp'
      try {
        const payload = { email, code, expiresAt: Date.now() + lifetime }
        writeFileSync(temp, JSON.stringify(payload), { flag: 'wx', mode: 0o600 })
        renameSync(temp, base + '.json')
      } finally {
        rmSync(temp, { force: true })
      }
    },
    close: () => clearInterval(timer),
  }
}

function smtpClient({ host, port, user, pass, from }) {
  if (typeof host !== 'string' || !host.split('.').every(part => dnsLabel.test(part))
    || !Number.isInteger(port) || port < 1 || port > 65535 || !isMailbox(from)
    || ![user, pass].every(value => typeof value === 'string' && value.trim() && !/[\r\n\0]/.test(value))) {
    throw Error()
  }
  const controller = new AbortController()
  const transport = nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: port !== 465,
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    auth: { user, pass },
    disableFileAccess: true, disableUrlAccess: true,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  })
  return {
    verify: () => transport.verify(),
    async send(email, code, purpose, locale) {
      const lang=String(locale||'zh-CN').split(/[,;]/)[0].toLowerCase()
      const key=/^zh-(tw|hk|mo|hant)/.test(lang)?'zh-TW':lang.split('-')[0]
      const copy = key==='zh'?template:Object.hasOwn(template.locales,key)?template.locales[key]:template.locales.en
      const title = copy.purposes[['reset', 'bind'].includes(purpose) ? purpose : 'register']
      await transport.sendMail({
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        from: { name: copy.brand, address: from },
        to: { address: email },
        envelope: { from, to: [email] },
        subject: copy.subject.replace('{purpose}', title),
        text: copy.text.replace('{purpose}', title).replace('{code}', code),
      })
    },
    close() {
      controller.abort()
      transport.close()
    },
  }
}

export function createMailer({ mode = 'disabled', host, port = 465, user, pass, from, outboxDir } = {}) {
  let delivery
  try {
    if (mode === 'local') delivery = localInbox(outboxDir)
    else if (mode === 'smtp') delivery = smtpClient({ host, port: Number(port), user, pass, from })
    else if (mode !== 'disabled') throw Error()
  } catch {
    throw Error('邮件服务配置不可用')
  }
  return {
    async verify() {
      if (mode !== 'smtp') throw Error('未启用 SMTP')
      try {
        await delivery.verify()
      } catch {
        throw Error('SMTP 加密连接或发信身份验证失败')
      }
    },
    async send(message) {
      try {
        const { email, code } = message
        if (!delivery || !isMailbox(email) || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw Error()
        await delivery.send(email, code, message.purpose, message.locale)
      } catch {
        // SMTP errors can contain the address, remote response or credential details.
        throw Error('验证码邮件发送失败')
      }
    },
    close() {
      delivery?.close()
      delivery = undefined
    },
  }
}
