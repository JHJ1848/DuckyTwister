import { engine, settled } from '../tests/engines.mjs'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const destination = resolve('output/playwright')
await mkdir(destination, { recursive: true })
const url = 'http://127.0.0.1:47831/'
assert.equal((await (await fetch(url + 'api/health')).json()).ok, true)
const captures = [
  ['desktop', 1360, 892, 'dark', '?preview'],
  ['light', 1360, 892, 'light', '?preview'],
  ['window', 1240, 820, 'dark', '?preview'],
  ['phone', 393, 852, 'dark', '?preview'],
  ['phone-light', 393, 852, 'light', '?preview'],
  ['rooms', 393, 852, 'dark', '?preview=list'],
  ['login', 1040, 750, 'dark', ''],
  ['mobile-login', 390, 844, 'light', ''],
  ['compact', 320, 640, 'dark', '?preview'],
  ['tablet', 820, 650, 'light', '?preview'],
]
const name = process.argv[2] || 'chromium'
const browser = await engine(name).launch(name === 'chromium' ? { args: ['--disable-lcd-text'] } : {})
try {
  for (const [title, width, height, theme, route] of captures) {
    if (process.argv.length > 3 && !process.argv.slice(3).includes(title)) continue
    const mobile = width < 760
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 2,
      isMobile: mobile,
      hasTouch: mobile,
      locale: 'zh-CN',
    })
    page.on('pageerror', (e) => console.error(title, e))
    const target = url + route + (route ? '&' : '?') + 'theme=' + theme
    await page.goto(target, { waitUntil: 'load' })
    if (route === '?preview') await settled(page)
    else
      await page
        .locator(route ? '.room' : '.login')
        .first()
        .waitFor()
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map((i) => i.decode()))
    })
    const issues = await page.evaluate(() => {
      const errors = []
      for (const el of document.querySelectorAll(
        'main,.room-list,.timeline,.scroll,.composer-wrap,.login,.conversation,.compose-row',
      )) {
        if (el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          errors.push(el.className + ' horizontal overflow')
      }
      const box = document.querySelector('textarea')?.getBoundingClientRect()
      if (box && (box.bottom > window.innerHeight || box.width < 95)) errors.push('input bounds')
      if (document.querySelector('input[hidden]')?.offsetWidth) errors.push('native picker visible')
      return errors
    })
    if (issues.length) console.error(title, issues)
    await page.screenshot({
      path: resolve(destination, (name === 'webkit' ? 'webkit-' : '') + title + '.png'),
      animations: 'disabled',
    })
    console.log(name, title, width + 'x' + height, 'layout:', issues.length ? 'FAIL' : 'ok')
    await page.close()
    assert.deepEqual(issues, [])
  }
} finally {
  await browser.close()
}
