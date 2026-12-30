// Attachment and sticker reorder using Chromium OS-file events and pointer inputs.
// Usage: DUCKYTWISTER_TEST_WEB=output/local-web node tests/emoji-drag.mjs
import { chromium } from 'playwright'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { previewWeb } from '../ops/preview.mjs'
import { createDuckyTwister } from '../server/app.js'
import { button } from './engines.mjs'

const output = resolve('artifacts/review/drag-06')
await mkdir(output, { recursive: true })
const dir = await mkdtemp(resolve('output/emoji-sandbox-'))
const browser = await chromium.launch()
let code
const app = createDuckyTwister({
  dataDir: dir,
  webDir: previewWeb(process.env.DUCKYTWISTER_TEST_WEB),
  mailer: {
    send: async (x) => {
      code = x.code
    },
  },
})
const base = await app.listen(0)

try {
  const email = 'emoji-test@example.org'
  const post = async (path, body, token) => {
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    if (!(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(body)
    }
    const res = await fetch(base + '/api' + path, { method: 'POST', headers, body })
    assert(res.ok, path + ' ' + res.status)
    return res.json()
  }
  await post('/registration/email-code', { email })
  const { consent } = await (await fetch(base + '/api/privacy/policy')).json()
  const { token, user } = await post('/register', {
    consent,
    email,
    code,
    password: randomUUID(),
    name: '星野',
    avatar: 12,
    gender: 'private',
  })
  const group = await post('/social', { action: 'createGroup', clientId: randomUUID(), name: '读书角' }, token)
  const get = async (path) =>
    (await fetch(base + '/api' + path, { headers: { authorization: 'Bearer ' + token } })).json()
  for (let n = 1; n <= 3; n++) {
    const data = new FormData()
    data.set(
      'image',
      new Blob([await readFile('public/art/avatar-' + n + '.webp')], { type: 'image/webp' }),
      'face.webp',
    )
    data.set('name', '搭档' + n)
    await post('/me/stickers', data, token)
  }
  const page = await browser.newPage({
    viewport: { width: 1120, height: 744 },
    locale: 'zh-CN',
    recordVideo: { dir: output, size: { width: 1120, height: 744 } },
  })
  const video = page.video()
  page.setDefaultTimeout(5200)
  page.on('pageerror', (e) => console.error(e.message))
  let uploads = 0
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/messages')) uploads++
  })
  await page.addInitScript(
    (session) => {
      localStorage.setItem('ducky:skip-guide', '1')
      localStorage.setItem('duckytwister:session', JSON.stringify(session))
    },
    { base, user, token },
  )
  await page.goto(base + '/?theme=light')
  const field = page.locator('.compose-entry textarea')
  await field.fill('明天下午一起看书？')
  const rooms = page.locator('.social-cell[data-room]')
  const room = rooms.filter({ hasText: '读书角' })
  await room.waitFor()
  const plaza = rooms.filter({ hasText: '广场' }).first()
  const before = await page.locator('.chat-heading h2').innerText()
  const cdp = await page.context().newCDPSession(page)
  await writeFile(join(dir, '书签.txt'), 'Ducky Twister')
  const names = ['avatar-3.webp', 'avatar-4.webp', '书签.txt']
  const files = [resolve('public/art/' + names[0]), resolve('public/art/' + names[1]), join(dir, names[2])]
  const center = async (locator) => {
    const b = await locator.boundingBox()
    assert(b, 'visible drag target required')
    return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)]
  }
  const [x, y] = await center(page.locator('.messages'))
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp.send('Input.dispatchDragEvent', { type, x, y, data: { items: [], files, dragOperationsMask: 1 } })
    await page.waitForTimeout(170)
  }
  const strip = page.locator('.media-strip')
  const tiles = strip.locator('.media-tile')
  await tiles.nth(2).waitFor()
  const order = () =>
    strip.locator('button:first-child[title]').evaluateAll((items) => items.map((el) => el.title))
  assert.deepEqual(await order(), names)
  const grab = async (source) => {
    const [x, y] = await center(source.locator('.sort-handle'))
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 9, y, { steps: 3 })
    await page.locator('.ducky-sort-ghost').waitFor()
  }
  const release = async (target, cancel = false) => {
    await page.mouse.move(...(await center(target)), { steps: 13 })
    await page.waitForTimeout(195)
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.locator('.ducky-sort-ghost').waitFor({ state: 'detached' })
    await page.waitForTimeout(115)
  }
  await grab(tiles.first())
  await release(tiles.nth(2))
  const sorted = [names[1], names[2], names[0]]
  assert.deepEqual(await order(), sorted)
  await page.locator('.egg-toast').filter({ hasText: '接住了' }).waitFor()
  await grab(tiles.first())
  await release(tiles.nth(1), true)
  assert.deepEqual(await order(), sorted)
  await grab(tiles.nth(1))
  await release(page.locator('[data-sort-remove]'))
  assert.deepEqual(await order(), [names[1], names[0]])
  await button(page, '撤销移除').click()
  assert.deepEqual(await order(), sorted)
  await grab(tiles.first())
  await release(room)
  assert.equal(await page.locator('.chat-heading h2').innerText(), before)
  assert.deepEqual(await order(), sorted)
  await room.locator('button.social-card').click()
  await page.locator('.chat-heading h2').filter({ hasText: '读书角' }).waitFor()
  assert.equal(await field.inputValue(), '')
  assert.equal(await tiles.count(), 0)
  await field.fill('群聊草稿')
  await plaza.locator('button.social-card').click()
  await tiles.nth(2).waitFor()
  assert.deepEqual(await order(), sorted)
  assert.equal(await field.inputValue(), '明天下午一起看书？')
  assert.equal(uploads, 0)
  console.log(
    'T03: mixed drop / reorder / escape / remove / undo / invalid target / room draft isolation passed',
  )
  await page.locator('.media-tile img').nth(1).waitFor()
  await page.screenshot({ path: join(output, 'draft.png') })
  await button(page, '表情').click()
  await button(page, '我的表情').click()
  await button(page, '管理表情').click()
  const cells = page.locator('.sticker-cell')
  await cells.nth(2).locator('img').waitFor()
  const library = async () => (await get('/me/stickers')).stickers.map((x) => x.id)
  const first = await library()
  await grab(cells.first())
  await release(cells.nth(2))
  await button(page, '撤销排序').last().waitFor()
  assert.deepEqual(await library(), [first[1], first[2], first[0]])
  await button(page, '撤销排序').last().click()
  await page.locator('.sticker-undo').waitFor({ state: 'detached' })
  assert.deepEqual(await library(), first)
  await page.keyboard.press('Escape')
  await button(page, '发送').click()
  await page.locator('[data-message] .chat-photo').nth(1).waitFor()
  const messages = (await get('/rooms/' + (await plaza.getAttribute('data-room')) + '/messages')).messages
  assert.equal(messages.length, 3)
  assert(
    messages[0].image &&
      messages[0].text === '明天下午一起看书？' &&
      messages[1].document.name === names[2] &&
      messages[2].image,
  )
  console.log('T03: server order preserved / T05: sticker reorder and undo persisted')
  await button(page, '设置').click()
  await button(page, '外观与交互').click()
  const eggs = page.getByRole('switch', { name: '小鸟彩蛋' })
  await eggs.click()
  assert.equal(await eggs.getAttribute('aria-checked'), 'false')
  await button(page, '关闭').click()
  await page.evaluate(() => {
    window.homeAttempted = false
    window.addEventListener('ducky-egg', (e) => {
      if (e.detail === 'home') window.homeAttempted = true
    })
  })
  await page.locator('.my-profile').dragTo(page.locator('.club-brand'))
  await page.waitForTimeout(120)
  assert(await page.evaluate(() => window.homeAttempted))
  assert.equal(await page.locator('.egg-toast').count(), 0)
  console.log('T05: catch seen and home gesture suppressed after disabling in settings')
  await page.close()
  await video.saveAs(join(output, 'T03-drag.webm'))
  await video.delete()
} finally {
  await browser.close()
  await app.close()
  if (resolve(dir, '..') === resolve('output') && dir.startsWith(resolve('output/emoji-sandbox-')))
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
