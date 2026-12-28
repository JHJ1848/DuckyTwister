import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, webkit } from 'playwright'

export function engine(name) {
  if (name === 'chromium') return chromium
  if (name !== 'webkit') throw new Error('Use chromium or webkit')
  if (existsSync(webkit.executablePath())) return webkit
  // A host can have a separate WebKit distribution. Always use its corresponding driver.
  const driver = process.env.DUCKYTWISTER_WEBKIT_DRIVER
  if (driver && existsSync(driver)) return createRequire(import.meta.url)(join(driver, 'index.js')).webkit
  return webkit
}
export function target(page, role, name) {
  return page.getByRole(role, { name, exact: true })
}
export const button = (page, name) => target(page, 'button', name)
export async function settled(page) {
  await page.locator('.chat-photo img').first().waitFor({ timeout: 7000 })
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all([...document.images].map((img) => img.decode()))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}
