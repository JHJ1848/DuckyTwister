import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createDuckyTwister } from '../server/app.js'
import { engine, button } from './engines.mjs'
import { previewWeb } from '../ops/preview.mjs'

const mobileEngine = process.argv[2] || 'chromium'
const out = resolve('output/playwright')
await mkdir(out, { recursive: true })
const dataDir = await mkdtemp(join(out, 'room-test-'))
const key = randomUUID()
const source = resolve('assets/coast.png')
const report = { mobileEngine, originalBytes: (await stat(source)).size }
const failures = []
const delivered = new Map()
const config = {
  dataDir,
  webDir: previewWeb(process.env.DUCKYTWISTER_TEST_WEB),
  mailer: { send: async ({ email, code }) => delivered.set(email, code) },
}
let service = createDuckyTwister(config)
let desktop, mobile, alice, bob
let url = await service.listen(0)
const port = Number(new URL(url).port)
const log = (s) => console.log('✓', s)
const generic = (page, name) => page.getByText(name, { exact: true }).first()
const bubble = (page, text) => page.locator('.bubble').filter({ hasText: text }).last()
const dialog = (page) => page.locator('dialog[open]').last()
const input = (page) => page.getByRole('textbox', { name: '消息内容' })
function check(page) {
  page.setDefaultTimeout(7300)
  page.on('pageerror', (error) => failures.push(error.message))
}

