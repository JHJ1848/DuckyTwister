import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createDuckyTwister } from '../server/app.js'
import { button, engine } from './engines.mjs'
import { previewWeb } from '../ops/preview.mjs'

const engineName = process.argv[2] || 'chromium'
const output = resolve('output/playwright')
await mkdir(output, { recursive: true })
const dataDir = await mkdtemp(join(output, 'accounts-test-'))
const inbox = new Map()
const mailer = { send: async ({ email, code }) => inbox.set(email, code) }
const webDir = previewWeb(process.env.DUCKYTWISTER_TEST_WEB)
const options = { dataDir, webDir, mailer }
let service = createDuckyTwister(options)
let browser
let admin, member, second, stale
let url = ''
let stage = '启动回环测试服务'

const dialog = (page) => page.locator('dialog[open]').last()
const bubbles = (page, text) => page.locator('.bubble').filter({ hasText: text })
const messageInput = (page) => page.getByRole('textbox', { name: '消息内容' })
const waitLogin = (page) => page.locator('.login').waitFor()
const waitChat = (page) => page.locator('.shell').waitFor()

async function register(page, email, name, password, remember) {
  await page.goto(url)
  await waitLogin(page)
  await button(page, '注册账号').click()
  await page.locator('[name=email]').fill(email)
  const checkbox = page.locator('.auth-remember input')
  if (remember) await checkbox.check()
  else await checkbox.uncheck()
  await page.locator('[name=consent]').check()
  await button(page, '获取验证码').click()
  await page.locator('[name=code]').waitFor()
  const code = inbox.get(email)
  assert.equal(typeof code, 'string')
  assert.equal(/^\d{6}$/.test(code), true)
  await page.locator('[name=code]').fill(code)
  await page.locator('[name=password]').fill(password)
  await button(page, '下一步').click()
  await page.locator('[name=username]').fill(name)
  await page.getByLabel('不愿透露', { exact: true }).check()
  await button(page, '选择头像').click()
  await button(page, '头像 · 泡泡鸭').click()
  await button(page, '注册并进入广场').click()
  await waitChat(page)
}

async function login(page, email, password, remember = true) {
  await page.goto(url)
  await waitLogin(page)
  await page.locator('[name=username]').fill(email)
  await page.locator('[name=password]').fill(password)
  const checkbox = page.locator('.auth-remember input')
  if (remember) await checkbox.check()
  else await checkbox.uncheck()
  await button(page, '登录').click()
  await waitChat(page)
}

async function logout(page) {
  await button(page, '设置').click()
  await button(dialog(page), '退出登录').click()
  await button(dialog(page), '退出登录').click()
  await waitLogin(page)
}

async function post(page, text) {
  await messageInput(page).fill(text)
  await button(page, '发送').click()
  await bubbles(page, text).waitFor()
}

async function deliveredCode(email) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const code = inbox.get(email)
    if (code) return code
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

