import { engine, button, settled } from './engines.mjs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const name = process.argv[2] || 'chromium'
const browser = await engine(name).launch()
const errors = [],
  network = []
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 992 }, deviceScaleFactor: 1 })
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 300))
  })
  page.on('request', (req) => {
    if (/^https?:/.test(req.url())) network.push(req.url())
  })
  if (name === 'webkit') await page.context().route(/^https?:/, (route) => route.abort())
  else await page.context().setOffline(true)
  await page.goto(pathToFileURL(resolve('artifacts/review/Ducky Twister-preview.html')).href)
  const frame = page.frameLocator('iframe')
  await frame.locator('.bubble').first().waitFor()
  await settled(page.frames().at(-1))
  await page.screenshot({ path: 'output/playwright/offline-desktop-' + name + '.png' })
  await button(page, '手机').click()
  await button(frame, '返回聊天室').waitFor()
  await button(page, '切换深浅色').click()
  await frame.locator('html[data-theme=light]').waitFor()
  await page.screenshot({ path: 'output/playwright/offline-phone-' + name + '.png' })
  await frame.locator('input[type=file]').setInputFiles('assets/icon.png')
  await frame.locator('.attachment img').waitFor()
  await frame.locator('textarea').fill('离线也可试发图文')
  await button(frame, '发送').click()
  await frame.locator('.bubble').filter({ hasText: '离线也可试发图文' }).waitFor()
  await frame.locator('.chat-photo img').nth(1).waitFor()
  await button(frame, '返回聊天室').click()
  await frame.locator('.room').first().waitFor()
  await button(page, '桌面').click()
  await frame.locator('.bubble').filter({ hasText: '离线也可试发图文' }).waitFor()
  assert.deepEqual(errors, [])
  assert.deepEqual(network, [])
  console.log(name, '离线单文件 · 切换设备、主题和图文发送通过，外部请求为零')
} finally {
  console.log(errors, network)
  await browser.close()
}
