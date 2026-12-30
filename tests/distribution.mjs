// All external requests are intercepted. Build with an ephemeral test key, never the release private key.
import { generateKeyPairSync, sign } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { build } from 'vite'
import { chromium } from 'playwright'
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 })
const channel = JSON.parse(await readFile('release.json', 'utf8'))
const old = 'https://wrong.test',
  next = 'https://chat.example.org/ducky',
  backup = 'https://example.org'
const outDir = 'output/distribution-sim'
await build({
  mode: 'preview',
  logLevel: 'error',
  build: { outDir },
  define: {
    __DUCKY_FEED_KEY__: JSON.stringify(publicKey.export({ type: 'spki', format: 'der' }).toString('base64')),
    __DUCKY_ORIGIN__: JSON.stringify(old),
  },
})
const browser = await chromium.launch()
try {
  for (const platform of ['windows', 'android']) {
    const app = platform === 'windows' ? 'https://app.duckytwister.local' : 'https://localhost'
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: platform === 'windows' ? { width: 960, height: 650 } : { width: 360, height: 740 },
    })
    page.setDefaultTimeout(4500)
    page.on('pageerror', (e) => console.log(e.message))
    await page.addInitScript(() => {
      window.events = []
      const bridge = {
        postMessage: (v) => window.events.push(v),
        addEventListener() {},
        removeEventListener() {},
      }
      window.chrome = window.chrome || {}
      window.chrome.webview = bridge
      window.duckyFiles = bridge
    })
    const row = {
      version: '9.1.0',
      build: channel.build + 1,
      track: channel.track,
      size: 512,
      sha256: 'a'.repeat(64),
      publishedAt: new Date().toISOString(),
      notes: ['隔离升级验证'],
    }
    function envelope(seq, services = [next, backup], expiry = 3600) {
      const data = Buffer.from(
        JSON.stringify({
          schema: 1,
          sequence: seq,
          track: channel.track,
          expires: Math.floor(Date.now() / 1000) + expiry,
          services,
          updates: { [platform]: row },
        }),
      )
      return JSON.stringify({
        payload: data.toString('base64'),
        signature: sign('sha256', data, privateKey).toString('base64'),
      })
    }
    let mode = 'compatible'
    let body = envelope(10),
      seen = [],
      offline = false,
      failover = false
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url())
      if (u.origin === app) {
        const name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1)
        return route.fulfill({ path: outDir + '/' + name })
      }
      seen.push({
        url: u.href,
        credentials: route.request().headers()['authorization'] || route.request().headers()['cookie'],
      })
      const json = (o) => route.fulfill({ json: o, headers: { 'Access-Control-Allow-Origin': '*' } })
      if (u.hostname === 'api.github.com' && u.pathname.endsWith('/releases/tags/ducky-' + channel.track))
        return offline ? route.abort() : json({ tag_name: 'ducky-' + channel.track, draft: false, body })
      if (u.href.startsWith(next + '/') && failover) return route.abort()
      if (u.pathname.endsWith('/api/compatibility')) {
        if (mode === 'offline') return route.abort()
        if (mode === 'old')
          return route.fulfill({ status: 401, json: {}, headers: { 'Access-Control-Allow-Origin': '*' } })
        const base = {
          platform,
          arch: platform === 'windows' ? 'x64' : 'universal',
          track: channel.track,
          build: channel.build,
          protocol: 5,
          minBuild: 1,
          protocolMin: 1,
          protocolMax: 5,
          status: 'compatible',
          reason: 'compatible',
          update: null,
        }
        if (mode === 'bad') return json({ ...base, track: 'other' })
        if (mode === 'restricted')
          return json({
            ...base,
            status: 'required',
            reason: 'minimum',
            minBuild: channel.build + 1,
            update: row,
          })
        if (mode === 'withdrawn') return json({ ...base, status: 'blocked', reason: 'disabled' })
        return json(base)
      }
      if (u.pathname.endsWith('/build.json')) return json({ version: '0.4.0' })
      if (mode === 'old' && u.pathname.endsWith('/api/health')) return json({ ok: true })
      if (mode === 'old' && u.pathname.includes('/api/updates/')) return json({ update: null })
      if ([next, backup].some((s) => u.href === s + '/api/health'))
        return json({ ok: true, registration: 'open' })
      if (u.href.startsWith(old + '/api/updates/')) return json({ status: 'current', update: null })
      return route.abort()
    })
    const visit = async () => {
      await page.goto(app + '/?native=' + platform)
      await page.getByRole('button', { name: '检查更新' }).first().waitFor()
    }
    const open = async () => {
      await page.getByRole('button', { name: '检查更新' }).first().click()
      await page.locator('dialog').waitFor()
    }
    const shown = async (str) => page.locator('dialog').getByText(str, { exact: false }).first().waitFor()
    try {
      await visit()
      await open()
      await shown('9.1.0')
      await page.getByRole('button', { name: '立即更新' }).click()
      assert.ok(
        await page.evaluate(() =>
          window.events.some((e) => e.includes('"source":"github"') && e.includes('envelope')),
        ),
      )
      assert.ok(seen.some((s) => s.url === next + '/api/health'))
      assert.ok(!seen.some((s) => s.credentials))
      body = envelope(9)
      await visit()
      await open()
      await shown('异常')
      body = envelope(11).replace('"signature":"', '"signature":"Z')
      await visit()
      await open()
      await shown('异常')
      offline = true
      failover = true
      seen = []
      await visit()
      await open()
      await shown('9.1.0')
      assert.ok(seen.some((s) => s.url === backup + '/api/health'))
      await page.evaluate(() => localStorage.clear())
      await visit()
      await open()
      await shown('已是最新版本')
      assert.ok(seen.some((s) => s.url.startsWith(old + '/api/updates/')))
      mode = 'restricted'
      seen = []
      await visit()
      await shown('需要更新')
      await shown('9.1.0')
      assert.equal(await page.locator('dialog .update-later,.login').count(), 0)
      await page.keyboard.press('Escape')
      await shown('需要更新')
      assert(!seen.some((s) => /\/api\/(?:login|register|me|rooms|privacy)/.test(s.url)))
      mode = 'offline'
      await visit()
      await shown('仍暂停')
      mode = 'bad'
      await page.getByRole('button', { name: '检查更新' }).first().click()
      await shown('仍暂停')
      mode = 'withdrawn'
      await page.getByRole('button', { name: '检查更新' }).first().click()
      await shown('当前构建已停用')
      assert.equal(await page.locator('.update-release').count(), 0)
      mode = 'compatible'
      await page.getByRole('button', { name: '检查更新' }).first().click()
      await page.locator('.login').waitFor()
      await page.evaluate(() => localStorage.clear())
      mode = 'old'
      await visit()
      await open()
      await shown('服务端版本较旧')
      mode = 'compatible'
      console.log(
        platform,
        'PASS mandatory, offline retention, mismatched channel, withdrawn, rollback, legacy service',
      )
      await page.evaluate(
        ({ track, body }) =>
          localStorage.setItem('duckytwister:distribution:v1:' + track, JSON.stringify(body)),
        { track: channel.track, body: envelope(12, [next], -10) },
      )
      seen = []
      await visit()
      await page.getByText('服务配置异常', { exact: false }).first().waitFor()
      assert.ok(!seen.some((s) => s.url.startsWith(old) || s.url.startsWith(next)))
      console.log(
        platform,
        'PASS: before login, signed migration, download bridge, rollback, tamper, cached backup, legacy fallback, expiry',
      )
    } catch (e) {
      console.error((await page.locator('body').innerText()).slice(-250), seen.map((s) => s.url).slice(-6))
      throw e
    }
    await page.close()
  }
} finally {
  await browser.close()
}
