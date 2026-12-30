import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { previewWeb } from '../ops/preview.mjs'
import { createDuckyTwister } from '../server/app.js'
import { convertImage } from '../server/input.js'

const webDir = previewWeb(process.argv[2])
const baseline = process.argv.includes('--before')
const vault = !process.argv.includes('--browser')
const root = resolve('output')
await mkdir(root, { recursive: true })
const dataDir = await mkdtemp(join(root, 'album109-'))
let code, ctx, owner, plaza, lastId
const service = createDuckyTwister({
  dataDir,
  webDir,
  mailer: {
    send: async (m) => {
      code = m.code
    },
  },
})
const db = service.db
const url = await service.listen(0)
const report = { baseline, vault }
const email = 'album@example.org',
  password = randomUUID() + 'A9'
async function api(path, body) {
  const r = await fetch(
    url + '/api/' + path,
    body && { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } },
  )
  assert.equal(r.ok, true, path + ' ' + r.status)
  return r.json()
}
async function seed() {
  const { consent } = await api('privacy/policy')
  await api('registration/email-code', { email })
  owner = await api('register', {
    name: '相册验证员',
    avatar: 4,
    gender: 'private',
    email,
    code,
    password,
    consent,
  })
  const { user } = owner
  const room = (plaza = db.prepare('SELECT room_id FROM members WHERE user_id=?').get(user.id).room_id)
  const add = db.prepare(
    'INSERT INTO messages(room_id,user_id,client_id,text,created_at,width,height,bytes) VALUES (?,?,?,?,?,?,?,?)',
  )
  const put = db.prepare('INSERT INTO images VALUES(?,?,?)')
  const tiny = db.prepare('INSERT INTO image_micro(message_id,data) VALUES(?,?)')
  const { data, info } = await sharp('assets/coast.png')
    .resize(1200, 1200, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const sizes = []
  db.exec('BEGIN')
  for (let i = 0; i < 100; i++) {
    const crop = await sharp(data, { raw: info })
      .extract({ left: (i % 10) * 80, top: Math.floor(i / 10) * 80, width: 480, height: 400 })
      .jpeg()
      .toBuffer()
    const image = await convertImage(new Blob([crop]))
    const id = add.run(
      room,
      user.id,
      randomUUID(),
      '',
      Date.now() - 1000 + i,
      image.width,
      image.height,
      image.bytes,
    ).lastInsertRowid
    lastId = id
    put.run(id, image.thumb, image.full)
    tiny.run(id, image.micro)
    sizes.push(image.micro.length)
  }
  for (let i = 0; i < 80; i++)
    add.run(room, user.id, randomUUID(), '隔离文本 ' + i, Date.now(), null, null, null)
  db.exec('COMMIT')
  sizes.sort((a, b) => a - b)
  report.micro = {
    min: sizes[0],
    median: sizes[49],
    p95: sizes[94],
    max: sizes[99],
    total: sizes.reduce((a, b) => a + b),
  }
}
function instrument(vault) {
  localStorage.setItem('ducky:skip-guide', '1')
  const begin = () => performance.now()
  window.reset = () => {
    window.metrics = {
      head: 0,
      get: 0,
      put: 0,
      readMs: 0,
      original: 0,
      auth: 0,
      media: 0,
      bytes: 0,
      decoded: 0,
      decodeMs: 0,
      heap: 0,
      authMs: 0,
      listMs: 0,
    }
  }
  window.reset()
  setInterval(() => {
    metrics.heap = Math.max(metrics.heap, performance.memory.usedJSHeapSize)
  }, 15)
  const real = window.fetch
  window.fetch = async (input, init) => {
    const m = metrics,
      t = begin()
    const result = await real(input, init)
    const path = String(input)
    if (path.includes('/search')) m.listMs += begin() - t
    if (path.includes('/image?size=')) {
      if (window.corrupt && path.endsWith('/' + window.corrupt + '/image?size=micro')) {
        window.corrupt = 0
        return new Response(new Blob(['broken'], { type: 'image/webp' }))
      }
      if (/size=(full|original)/.test(path)) m.original++
      if (result.status === 304) {
        m.auth++
        m.authMs += begin() - t
      }
      if (result.status === 200) {
        m.media++
        m.bytes += Number(result.headers.get('Content-Length'))
      }
    }
    return result
  }
  const decode = HTMLImageElement.prototype.decode
  HTMLImageElement.prototype.decode = async function () {
    const t = begin(),
      m = metrics
    await decode.call(this)
    if (this.src.startsWith('blob:')) {
      m.decoded++
      m.decodeMs += begin() - t
    }
  }
  if (!vault) return
  const mock = new EventTarget()
  window.chrome ??= {}
  window.chrome.webview = mock
  mock.postMessage = (line) => {
    if (!line.startsWith('ducky:vault:')) return
    const req = JSON.parse(line.slice(12))
    const { category, action, key, account, id, tag, mime, chunk, offset } = req
    const k = 'mock-' + account + category + key
    const start = begin()
    const saved = JSON.parse(localStorage.getItem(k) || 'null')
    const out = { type: 'ducky:vault', id, result: null }
    if (category === 'images') metrics[action]++
    if (action === 'put') {
      localStorage.setItem(k, JSON.stringify({ tag, mime, data: (offset ? saved.data : '') + chunk }))
      out.result = true
    } else if (saved && action === 'head') out.result = { tag: saved.tag, mime: saved.mime }
    else if (saved && action === 'get' && saved.tag === tag) {
      mock.dispatchEvent(new MessageEvent('message', { data: { ...out, chunk: saved.data } }))
      out.result = atob(saved.data).length
    }
    if (action === 'get' && category === 'images') metrics.readMs += begin() - start
    mock.dispatchEvent(new MessageEvent('message', { data: out }))
  }
}
async function start() {
  ctx = await chromium.launchPersistentContext(join(dataDir, 'profile'), {
    headless: true,
    locale: 'zh-CN',
    viewport: { width: 1100, height: 780 },
    args: ['--enable-precise-memory-info'],
  })
  const page = ctx.pages()[0]
  page.setDefaultTimeout(6500)
  await page.addInitScript(instrument, vault)
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url())
    if (u.protocol === 'blob:' || u.protocol === 'data:') return route.continue()
    if (u.origin !== url) return route.abort()
    if (vault && u.pathname.endsWith('.js')) {
      const response = await route.fetch()
      return route.fulfill({
        response,
        body: (await response.text()).replaceAll('https://app.duckytwister.local', url),
      })
    }
    return route.continue()
  })
  page.on('pageerror', (e) => console.warn(e.message))
  await page.goto(url + (vault ? '/?native=windows' : '/'))
  await page.locator('.login,.shell').first().waitFor()
  if (await page.locator('.login').isVisible()) {
    await page.locator('[name=username]').fill(email)
    await page.locator('[name=password]').fill(password)
    await page.locator('.auth-remember input').check()
    await page.getByRole('button', { name: '登录', exact: true }).click()
  }
  await page.getByRole('textbox', { name: '消息内容' }).waitFor()
  await page.waitForTimeout(300)
  return page
}
async function measure(page, name, scroll = false) {
  const button = page.getByRole('button', { name: '相册', exact: true })
  await button.waitFor()
  await page.mouse.move(1, 1)
  await page.evaluate(() => {
    window.reset()
    window.start = performance.now()
    const tick = () => {
      if (document.querySelector('.resource-cell img')?.naturalWidth)
        requestAnimationFrame(() => (metrics.paint = performance.now() - window.start))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await button.evaluate((el) => el.click())
  try {
    await page.waitForFunction(() => metrics.paint > 0)
  } catch (e) {
    console.log(
      await page.evaluate(() => ({
        metrics,
        count: document.querySelectorAll('.resource-cell img').length,
        counts: [...document.querySelectorAll('.resource-cell button')].map((b) => b.className).slice(0, 12),
        size: document.querySelector('.resource-cell .album-frame')?.getBoundingClientRect().toJSON(),
        html: document.querySelector('.resources-dialog')?.innerText.slice(0, 200),
      })),
    )
    throw e
  }
  await page.waitForTimeout(350)
  if (scroll) {
    for (let i = 0; i < 15; i++) {
      const end = await page.locator('.resource-scroll').evaluate((el) => {
        el.scrollTop += 320
        return el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      })
      await page.waitForTimeout(105)
      if (end) {
        const next = page.locator('.resource-more')
        if (await next.count()) await next.click()
        else break
      }
    }
    await page.waitForTimeout(380)
  }
  const values = await page.evaluate(() => ({
    ...metrics,
    failed: document.querySelectorAll('.resource-cell .failed').length,
  }))
  report[name] = values
  console.log(name, values)
  assert.equal(values.original, 0)
  if (!baseline && name === 'hot') {
    assert.equal(values.media + values.get + values.head + values.decoded, 0)
    assert(values.auth > 0)
  }
  if (!baseline && name === 'restart') assert.equal(values.media, 0)
  if (scroll) {
    assert.equal(values.media, 100)
    if (vault) assert(values.head > 0)
  }
  await page.locator('.resources-dialog').getByRole('button', { name: '关闭', exact: true }).click()
}
try {
  await seed()
  let page = await start()
  await measure(page, 'coldScroll', true)
  await measure(page, 'hot')
  await ctx.close()
  page = await start()
  await measure(page, 'restart')
  if (!baseline) {
    const open = () => page.getByRole('button', { name: '相册', exact: true }).click()
    const close = () =>
      page.locator('.resources-dialog').getByRole('button', { name: '关闭', exact: true }).click()
    await page.evaluate((id) => (window.corrupt = id), lastId)
    await open()
    const broken = page.locator('.resource-cell .failed')
    await broken.first().waitFor()
    await page.locator('.resource-cell img').nth(1).waitFor()
    assert.equal(await broken.count(), 1)
    await broken.click()
    await page.locator('.resource-cell').first().locator('img').waitFor()
    assert.equal(await broken.count(), 0)
    report.badImage = 'single retry recovered'
    const first = page.locator('.resource-cell').first().locator('img')
    const old = await first.getAttribute('src')
    const revoke = await fetch(url + '/api/rooms/' + plaza + '/messages/' + lastId + '/recall', {
      method: 'POST',
      body: '{}',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + owner.token },
    })
    assert.equal(revoke.status, 200)
    await page.waitForFunction(
      (src) => ![...document.querySelectorAll('.resource-cell img')].some((img) => img.src === src),
      old,
    )
    report.recall = 'removed open tile'
    await page.locator('.resource-tabs').getByRole('button', { name: '文件', exact: true }).click()
    await page.locator('.resources-dialog').getByText('没有找到资源').waitFor()
    assert.equal(await page.locator('.resource-cell').count(), 0)
    await close()
    const other = 'album2@example.org'
    const { consent } = await api('privacy/policy')
    await api('registration/email-code', { email: other })
    const second = await api('register', {
      name: '另一位相册员',
      avatar: 2,
      gender: 'private',
      email: other,
      code,
      password,
      consent,
    })
    await page.evaluate((session) => localStorage.setItem('duckytwister:session', JSON.stringify(session)), {
      ...second,
      base: url,
    })
    await page.reload()
    await page.getByRole('textbox', { name: '消息内容' }).waitFor()
    await page.waitForTimeout(300)
    await page.evaluate(() => window.reset())
    await open()
    await first.waitFor()
    await page.waitForTimeout(350)
    const changed = await page.evaluate(() => window.metrics)
    assert.equal(changed.auth + changed.get, 0)
    assert(changed.media > 0)
    report.switch = 'new account fetched its own authorized copies'
    await close()
    await ctx.setOffline(true)
    await page.getByRole('button', { name: '相册', exact: true }).click()
    await page.locator('.resource-cell .failed,.resource-status[role=alert]').first().waitFor()
    assert.equal(await page.locator('.resource-cell img').count(), 0)
    report.offline = 'no stale preview'
  }
  await writeFile(
    join(root, 'album-' + (baseline ? 'before' : 'after') + (vault ? '-vault' : '-browser') + '.json'),
    JSON.stringify(report, null, 2),
  )
} finally {
  await ctx?.close()
  await service.close()
  if (resolve(dataDir, '..') === root && dataDir.startsWith(join(root, 'album109-')))
    await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
}
