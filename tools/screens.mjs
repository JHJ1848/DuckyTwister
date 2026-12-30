// Browser captures of an actual, isolated loopback service. No changes to the user's DB.
import { engine, button } from '../tests/engines.mjs'
import { previewWeb } from '../ops/preview.mjs'
import { createDuckyTwister } from '../server/app.js'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { resolve, join } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const name = process.argv[2] || 'chromium'
const browser = await engine(name).launch()
const out = resolve('output/screens04')
await mkdir(out, { recursive: true })
const dir = await mkdtemp(join(out, 'capture-'))
const sent = new Map()
const service = createDuckyTwister({
  dataDir: dir,
  webDir: previewWeb(process.env.DUCKYTWISTER_TEST_WEB),
  mailer: {
    async send({ email, code }) {
      sent.set(email, code)
    },
  },
})
const base = await service.listen(0)
const passwordForUsers = randomUUID()
const failures = []
const sockets = []
async function call(path, token, body) {
  const headers = {}
  if (token) headers.authorization = 'Bearer ' + token
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  const reply = await fetch(base + '/api' + path, { method: body ? 'POST' : 'GET', headers, body })
  assert(reply.ok, path + ' ' + reply.status)
  return reply.json()
}
async function register(name, avatar) {
  const email = 'portrait' + avatar + '@example.org'
  await call('/registration/email-code', '', { email })
  const { token, user } = await call('/register', '', {
    name,
    avatar,
    gender: 'private',
    email,
    code: sent.get(email),
    password: passwordForUsers,
  })
  return { base, token, user }
}
async function open(width, height, theme, session) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: process.env.DUCKYTWISTER_LOW_DPI ? 1 : 2,
    isMobile: width < 760,
    hasTouch: width < 760,
    locale: 'zh-CN',
  })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => failures.push(e.message))
  if (session)
    await page.addInitScript((s) => localStorage.setItem('duckytwister:session', JSON.stringify(s)), session)
  await page.goto(base + '/?theme=' + theme + (width >= 760 ? '&native=windows' : ''))
  await page.locator(session ? '.compose-row' : '.login').waitFor()
  return page
}
async function shot(page, title) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map((i) => i.decode()))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  const errors = await page.evaluate(() => {
    const issues = []
    for (const el of document.querySelectorAll(
      'main,.roster,.people,.timeline,.scroll,.composer-wrap,.login,.conversation,.compose-row,.login-card,form,.panel-body,.message-menu,.picker',
    )) {
      if (el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        issues.push(el.className + ' horizontal overflow')
    }
    const box = document.querySelector('textarea')?.getBoundingClientRect()
    if (box && (box.bottom > innerHeight || box.width < 85)) issues.push('input bounds')
    if (document.querySelector('input[hidden]')?.offsetWidth) issues.push('native picker visible')
    for (const avatar of document.querySelectorAll('.picker img,.avatar')) {
      const { width, height } = avatar.getBoundingClientRect()
      if (width && Math.abs(width - height) > 1) issues.push('non-square avatar')
    }
    return issues
  })
  await page.screenshot({ path: join(out, name + '-' + title + '.png'), animations: 'disabled' })
  console.log(name, title, errors.length ? errors : 'ok')
  assert.deepEqual(errors, [])
}
try {
  const me = await register('白桃气泡', 12)
  const room = (await call('/rooms', me.token)).rooms[0]
  for (const [width, height, label] of [
    [820, 512, 'desktop'],
    [393, 852, 'phone'],
  ]) {
    const page = await open(width, height, 'light')
    await shot(page, label + '-login')
    if (width >= 760) {
      assert.equal(await page.locator('.window-controls button').count(), 3)
      await page.setViewportSize({ width: 720, height: 460 })
      await shot(page, 'desktop-compact-login')
      await page.setViewportSize({ width: 840, height: 568 })
      await page.getByRole('button', { name: /忘记密码/ }).click()
      await shot(page, 'desktop-recover')
      await button(page, '返回登录').click()
      await page.setViewportSize({ width: 900, height: 680 })
    }
    await button(page, '注册账号').click()
    await page.locator('.local-notice').waitFor()
    await shot(page, label + '-register')
    await page.locator('[name=email]').fill(label + '@example.org')
    await button(page, '获取验证码').click()
    await page.locator('[name=code]').waitFor()
    await shot(page, label + '-verify')
    await page.locator('[name=code]').fill(sent.get(label + '@example.org'))
    await page.locator('[name=password]').fill(passwordForUsers)
    await button(page, '下一步').click()
    await page.getByLabel('不愿透露', { exact: true }).check()
    await page.locator('[name=username]').fill('轻风')
    await page.locator('h2').click()
    await shot(page, label + '-profile')
    await button(page, '换个头像').click()
    await shot(page, label + '-picker')
    await page.close()
    const blank = await open(width >= 760 ? 1120 : width, width >= 760 ? 744 : height, 'light', me)
    await blank
      .locator('.presence')
      .getByText('1 人在线')
      .or(blank.locator('.presence').filter({ hasText: '1 人在线' }))
      .first()
      .waitFor()
    if (label === 'desktop') await blank.locator('.member-list b').first().waitFor()
    await blank.locator('.messages .loading').waitFor({ state: 'detached' })
    assert.equal(await blank.locator('.messages').innerText(), '')
    await shot(blank, label + '-empty')
    await blank.close()
    const night = await open(width >= 760 ? 1120 : width, width >= 760 ? 744 : height, 'dark', me)
    await night.locator('.presence').filter({ hasText: '1 人在线' }).waitFor()
    await night.locator('.messages .loading').waitFor({ state: 'detached' })
    await shot(night, label + '-empty-dark')
    await night.close()
  }
  const others = []
  for (const [label, avatar] of [
    ['小满', 0],
    ['南风', 16],
    ['阿野', 1],
    ['咕噜', 13],
  ]) {
    const session = await register(label, avatar)
    others.push(session)
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/ws')
    sockets.push(socket)
    await once(socket, 'open')
    socket.send(JSON.stringify({ type: 'auth', token: session.token }))
    const [frame] = await once(socket, 'message')
    assert.equal(JSON.parse(frame.data).type, 'ready')
  }
  async function post(from, text, photo = false) {
    const form = new FormData()
    form.set('clientId', randomUUID())
    form.set('text', text)
    if (photo)
      form.set(
        'image',
        new Blob([await readFile('public/art/coast.webp')], { type: 'image/webp' }),
        'coast.webp',
      )
    if (text.startsWith('@' + me.user.name))
      form.set('mentions', JSON.stringify([{ userId: me.user.id, start: 0, end: me.user.name.length + 1 }]))
    return call('/rooms/' + room.id + '/messages', from.token, form)
  }
  await post(others[1], '周六去看海吗？我找到了一条沿海的小火车线路。', true)
  await post(me, '好啊，我带相机 📷')
  await post(others[3], '@白桃气泡 我带冰咖啡，几点出发？')
  await post(me, '九点，车站见！')
  for (const [width, height, theme, title] of [
    [1120, 744, 'light', 'desktop'],
    [1120, 744, 'dark', 'desktop-dark'],
    [393, 852, 'light', 'phone'],
    [393, 852, 'dark', 'phone-dark'],
    [320, 568, 'light', 'compact'],
    [820, 610, 'light', 'tablet'],
  ]) {
    const page = await open(width, height, theme, me)
    await page.locator('.presence').filter({ hasText: '5 人在线' }).waitFor()
    if (width > 759) await page.locator('.member-list b').nth(4).waitFor()
    await page.locator('.chat-photo img').first().waitFor()
    await shot(page, title)
    if (title.startsWith('desktop') || title.startsWith('phone')) {
      await page.locator('.mine .bubble').last().click({ button: 'right' })
      await page.locator('.message-menu').waitFor()
      await shot(page, title + '-menu')
      await page.keyboard.press('Escape')
      await page.locator('.message:not(.mine) .bubble').last().click({ button: 'right' })
      await page.getByRole('menuitem', { name: '举报' }).click()
      await shot(page, title + '-report')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await button(page, '设置').click()
      await page.locator('dialog[open]').waitFor()
      await shot(page, title + '-settings')
      await button(page, '账号与安全').click()
      await page.getByText('当前设备', { exact: true }).first().waitFor()
      await shot(page, title + '-account')
    }
    await page.close()
  }
  assert.deepEqual(failures, [])
} finally {
  await browser.close()
  sockets.forEach((s) => s.close())
  await service.close()
  if (resolve(dir, '..') === out && dir.startsWith(join(out, 'capture-')))
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
