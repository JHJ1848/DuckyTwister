import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createDuckyTwister } from '../server/app.js'
import { engine, button } from './engines.mjs'

const mobileEngine = process.argv[2] || 'chromium'
const out = resolve('output/playwright')
await mkdir(out, { recursive: true })
const dataDir = await mkdtemp(join(out, 'room-test-'))
const key = randomUUID()
const source = resolve('assets/coast.png')
const report = { mobileEngine, originalBytes: (await stat(source)).size }
const failures = []
let service = createDuckyTwister({ dataDir })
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
  await page.goto(url)
  if (register) await button(page, '注册账号').click()
  await page.locator('[name=username]').fill(name)
  await page.locator('[name=password]').fill(key)
  await button(page, register ? '注册并进入' : '登录').click()
  await page.locator('.shell').waitFor()
}
async function post(page, text, enter = false) {
  await input(page).fill(text)
  if (enter) await input(page).press('Enter')
  else await button(page, '发送').click()
  await bubble(page, text).waitFor()
}
async function create(page, name) {
  await page.locator('.create-room').click()
  await dialog(page).getByPlaceholder('给房间起个名字').fill(name)
  await button(page, '封面3').click()
  await button(page, '创建').click()
  await page
    .locator('.chat-heading h2')
    .getByText(name, { exact: true })
    .or(page.locator('.chat-heading h2').filter({ hasText: name }))
    .first()
    .waitFor()
}
async function attach(page) {
  const chooser = page.waitForEvent('filechooser')
  await button(page, '发送图片').click()
  await (await chooser).setFiles(source)
  await page.locator('.attachment img').waitFor()
}
async function readCode(page) {
  await button(page, '邀请成员').first().click()
  const code = (await dialog(page).locator('.invite code').innerText()).replaceAll(' ', '')
  await button(dialog(page), '关闭').click()
  assert.equal(code.length, 12)
  return code
}
async function joinRoom(page, code) {
  await page.locator('.create-room').click()
  await button(dialog(page), '加入房间').click()
  await dialog(page).getByPlaceholder('输入 12 位邀请码').fill(code)
  await button(dialog(page), '加入').click()
  await input(page).waitFor()
}
async function clean(page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.deepEqual(
    await page.evaluate(() => {
      const invalid = []
      for (const el of document.querySelectorAll(
        'main,.scroll,.composer,.conversation,.room-sidebar,.panel-body,.login,.dialog-inner',
      )) {
        if (
          el.clientWidth &&
          (el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1)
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
  if (process.env.DUCKYTWISTER_TRACE)
    bob.on('response', (r) => {
      if (r.url().endsWith('/read')) console.log('read', r.status(), r.request().postData())
    })
  await Promise.all([register(alice, '岸边试验员'), register(bob, '小岛试验员')])
  const name = '图文联调'
  await create(alice, name)
  const code = await readCode(alice)
  await joinRoom(bob, code)
  await alice.locator('.presence').filter({ hasText: '2 人在线' }).waitFor()
  assert.equal(await bob.locator('.message').count(), 0)
  log('独立账号注册、创建、邀请码加入、双端在线状态')
  await input(alice).fill('正在写')
  await bob.locator('.presence').filter({ hasText: '正在输入' }).waitFor()
  await post(alice, '只在本轮测试数据中，周六去看海 🌊', true)
  await bubble(bob, '周六去看海').waitFor()
  await post(bob, '好，上午见。')
  await bubble(alice, '上午见').waitFor()
  assert.equal(await alice.locator('.message').count(), 2)
  await bubble(alice, '上午见').hover()
  await button(alice.locator('article').last(), '回复').click()
  await alice.locator('.quote-draft').waitFor()
  await post(alice, '记得带上你的相机')
  await bob.locator('.quoted').filter({ hasText: '上午见' }).waitFor()
  await bob.locator('.quoted').click()
  await bob.locator('.highlight').waitFor()
  log('正在输入、双向文字、回复定位、回执去重')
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
  const large = bob.locator('.lightbox .chat-photo img')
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
  await button(alice, '房间相册').click()
  await dialog(alice).locator('.chat-photo img').nth(1).waitFor()
  await button(dialog(alice), '关闭').click()
  await button(alice, '搜索消息').click()
  await dialog(alice).locator('input').fill('海边车站')
  await dialog(alice).getByText('[图片] 海边车站').click()
  await alice.locator('.highlight').filter({ hasText: '海边车站' }).waitFor()
  await bubble(alice, '海边车站').hover()
  await button(alice.locator('article').filter({ hasText: '海边车站' }), '收藏').click()
  await button(alice, '我的收藏').click()
  await dialog(alice).getByText('[图片] 海边车站').waitFor()
  await button(dialog(alice), '关闭').click()
  log('省流量压缩、相册、搜索定位、收藏')
  await bob.waitForFunction(() => !document.querySelector('.room .badge'))
  if (process.env.DUCKYTWISTER_TRACE)
    console.log(
      await bob.evaluate(() => {
        const n = document.querySelector('.scroll')
        return {
          hidden: document.hidden,
          offset: n.scrollTop,
          scrollHeight: n.scrollHeight,
          height: n.clientHeight,
          btn: !!document.querySelector('.to-bottom'),
        }
      }),
      service.db.prepare('SELECT room_id,user_id,last_read_id FROM members').all(),
    )
  await button(bob, '返回聊天室').click()
  await post(alice, '这条应标为未读')
  await bob.locator('.room .badge').filter({ hasText: '1' }).waitFor()
  await bob.locator('.room').first().click()
  await bubble(bob, '这条应标为未读').waitFor()
  await bob.waitForFunction(() => !document.querySelector('.room .badge'))
  await input(alice).fill('这条是房间草稿')
  await create(alice, '独立房间')
  assert.equal(await input(alice).inputValue(), '')
  assert.equal(await alice.locator('.message').count(), 0)
  await alice.locator('.room').filter({ hasText: name }).click()
  assert.equal(await input(alice).inputValue(), '这条是房间草稿')
  await input(alice).fill('')
  await button(bob, '返回聊天室').click()
  assert.equal(await bob.locator('.room').count(), 1)
  await bob.locator('.room').first().click()
  await bubble(bob, '这条应标为未读').waitFor()
  log('未读清零，跨房间数据、草稿隔离')
  const long = '很长的中文消息与不间断网址 ' + 'A'.repeat(420) + '\n下一行'
  await post(alice, long)
  await bubble(bob, '很长的中文').waitFor()
  await bob.setViewportSize({ width: 320, height: 510 })
  await clean(bob)
  await bob.setViewportSize({ width: 390, height: 844 })
  await alice.setViewportSize({ width: 820, height: 610 })
  await clean(alice)
  await alice.setViewportSize({ width: 1240, height: 820 })
  log('长文本、320px 窄屏、820px 双栏不溢出')
  await service.close()
  await alice.locator('.connection').waitFor()
  await input(alice).fill('断线保留，请稍后重试')
  await button(alice, '发送').click()
  await alice.locator('.post-error').waitFor()
  assert.equal(await input(alice).inputValue(), '断线保留，请稍后重试')
  service = createDuckyTwister({ dataDir })
  await service.listen(port)
  // Either client's automatic retry can finish before a manual-retry click is dispatched.
  // Verify the actual connection state instead of requiring a transient button to stay visible.
  await Promise.all([alice, bob].map((page) => page.locator('.connection').waitFor({state: 'hidden', timeout: 16000})))
  await alice.locator('.presence').filter({ hasText: '2 人在线' }).waitFor({ timeout: 10000 })
  await button(alice, '重新发送').click()
  await bubble(bob, '断线保留').waitFor()
  assert.equal(await bob.locator('.bubble').filter({ hasText: '断线保留' }).count(), 1)
  await alice.reload()
  await bubble(alice, '断线保留').waitFor()
  assert.equal(await alice.locator('.chat-photo').count(), 2)
  log('停服、失败保留、原库重启、两端重连、重发只入库一次、刷新恢复')
  await button(bob, '房间信息').click()
  await button(dialog(bob), '退出房间').click()
  await button(dialog(bob), '退出房间').click()
  await generic(bob, '还没有房间').waitFor()
  await alice.locator('.presence').filter({ hasText: '1 位成员' }).waitFor()
  await button(alice, '设置').click()
  await button(dialog(alice), '退出登录').click()
  await button(dialog(alice), '退出登录').click()
  await alice.locator('.login').waitFor()
  await register(alice, '岸边试验员', false)
  await bubble(alice, '断线保留').waitFor()
  await button(alice, '我的收藏').click()
  await generic(alice, '还没有收藏').waitFor()
  log('退出房间、登出、本机收藏清除、原账号登录恢复聊天')
  assert.deepEqual(failures, [])
  const result = JSON.stringify(report, null, 2)
  console.log(result)
  await writeFile(join(out, 'transport-' + mobileEngine + '.json'), result + '\n')
} catch (error) {
  console.error(failures)
  for (const [who, page] of Object.entries({ alice, bob }))
    if (page && !page.isClosed()) {
      console.error(who, (await page.locator('body').innerText()).slice(-520))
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