async function register(page, name, register = true) {
  await page.addInitScript(() => localStorage.setItem('ducky:skip-guide', '1'))
  await page.goto(url + '?preview=list')
  await page.locator('.login').waitFor()
  assert.equal(await page.locator('.shell').count(), 0)
  const email = (name.startsWith('岸边') ? 'alice' : 'bob') + '@example.org'
  if (register) {
    await button(page, '注册账号').click()
    const consent = page.locator('[name=consent]')
    await consent.waitFor()
    assert.equal(await consent.isChecked(), false)
    await consent.check()
    await page.locator('[name=email]').fill(email)
    await button(page, '获取验证码').click()
    const cooldown = page.getByRole('button', { name: /^\d+ 秒后重发$/ })
    await cooldown.waitFor()
    assert(await cooldown.isDisabled())
    await page.locator('[name=code]').fill(delivered.get(email))
    await page.locator('[name=password]').fill(key)
    await button(page, '下一步').click()
    await page.locator('[name=username]').fill(name)
    await button(page, '注册并进入广场').click()
    assert.equal(await page.locator('.shell').count(), 0)
    await page.getByLabel('不愿透露', { exact: true }).check()
    await button(page, '选择头像').click()
    assert.equal(await page.locator('.picker button').count(), 36)
    await button(page, '头像 · ' + (name.startsWith('岸边') ? '泡泡鸭' : '耳机熊猫')).click()
  } else {
    await page.locator('[name=username]').fill(email)
    await page.locator('[name=password]').fill(key)
  }
  await button(page, register ? '注册并进入广场' : '登录').click()
  await input(page).waitFor()
}
async function menu(page, text, action, touch = false) {
  const item = bubble(page, text)
  if (touch) {
    await item.scrollIntoViewIfNeeded()
    const box = await item.boundingBox()
    if (mobileEngine === 'chromium') {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: box.x + 6, y: box.y + 6 }],
      })
      await page.getByRole('menu').waitFor()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await cdp.detach()
    } else {
      await item.dispatchEvent('pointerdown', {
        pointerId: 1,
        pointerType: 'touch',
        isPrimary: true,
        clientX: box.x + 5,
        clientY: box.y + 5,
      })
      await page.getByRole('menu').waitFor()
      await item.dispatchEvent('pointerup', { pointerId: 1, pointerType: 'touch', isPrimary: true })
    }
  } else await item.click({ button: 'right' })
  const popup = page.getByRole('menu')
  await popup.waitFor()
  const b = await popup.boundingBox(),
    view = page.viewportSize()
  assert(b.x >= 0 && b.y >= 0 && b.x + b.width <= view.width + 1 && b.y + b.height <= view.height + 1)
  assert.equal(await page.locator('dialog[open]').count(), 0)
  if (action) await popup.getByRole('menuitem', { name: action, exact: true }).click()
}
async function post(page, text, enter = false) {
  await input(page).fill(text)
  if (enter) await input(page).press('Enter')
  else await button(page, '发送').click()
  await page.locator('[data-message] .bubble').filter({ hasText: text }).last().waitFor()
}
async function attach(page) {
  const chooser = page.waitForEvent('filechooser')
  await button(page, '发送图片').click()
  await (await chooser).setFiles(source)
  await page.locator('.attachment img').waitFor()
}
async function clean(page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.deepEqual(
    await page.evaluate(() => {
      const invalid = []
      for (const el of document.querySelectorAll(
        'main,.scroll,.composer,.conversation,.roster,.social-rail,.panel-body,.login,.dialog-inner',
      )) {
        // The draggable divider intentionally straddles the sidebar edge.
        const grip = el.querySelector(':scope > .rail-resize')
        const overhang = grip
          ? Math.max(0, Math.ceil(grip.getBoundingClientRect().right - el.getBoundingClientRect().right))
          : 0
        if (
          el.clientWidth &&
          (el.scrollWidth > el.clientWidth + overhang + 1 || el.getBoundingClientRect().right > innerWidth + 1)
        )
          invalid.push(el.className)
      }
      const input = document.querySelector('.compose-row textarea')?.getBoundingClientRect()
      if (input?.bottom > innerHeight) invalid.push('keyboard')
      return invalid
    }),
    [],
  )
}
try {
  desktop = await engine('chromium').launch()
  mobile = mobileEngine === 'chromium' ? desktop : await engine(mobileEngine).launch()
  alice = await desktop.newPage({ viewport: { width: 1240, height: 820 }, locale: 'zh-CN' })
  bob = await mobile.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  })
  check(alice)
  check(bob)
  // Count actual synthesized sound sources, without changing system volume.
  await alice.addInitScript(() => {
    const normalFetch = window.fetch.bind(window)
    window.fetch = async (input, options) => {
      const response = await normalFetch(input, options)
      if (
        window.dropReceipt &&
        response.ok &&
        options?.body instanceof FormData &&
        options.body.get('text') === window.dropReceipt.text
      ) {
        await response.arrayBuffer()
        window.dropReceipt.http++
        throw new TypeError('Simulated response loss after successful commit')
      }
      if (window.dropReceipt && String(input).includes('messages?clientId=')) window.dropReceipt.probes++
      return response
    }
    const Socket = window.WebSocket
    window.WebSocket = class extends Socket {
      send(data) {
        const frame = JSON.parse(data)
        if (frame.type === 'auth' && sessionStorage.getItem('legacyServer')) delete frame.textV1
        if (frame.type === 'post') {
          window.textPosts = (window.textPosts || 0) + 1
          if (window.deferPost) {
            window.releasePost = () => super.send(data)
            return
          }
        }
        super.send(JSON.stringify(frame))
      }
      constructor(...args) {
        super(...args)
        this.addEventListener('message', (event) => {
          if (window.dropReceipt?.echo && JSON.parse(event.data).message?.text === window.dropReceipt.text) {
            window.dropReceipt.suppressed++
            event.stopImmediatePropagation()
          }
        })
      }
    }
    window.cues = []
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (...args) {
      window.cues.push(this.frequency.value)
      return start.apply(this, args)
    }
  })
  await Promise.all([register(alice, '岸边试验员'), register(bob, '小岛试验员')])
  for (const p of [alice, bob]) {
    await p.locator('.presence').filter({ hasText: '2 人在线' }).waitFor()
    assert.equal(await p.locator('.room-sidebar,.create-room,.message,.date,.messages .empty').count(), 0)
    await clean(p)
  }
  await button(bob, '在线成员').click()
  await dialog(bob).locator('.member-list').getByText('岸边试验员').waitFor()
  await button(dialog(bob), '关闭').click()
  log('预览链接不能绕过登录、邮箱验证、性别必选、36 款头像、空白广场与真实名单')
  await button(alice, '个人资料').click()
  await dialog(alice).locator('input[type=file]').setInputFiles(source)
  await dialog(alice).locator('canvas').waitFor()
  await dialog(alice).locator('[type=range]').press('ArrowRight')
  await button(dialog(alice), '使用此头像').click()
  await button(dialog(alice), '保存').click()
  await alice.locator('.my-profile img[src^="blob:"]').waitFor()
  await input(alice).fill('正在写')
  await bob.locator('.typing-people').filter({ hasText: '输入中' }).locator('img').waitFor()
  await post(alice, '只在本轮测试数据中，周六去看海 🌊', true)
  await bubble(bob, '周六去看海').waitFor()
  await bob.locator('.message-face img[src^="blob:"]').waitFor()
  await alice.waitForFunction(() => document.querySelector('textarea').value === '')
  const sentCount = await alice.evaluate(() => window.cues.length)
  assert(sentCount >= 2)
  await post(bob, '好，上午见。')
  await bubble(alice, '上午见').waitFor()
  assert.equal(await alice.evaluate(() => window.cues.length), sentCount + 3)
  assert.equal(await alice.locator('.message').count(), 2)
  await menu(alice, '上午见')
  assert.equal(await alice.getByRole('menuitem', { name: '撤回' }).count(), 0)
  await input(alice).click()
  assert.equal(await alice.getByRole('menu').count(), 0)
  await menu(alice, '上午见', '回复')
  await alice.locator('.quote-draft').waitFor()
  await post(alice, '记得带上你的相机')
  await bob.locator('.quoted').filter({ hasText: '上午见' }).click()
  await bob.locator('.highlight').waitFor()
  await menu(alice, '上午见', '收藏')
  await menu(alice, '上午见', '回复')
  await alice.locator('.quote-draft').waitFor()
  await menu(bob, '上午见', '撤回', true)
  await alice.locator('.quoted').getByText('消息已撤回').waitFor()
  await alice.locator('.quote-draft').waitFor({ state: 'detached' })
  assert(!(await alice.locator('body').innerText()).includes('上午见'))
  await button(alice, '我的收藏').click()
  await generic(alice, '还没有收藏').waitFor()
  await button(dialog(alice), '关闭').click()
  log('自定义头像跨端、输入提示、右键就地菜单、长按撤回、引用和收藏去除原文')
  const links =
    '看看（https://example.org/a_(b)），还有 ' + url + '/api/health。 javascript:alert(1) file:///invalid'
  await post(bob, links)
  const anchors = bubble(alice, '看看').locator('a')
  await anchors.nth(1).waitFor()
  assert.equal(await anchors.count(), 2)
  assert.equal(await anchors.first().getAttribute('href'), 'https://example.org/a_(b)')
  assert.equal(await anchors.first().getAttribute('rel'), 'noopener noreferrer')
  await input(alice).fill('未发送的草稿')
  const [opened] = await Promise.all([alice.waitForEvent('popup', { timeout: 5000 }), anchors.nth(1).click()])
  await opened.waitForLoadState()
  assert.equal(opened.url(), url + '/api/health')
  await opened.close()
  assert.equal(await input(alice).inputValue(), '未发送的草稿')
  await input(alice).fill('')
  log('多链接与中文标点正确识别，系统协议不变成链接，打开网页时保留草稿')
  const sizes = []
  bob.on('response', (res) => {
    if (res.url().includes('/image?size='))
      sizes.push([res.url().split('=').pop(), Number(res.headers()['content-length'])])
  })
  const sent = alice.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/messages'))
  await attach(alice)
  await post(alice, '海边车站')
  const raw = await sent
  await (await raw.response()).finished()
  report.standardUploadBytes =
    Number(await raw.headerValue('content-length')) || (await raw.sizes()).requestBodySize
  const received = bob.locator('.chat-photo img').first()
  await received.waitFor()
  await received.evaluate((img) => img.decode())
  assert.deepEqual(
    sizes.map((x) => x[0]),
    ['thumb'],
  )
  report.thumbnailBytes = sizes[0][1]
  assert(report.thumbnailBytes < 65000)
  await button(bob, '查看大图').click()
  const large = bob.locator('.lightbox .resource-photo-stage img, .lightbox .chat-photo img')
  await large.waitFor()
  await large.evaluate((img) => img.decode())
  assert.deepEqual(
    sizes.map((x) => x[0]),
    ['thumb', 'full'],
  )
  report.fullBytes = sizes[1][1]
  assert(report.fullBytes > report.thumbnailBytes && report.fullBytes < report.originalBytes)
  assert.equal(await large.evaluate((img) => img.naturalWidth), 1600)
  await button(dialog(bob), '关闭').click()
  await clean(alice)
  await clean(bob)
  log('实际上传、接收端先仅请求缩略图，点击后才取 1600px 大图')
  await button(alice, '设置').click()
  await dialog(alice).getByRole('switch', { name: '省流量' }).click()
  await button(dialog(alice), '关闭').click()
  await attach(alice)
  await alice.locator('.attachment').filter({ hasText: '960 × 480' }).waitFor()
  const compactSent = alice.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/messages'))
  await button(alice, '发送').click()
  await bob.locator('.chat-photo img').nth(1).waitFor()
  const compactRequest = await compactSent
  await (await compactRequest.response()).finished()
  report.compactUploadBytes =
    Number(await compactRequest.headerValue('content-length')) || (await compactRequest.sizes()).requestBodySize
  const rows = service.db
    .prepare(
      'SELECT width,height,length(images.thumb) AS thumbBytes,length(images.full) AS fullBytes FROM images JOIN messages ON messages.id=images.message_id ORDER BY message_id',
    )
    .all()
  assert.deepEqual(
    rows.map((x) => x.width),
    [1600, 960],
  )
  report.imageSizes = rows
  await button(alice, '相册').click()
  await dialog(alice).locator('.chat-photo img').nth(1).waitFor()
  await button(dialog(alice), '关闭').click()
  await button(alice, '搜索消息').click()
  await dialog(alice).locator('.search-toolbar input').fill('海边车站')
  await dialog(alice).locator('.search-snippet').filter({ hasText: '[图片] 海边车站' }).click()
  await alice.locator('.highlight').filter({ hasText: '海边车站' }).waitFor()

  await menu(alice, '海边车站', '收藏')
  await button(alice, '我的收藏').click()
  await dialog(alice).getByText('[图片] 海边车站').waitFor()
  await button(dialog(alice), '关闭').click()
  await button(bob, '查看大图').first().click()
  await large.waitFor()
  await menu(alice, '海边车站', '撤回')
  await bob.locator('.lightbox').waitFor({ state: 'detached' })
  await alice.locator('.recalled').nth(1).waitFor()
  await button(alice, '搜索消息').click()
  await dialog(alice).locator('.search-toolbar input').fill('海边车站')
  await dialog(alice).getByText('没有找到相关消息').waitFor()
  await button(dialog(alice), '关闭').click()
  await button(alice, '设置').click()
  for (const label of ['操作音效', '消息提示音']) {
    const toggle = dialog(alice).getByRole('switch', { name: label })
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  }
  await button(dialog(alice), '关闭').click()
  log('缩略图/大图与省流量、收藏、相册、撤回关闭跨端大图与移除搜索结果')
  const silent = await alice.evaluate(() => window.cues.length)
  await post(bob, '关闭提示音')
  await bubble(alice, '关闭提示音').waitFor()
  const long = '很长的中文消息与不间断网址 ' + 'https://example.org/' + 'A'.repeat(420) + '\n下一行'
  await post(alice, long)
  await bubble(bob, '很长的中文').waitFor()
  await bob.setViewportSize({ width: 320, height: 510 })
  await input(bob).focus()
  await clean(bob)
  await bob.setViewportSize({ width: 320, height: 290 })
  await clean(bob)
  assert.equal(await alice.evaluate(() => window.cues.length), silent)
  log('Web Audio 发送与接收提示、主动静音、生效后的新消息不再触发音效')
  await bob.setViewportSize({ width: 390, height: 844 })
  await alice.setViewportSize({ width: 820, height: 610 })
  await clean(alice)
  await alice.setViewportSize({ width: 1240, height: 820 })
  log('长文本、320px 窄屏、820px 双栏不溢出')
  await alice.evaluate(() => {
    window.deferPost = true
  })
  await input(alice).fill('延迟回执一')
  await input(alice).press('Enter')
  await alice.locator('.outgoing').filter({ hasText: '延迟回执一' }).waitFor()
  assert.equal(await input(alice).inputValue(), '')
  assert.equal(await input(alice).isEditable(), true)
  assert.equal(await alice.locator('.composer .spinner').count(), 0)
  await input(alice).fill('延迟回执二')
  await button(alice, '发送').click()
  await input(alice).fill('第三条仍在输入')
  assert.equal(await alice.locator('.outgoing').count(), 2)
  await alice.evaluate(() => {
    window.deferPost = false
    window.releasePost()
  })
  await bubble(bob, '延迟回执二').waitFor()
  await alice.locator('.outgoing').first().waitFor({ state: 'detached' })
  assert.equal(await input(alice).inputValue(), '第三条仍在输入')
  assert.deepEqual(await bob.locator('.bubble').filter({ hasText: '延迟回执' }).allTextContents(), [
    '延迟回执一',
    '延迟回执二',
  ])
  log('WebSocket 延迟回执期间连续发送，输入不锁定，顺序和后续草稿保留')
  await service.close()
  await alice.locator('.connection').waitFor()
  await input(alice).fill('断线保留，请稍后重试')
  await button(alice, '发送').click()
  await alice.locator('.post-error').waitFor()
  assert.equal(await input(alice).inputValue(), '')
  assert.equal(await alice.locator('.outgoing .bubble').textContent(), '断线保留，请稍后重试')
  service = createDuckyTwister(config)
  await service.listen(port)
  // Either client's automatic retry can finish before a manual-retry click is dispatched.
  // Verify the actual connection state instead of requiring a transient button to stay visible.
  await Promise.all(
    [alice, bob].map((page) => page.locator('.connection').waitFor({ state: 'hidden', timeout: 16000 })),
  )
  await alice.locator('.presence').filter({ hasText: '2 人在线' }).waitFor({ timeout: 10000 })
  await button(alice, '重新发送').click()
  await bubble(bob, '断线保留').waitFor()
  assert.equal(await bob.locator('.bubble').filter({ hasText: '断线保留' }).count(), 1)
  await alice.reload()
  await alice.locator('.chat-heading h2').filter({ hasText: '广场' }).waitFor()
  await bubble(alice, '断线保留').waitFor()
  assert.equal(await alice.locator('.chat-photo').count(), 1)
  log('停服、失败保留、原库重启、两端重连、重发只入库一次、刷新恢复')

  assert.equal(await alice.locator('.recalled').count(), 2)
  assert(!(await alice.locator('body').innerText()).includes('上午见'))
  await button(alice, '设置').click()
  for (const label of ['操作音效', '消息提示音'])
    assert.equal(await dialog(alice).getByRole('switch', { name: label }).getAttribute('aria-checked'), 'false')
  await button(dialog(alice), '退出登录').click()
  await button(dialog(alice), '退出登录').click()
  await alice.locator('.login').waitFor()
  await bob.locator('.presence').filter({ hasText: '1 人在线' }).waitFor()
  await register(alice, '岸边试验员', false)
  await bubble(alice, '断线保留').waitFor()
  log('刷新后原文不可见、音效偏好保留、退出与邮箱登录')
  // Simulate a pre-verification account in this disposable DB, with its existing login.
  await button(alice, '设置').click()
  await button(dialog(alice), '退出登录').click()
  await button(dialog(alice), '退出登录').click()
  await alice.locator('.login').waitFor()
  const legacy = service.db.prepare('SELECT id FROM users WHERE name=?').get('岸边试验员').id
  service.db.prepare('DELETE FROM verified_emails WHERE user_id=?').run(legacy)
  service.db.prepare('UPDATE users SET gender=NULL WHERE id=?').run(legacy)
  await alice.locator('[name=username]').fill('岸边试验员')
  await alice.locator('[name=password]').fill(key)
  await button(alice, '登录').click()
  await generic(alice, '绑定邮箱').waitFor()
  await alice.reload()
  await generic(alice, '绑定邮箱').waitFor()
  assert.equal(await alice.locator('.shell').count(), 0)
  const email = 'legacy@example.org'
  await alice.locator('[name=email]').fill(email)
  await button(alice, '获取验证码').click()
  await alice.locator('[name=code]').waitFor()
  await alice.locator('[name=code]').fill(delivered.get(email))
  await button(alice, '下一步').click()
  await alice.getByLabel('女', { exact: true }).check()
  await button(alice, '保存并进入广场').click()
  await bubble(alice, '断线保留').waitFor()
  log('旧账号补齐邮箱和性别，未完成时刷新仍不可绕过，补齐后可继续读取历史')
  await input(alice).fill('重启前的草稿')
  await alice.evaluate(() => sessionStorage.setItem('legacyServer', '1'))
  await alice.reload()
  await input(alice).waitFor()
  assert.equal(await input(alice).inputValue(), '重启前的草稿')
  await attach(alice)
  await alice.reload()
  await alice.locator('.send-status').filter({ hasText: '附件或回复未保留' }).waitFor()
  assert.equal(await button(alice, '发送').isDisabled(), true)
  await button(alice, '仅保留文字').click()
  assert.equal(await input(alice).inputValue(), '重启前的草稿')
  await input(alice).fill('')
  for (const echo of [false, true]) {
    const text = echo ? '回执和推送都被丢弃' : '只丢弃发送回执'
    await alice.evaluate(
      (loss) => {
        window.dropReceipt = loss
      },
      { text, echo, http: 0, probes: 0, suppressed: 0 },
    )
    await post(alice, text)
    await bubble(bob, text).waitFor()
    await alice.waitForFunction(
      () => window.dropReceipt.http === 1 && document.querySelector('textarea').value === '',
    )
    if (echo)
      await alice.waitForFunction(() => window.dropReceipt.suppressed === 1 && window.dropReceipt.probes >= 1)
    assert.equal(await alice.locator('.post-error').count(), 0)
    assert.equal(await bubble(alice, text).count(), 1)
    assert.equal(service.db.prepare('SELECT COUNT(*) n FROM messages WHERE text = ?').get(text).n, 1)
    await alice.evaluate(() => {
      delete window.dropReceipt
    })
  }
  await alice.reload()
  await bubble(alice, '回执和推送都被丢弃').waitFor()
  assert.equal(await input(alice).inputValue(), '')
  log('文字草稿重启、附件缺失禁止误发、HTTP 确认丢失及与推送同时丢失均仅入库一次')
  const anchor = await alice.evaluate(() => {
    const list = document.querySelector('.scroll')
    list.scrollTop = Math.round((list.scrollHeight - list.clientHeight) / 3)
    list.dispatchEvent(new Event('scroll'))
    const top = list.getBoundingClientRect().top
    const first = Array.from(list.querySelectorAll('[data-message]')).find(
      (node) => node.getBoundingClientRect().bottom > top + 1,
    )
    return { id: first.dataset.message, offset: first.getBoundingClientRect().top - top }
  })
  await alice.context().setOffline(true)
  await alice.locator('.connection').waitFor()
  await post(bob, '离线时新增的消息')
  await alice.context().setOffline(false)
  await alice.locator('.presence').filter({ hasText: '2 人在线' }).waitFor()
  await bubble(alice, '离线时新增的消息').waitFor()
  await alice.waitForFunction(({ id, offset }) => {
    const node = document.querySelector('[data-message="' + id + '"]')
    const top = document.querySelector('.scroll').getBoundingClientRect().top
    return node && Math.abs(node.getBoundingClientRect().top - top - offset) < 3
  }, anchor)
  log('断线补齐新消息后保留阅读位置')
  assert.deepEqual(failures, [])
  const result = JSON.stringify(report, null, 2)
  console.log(result)
  await writeFile(join(out, 'transport-' + mobileEngine + '.json'), result + '\n')
} catch (error) {
  console.error(failures)
  for (const [who, page] of Object.entries({ alice, bob }))
    if (page && !page.isClosed()) {
      console.error(who, (await page.locator('body').innerText()).slice(-440))
      await page.screenshot({ path: join(out, 'failure-' + who + '.png') }).catch(() => {})
    }
  throw error
} finally {
  await desktop?.close()
  if (mobile !== desktop) await mobile?.close()
  await service.close().catch(() => {})
  if (resolve(dataDir, '..') === out && dataDir.includes('room-test-'))
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
}