try {
  url = await service.listen(0)
  const port = Number(new URL(url).port)
  browser = await engine(engineName).launch({ headless: true })
  admin = await browser.newPage({ viewport: { width: 1100, height: 780 }, locale: 'zh-CN' })
  member = await browser.newPage({ viewport: { width: 1100, height: 780 }, locale: 'zh-CN' })
  second = await browser.newPage({ viewport: { width: 1100, height: 780 }, locale: 'zh-CN' })

  for (const page of [admin, member, second]) {
    page.setDefaultTimeout(6500)
    const guide = page.locator('dialog.guide[open]')
    await page.addLocatorHandler(guide, async () => {
      await button(guide, '跳过').click()
    })
  }
  const adminEmail = 'admin@example.org'
  const memberEmail = 'member@example.org'
  const adminPassword = randomUUID() + 'Aa7'
  const oldPassword = randomUUID() + 'Bb8'
  const newPassword = randomUUID() + 'Cc9'
  const adminName = '测试管理员'
  const memberName = '测试成员'

  stage = '记住我选中后刷新恢复会话'
  await register(admin, adminEmail, adminName, adminPassword, true)
  const adminId = service.db.prepare('SELECT id FROM users WHERE name = ?').get(adminName).id
  assert.equal(
    await admin.evaluate(
      (password) => Object.values(localStorage).some((value) => value.includes(password)),
      adminPassword,
    ),
    false,
  )

  stage = '记住我未选中后刷新退出'
  await register(member, memberEmail, memberName, oldPassword, false)
  assert.equal(await member.evaluate(() => localStorage.getItem('duckytwister:session')), null)
  await member.reload()
  await waitLogin(member)
  await login(member, memberEmail, oldPassword, true)
  await member.reload()
  await waitChat(member)
  assert.equal(
    await member.evaluate(
      (password) => Object.values(localStorage).some((value) => value.includes(password)),
      oldPassword,
    ),
    false,
  )
  const storedHash = service.db
    .prepare('SELECT password_hash FROM users WHERE name = ?')
    .get(memberName).password_hash
  assert.equal(Buffer.from(storedHash).toString('utf8').includes(oldPassword), false)

  stage = '旧缓存服务地址被丢弃'
  stale = await browser.newPage({ viewport: { width: 900, height: 700 }, locale: 'zh-CN' })
  await stale.goto(url)
  await stale.evaluate(() =>
    localStorage.setItem(
      'duckytwister:session',
      JSON.stringify({
        base: 'http://127.0.0.1:1',
        token: 'invalid-test-session',
        user: { id: 1 },
      }),
    ),
  )
  const staleRequests = []
  stale.on('request', (request) => staleRequests.push(request.url()))
  await stale.reload()
  await waitLogin(stale)
  assert.equal(await stale.evaluate(() => localStorage.getItem('duckytwister:session')), null)
  assert.equal(
    staleRequests.some((request) => request.startsWith('http://127.0.0.1:1/')),
    false,
  )
  await stale.close()
  stale = undefined

  stage = '同一临时库重启并启用管理员'
  await service.close()
  service = createDuckyTwister({ ...options, moderatorIds: [adminId] })
  await service.listen(port)
  await admin.reload()
  await waitChat(admin)
  await button(admin, '设置').click()
  assert.equal(await button(dialog(admin), '广场管理').count(), 1)
  await button(dialog(admin), '关闭').click()

  stage = '撤销其它设备会话'
  await login(second, memberEmail, oldPassword, true)
  await button(member, '设置').click()
  await button(dialog(member), '账号与安全').click()
  const account = dialog(member)
  const devices = account.locator('.device-item')
  await devices.first().waitFor()
  assert.equal(await devices.count(), 2)
  await account.locator('.device-item button').filter({ hasText: '退出' }).click()
  await account.locator('.device-item').nth(1).waitFor({ state: 'detached' })
  assert.equal(await account.locator('.device-item').count(), 1)
  await second.reload()
  await waitLogin(second)
  await button(dialog(member), '关闭').click()

  stage = '找回密码并验证旧密码失效'
  await logout(member)
  await member.locator('[name=username]').fill(memberEmail)
  await member.getByRole('button', { name: /忘记密码/ }).click()
  await member.locator('[name=email]').fill(memberEmail)
  const resetResponse = member.waitForResponse((response) =>
    response.url().endsWith('/api/password/email-code'),
  )
  await button(member, '发送验证码').click()
  const delivery = await resetResponse
  if (delivery.status() !== 202) throw new Error(`找回验证码请求状态异常：${delivery.status()}`)
  try {
    await member.locator('[name=code]').waitFor({ timeout: 8000 })
  } catch {
    const alert = await member.getByRole('alert').count()
    throw new Error(`找回页状态未切换，错误提示数量：${alert}`)
  }
  const resetCode = await deliveredCode(memberEmail)
  assert.equal(typeof resetCode, 'string')
  assert.equal(/^\d{6}$/.test(resetCode), true)
  await member.locator('[name=code]').fill(resetCode)
  await member.locator('[name=password]').fill(newPassword)
  await button(member, '重置密码').click()
  await member.getByText('密码已更新，请使用新密码登录。').waitFor()
  await member.locator('[name=username]').fill(memberEmail)
  await member.locator('[name=password]').fill(oldPassword)
  await button(member, '登录').click()
  await member.getByRole('alert').waitFor()
  await member.locator('[name=password]').fill(newPassword)
  await button(member, '登录').click()
  await waitChat(member)
  await login(second, memberEmail, newPassword, true)

  stage = '提交举报并执行禁言与解除'
  const reportedText = '仅供治理回归的临时消息'
  await post(member, reportedText)
  await bubbles(admin, reportedText).waitFor()
  await bubbles(admin, reportedText).last().click({ button: 'right' })
  await admin.getByRole('menuitem', { name: '举报', exact: true }).click()
  await admin.getByRole('menuitem', { name: '骚扰或辱骂', exact: true }).click()
  await button(admin, '设置').click()
  await button(dialog(admin), '广场管理').click()
  let review = dialog(admin).locator('.governance-review').filter({ hasText: reportedText })
  await review.waitFor()
  await button(review, '禁言').click()
  await button(review, '确认禁言').click()
  await button(dialog(admin).getByRole('group', { name: '管理内容' }), '禁言中').click()
  const mute = dialog(admin).locator('.governance-list article').filter({ hasText: memberName })
  await mute.waitFor()
  await button(mute, '解除禁言').click()
  await button(mute, '确认解除禁言').click()
  await post(member, '解除禁言后可以发言')

  stage = '屏蔽名单支持解除屏蔽'
  await button(dialog(admin), '关闭').click()
  await bubbles(admin, '解除禁言后可以发言').waitFor()
  await bubbles(admin, '解除禁言后可以发言').last().click({ button: 'right' })
  await admin.getByRole('menuitem', { name: '屏蔽', exact: true }).click()
  await admin.getByRole('menuitem', { name: '确认屏蔽', exact: true }).click()
  await button(admin, '设置').click()
  await button(dialog(admin), '屏蔽名单').click()
  const blocked = dialog(admin).locator('.governance-person').filter({ hasText: memberName })
  await blocked.waitFor()
  await button(blocked, '解除屏蔽').click()
  await dialog(admin).getByText('还没有屏蔽任何人').waitFor()
  await bubbles(admin, '解除禁言后可以发言').waitFor()
  await button(dialog(admin), '关闭').click()

  stage = '注销账户后清理关联数据'
  const memberId = service.db.prepare('SELECT id FROM users WHERE name = ?').get(memberName).id
  await button(member, '设置').click()
  await button(dialog(member), '账号与安全').click()
  const memberAccount = dialog(member)
  await button(memberAccount, '查看注销影响并继续').click()
  await memberAccount.locator('#account-delete-password').fill(newPassword)
  await memberAccount.getByRole('checkbox', { name: /我已了解注销影响/ }).check()
  await button(memberAccount, '永久注销账户并退出').click()
  await waitLogin(member)
  for (const table of ['sessions', 'verified_emails', 'avatars', 'members'])
    assert.equal(service.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(memberId).n, 0)
  assert.equal(
    service.db
      .prepare(
        'SELECT COUNT(*) AS n FROM session_devices d LEFT JOIN sessions s ON s.digest = d.session_digest WHERE s.digest IS NULL',
      )
      .get().n,
    0,
  )
  assert.equal(
    service.db
      .prepare('SELECT COUNT(*) AS n FROM user_blocks WHERE user_id = ? OR blocked_id = ?')
      .get(memberId, memberId).n,
    0,
  )
  const deleted = service.db
    .prepare('SELECT deleted, password_hash, salt, gender FROM users WHERE id = ?')
    .get(memberId)
  assert.equal(deleted.deleted, 1)
  assert.equal(deleted.password_hash.length, 0)
  assert.equal(deleted.salt.length, 0)
  assert.equal(deleted.gender, null)
  await second.reload()
  await waitLogin(second)

  console.log(`✓ ${engineName}: 记住我、缓存隔离、找回密码、设备撤销、屏蔽、举报禁言与注销清理`)
} catch (error) {
  console.error(`失败阶段：${stage}`)
  throw error
} finally {
  await stale?.close().catch(() => {})
  await admin?.close().catch(() => {})
  await member?.close().catch(() => {})
  await second?.close().catch(() => {})
  await browser?.close().catch(() => {})
  await service?.close().catch(() => {})
  if (resolve(dataDir, '..') === output && dataDir.includes('accounts-test-'))
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
}
