import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import nodemailer from 'nodemailer'
import { createMailer, isMailbox } from '../mailer.js'

const email = 'duck+test@example.org'
const code = '003521'
const smtp = { mode: 'smtp', host: '127.0.0.1', user: 'duck', pass: randomUUID(), from: 'mail@example.org' }
const unavailable = { message: '验证码邮件发送失败' }

test('本机投递按邮箱覆盖，重启和定时清理过期文件，保留无关文件', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ducky-mail-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const name = createHash('sha256').update(email).digest('hex') + '.json'
  const path = join(dir, name)
  await writeFile(path, JSON.stringify({ expiresAt: Date.now() - 1 }))
  await writeFile(join(dir, 'keep.json'), '{}')
  const mailer = createMailer({ mode: 'local', outboxDir: dir })
  t.after(() => mailer.close())
  assert.deepEqual(await readdir(dir), ['keep.json'])
  await mailer.send({ email, code })
  assert.deepEqual(JSON.parse(await readFile(path)), { email, code, expiresAt: Date.now() + 300_000 })
  t.mock.timers.tick(15_000)
  await mailer.send({ email, code: '000000' })
  t.mock.timers.tick(285_000)
  assert.equal(JSON.parse(await readFile(path)).code, '000000')
  assert.deepEqual((await readdir(dir)).sort(), [name, 'keep.json'].sort())
  t.mock.timers.tick(15_000)
  assert.deepEqual(await readdir(dir), ['keep.json'])
  mailer.close()
  await assert.rejects(mailer.send({ email, code }), unavailable)
})

test('默认拒绝发送，配置及输入错误不包含原文', async t => {
  await assert.rejects(createMailer().send({ email, code }), unavailable)
  for (const config of [{ mode: 'unknown' }, { mode: 'local', outboxDir: '.' },
    { ...smtp, pass: '' }, { ...smtp, port: 0 }, { ...smtp, from: email + '\r\nBcc: ' + email }]) {
    assert.throws(() => createMailer(config), { message: '邮件服务配置不可用' })
  }
  const sendMail = t.mock.fn()
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail, close() {} }))
  const mailer = createMailer(smtp)
  t.after(() => mailer.close())
  for (const address of [email + ',other@example.org', 'a@localhost', 'a..b@example.org',
    'a@-bad.example.org', 'a@example.org\n', 'a\r\nBcc: ' + email, { address: email }]) {
    assert.equal(isMailbox(address), false)
    await assert.rejects(mailer.send({ email: address, code }), unavailable)
  }
  for (const value of [123456, '12345', '123456\n', '1234567', 'text']) {
    await assert.rejects(mailer.send({ email, code: value }), unavailable)
  }
  assert.equal(sendMail.mock.callCount(), 0)
})

test('SMTP 固定发信模板、单一信封、TLS 选项，屏蔽上游错误', async t => {
  const capture = nodemailer.createTransport({ streamTransport: true, buffer: true })
  let message, envelope, options
  t.mock.method(nodemailer, 'createTransport', config => {
    options = config
    return {
      async sendMail(mail) {
        message = mail
        envelope = (await capture.sendMail(mail)).envelope
        if (config.port === 587) throw Error(smtp.pass + email + code)
        return { envelope }
      },
      close() {},
    }
  })
  for (const port of [465, 587]) {
    const mailer = createMailer({ ...smtp, port })
    assert.equal(options.secure, port === 465)
    assert.equal(options.requireTLS, port !== 465)
    assert.deepEqual(options.tls, { minVersion: 'TLSv1.2', rejectUnauthorized: true })
    const result = mailer.send({ email, code, text: 'overwrite', from: email, bcc: email })
    if (port === 465) assert.equal(await result, undefined)
    else await assert.rejects(result, unavailable)
    assert.deepEqual(envelope, { from: smtp.from, to: [email] })
    assert.equal(message.from.address, smtp.from)
    assert.equal(message.to.address, email)
    assert.equal(message.bcc, undefined)
    assert.match(message.text, /003521.*5 分钟/)
    mailer.close()
    assert.equal(message.signal.aborted, true)
  }
})

test('只支持明文的回环 SMTP 不能获得认证数据或邮件', { timeout: 5000 }, async t => {
  const commands = []
  const server = createServer(socket => {
    socket.write('220 localhost\r\n')
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      const command = chunk.split(/[ \r\n]/)[0]
      commands.push(command)
      if (command === 'EHLO') socket.write('250-localhost\r\n250 AUTH PLAIN LOGIN\r\n')
      else socket.end('454 TLS unavailable\r\n')
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const mailer = createMailer({ ...smtp, port: server.address().port })
  t.after(() => {
    mailer.close()
    server.close()
  })
  await assert.rejects(mailer.send({ email, code }), unavailable)
  assert.deepEqual(commands, ['EHLO', 'STARTTLS'])
})
