// Record trusted, fixed-coordinate clicks against an isolated local service.
// Usage: DUCKYTWISTER_TEST_WEB=output/local-web node tests/emoji-stability.mjs
import { chromium } from 'playwright'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { previewWeb } from '../ops/preview.mjs'
import { createDuckyTwister } from '../server/app.js'
import { button } from './engines.mjs'
const before = process.argv.includes('--baseline')
const output = resolve(before ? 'output/emoji-before' : 'artifacts/review/emoji-stability-06')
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
const metrics = []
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
  const form = new FormData()
  form.set('image', new Blob([await readFile('public/art/avatar-3.webp')], { type: 'image/webp' }), 'rain.webp')
  form.set('name', '雨天')
  await post('/me/stickers', form, token)
  for (const [width, height] of [
    [360, 740],
    [393, 852],
    [1120, 744],
  ]) {
    const mobile = width < 760,
      name = width + 'x' + height
    const page = await browser.newPage({
      viewport: { width, height },
      locale: 'zh-CN',
      isMobile: mobile,
      hasTouch: mobile,
      recordVideo: { dir: output, size: { width, height } },
    })
    const video = page.video()
    page.setDefaultTimeout(5000)
    await page.addInitScript(
      (session) => {
        localStorage.setItem('ducky:skip-guide', '1')
        localStorage.setItem('duckytwister:session', JSON.stringify(session))
        window.evidence = []
        document.addEventListener(
          'click',
          (e) => {
            const panel = document.querySelector('.sticker-panel'),
              row = document.querySelector('.compose-row')
            if (!panel || !e.isTrusted) return
            const target = e.target.closest('button')
            window.evidence.push({
              ms: Math.round(performance.now()),
              x: e.clientX,
              y: e.clientY,
              label: target?.getAttribute('aria-label'),
              top: panel.getBoundingClientRect().top,
              row: row.getBoundingClientRect().top,
              keyboard: document.activeElement?.tagName === 'TEXTAREA',
              scroll: window.scrollY,
            })
          },
          true,
        )
      },
      { base, user, token },
    )
    await page.goto(base + '/?theme=' + (width === 393 ? 'dark' : 'light'))
    const field = page.locator('.compose-entry textarea')
    await field.fill('前后')
    await field.evaluate((el) => el.setSelectionRange(1, 1))
    const tap = async (locator) => (mobile ? locator.tap() : locator.click())
    await tap(button(page, '表情'))
    const emoji = page.locator('.emoji-choice').first()
    await emoji.waitFor()
    const value = await emoji.innerText()
    async function repeat(choice, count) {
      const box = await choice.boundingBox()
      const x = Math.round(box.x + box.width / 2),
        y = Math.round(box.y + box.height / 2)
      const label = await choice.getAttribute('aria-label')
      await page.evaluate(() => (window.evidence = []))
      for (let i = 0; i < count; i++) {
        if (mobile) await page.touchscreen.tap(x, y)
        else await page.mouse.click(x, y)
        await page.waitForTimeout(48)
      }
      const events = await page.evaluate(() => window.evidence)
      const range = (k) => Math.max(...events.map((e) => e[k])) - Math.min(...events.map((e) => e[k]))
      return {
        label,
        x,
        y,
        events,
        hits: events.filter((e) => e.label === label).length,
        drift: Math.max(range('top'), range('row')),
      }
    }
    const faces = await repeat(emoji, 20)
    const inserted = (await field.inputValue()) === '前' + value.repeat(20) + '后'
    await tap(button(page, '我的表情'))
    const sticker = page.locator('.sticker-grid.mine .sticker-choice').first()
    await sticker.locator('img').waitFor()
    const initial = await page.locator('[data-message] .sticker-message').count()
    const stickers = await repeat(sticker, 10)
    await page.waitForTimeout(300)
    const delivered = (await page.locator('[data-message] .sticker-message').count()) - initial
    const stillOpen = await page.locator('.sticker-panel').isVisible()
    await tap(button(page, '表情'))
    await tap(button(page, '表情'))
    await tap(button(page, '最近使用'))
    await page.locator('.recent .sticker-choice').waitFor()
    await tap(page.locator('.recent .emoji-choice').first())
    const frozen = (await page.locator('.recent button').first().getAttribute('aria-label')) === '雨天'
    await page.keyboard.press('Escape')
    const closed = (await page.locator('.sticker-panel').count()) === 0
    const passed =
      faces.hits === 20 &&
      stickers.hits === 10 &&
      faces.drift < 1 &&
      stickers.drift < 1 &&
      inserted &&
      delivered === 10 &&
      stillOpen &&
      frozen &&
      closed &&
      ![...faces.events, ...stickers.events].some((e) => e.scroll !== 0 || (mobile && e.keyboard))
    metrics.push({ name, faces, stickers, inserted, delivered, stillOpen, frozen, closed, passed })
    console.log(
      name,
      'hits',
      faces.hits,
      stickers.hits,
      'drift',
      faces.drift,
      stickers.drift,
      'insert',
      inserted,
      'delivered',
      delivered,
      'recent frozen',
      frozen,
      'passed',
      passed,
    )
    await page.close()
    await video.saveAs(join(output, name + '.webm'))
    await video.delete()
    await writeFile(
      join(output, 'clicks.json'),
      JSON.stringify(
        {
          engine: 'Chromium ' + browser.version(),
          source: 'Playwright trusted inputs, loopback, emulated viewports',
          metrics,
        },
        null,
        2,
      ),
    )
  }
  if (!before) assert(metrics.every((s) => s.passed))
} finally {
  await browser.close()
  await app.close()
  if (resolve(dir, '..') === resolve('output') && dir.startsWith(resolve('output/emoji-sandbox-')))
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
