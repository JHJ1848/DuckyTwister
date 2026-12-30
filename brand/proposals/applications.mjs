import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { previewWeb } from '../../ops/preview.mjs'
import { createDuckyTwister } from '../../server/app.js'
import { concepts, font, glass, glyph, image, output, render, source } from './build.mjs'
import { studies } from './studies.mjs'

const project = resolve(source, '../..')
const scratch = join(project, 'output', 'brand-preview')
const preview = process.env.DUCKYTWISTER_TEST_WEB
const requested = process.argv.slice(2)
const candidates = [...concepts, ...studies].filter(({ key }) => !requested.length || requested.includes(key))
assert(candidates.length, 'Select a proposal from A through I')
await mkdir(scratch, { recursive: true })
await mkdir(output, { recursive: true })
const directory = await mkdtemp(join(scratch, 'fixture-'))
const codes = new Map()
const service = createDuckyTwister({
  dataDir: directory,
  webDir: previewWeb(preview),
  mailer: {
    send: async ({ email, code }) => {
      codes.set(email, code)
    },
  },
})
const base = await service.listen(0)
const browser = await chromium.launch()
const failures = []

async function api(path, token, data) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {}
  if (data && !(data instanceof FormData)) headers['Content-Type'] = 'application/json'
  const response = await fetch(base + '/api' + path, {
    method: data ? 'POST' : 'GET',
    headers,
    body: data instanceof FormData ? data : JSON.stringify(data),
  })
  assert(response.ok, `${path} returned ${response.status}`)
  return response.json()
}

async function register(name, avatar) {
  const email = `brand${avatar}@example.org`
  await api('/registration/email-code', '', { email })
  const { user, token } = await api('/register', '', {
    email,
    name,
    avatar,
    gender: 'private',
    code: codes.get(email),
    password: randomUUID(),
  })
  return { base, user, token }
}

async function post(room, token, text, photo) {
  const form = new FormData()
  form.set('clientId', randomUUID())
  form.set('text', text)
  if (photo)
    form.set(
      'image',
      new Blob([await readFile(join(project, 'public/art/coast.webp'))], { type: 'image/webp' }),
      'coast.webp',
    )
  await api(`/rooms/${room}/messages`, token, form)
}

async function screenshot(concept, theme, mobile, session) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 393, height: 852 } : { width: 1120, height: 744 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    isMobile: mobile,
    hasTouch: mobile,
  })
  try {
    page.on('pageerror', (error) => failures.push(error.message))
    const svg = glass(concept, theme)
    await page.route('**/art/duckytwister.svg', (route) =>
      route.fulfill({ contentType: 'image/svg+xml', body: svg }),
    )
    if (session)
      await page.addInitScript(
        (value) => localStorage.setItem('duckytwister:session', JSON.stringify(value)),
        session,
      )
    await page.goto(`${base}/?theme=${theme}${mobile ? '' : '&native=windows'}`)
    await page.locator(session ? '.composer' : '.login').waitFor()
    if (session) await page.locator('.timeline .chat-photo img').waitFor()
    await page.addStyleTag({
      content: `
      .logo,.shell .club-brand .logo{filter:none!important;box-shadow:none!important}
      .chat-heading.brand-preview{display:grid;grid-template-columns:35px auto minmax(0,1fr);column-gap:8px}
      .chat-heading.brand-preview>.logo{grid-area:1/1/3/2;width:35px;height:35px;align-self:center}
      .chat-heading.brand-preview>h2{grid-column:2/-1}
    `,
    })
    await page.evaluate(
      ({ mobile, authenticated }) => {
        for (const wordmark of document.querySelectorAll('.club-brand h1,.wordmark h1,.brand-name h1'))
          wordmark.textContent = '太鸟转转转'
        if (mobile && authenticated) {
          const heading = document.querySelector('.chat-heading')
          const logo = document.createElement('img')
          logo.src = './art/duckytwister.svg'
          logo.alt = ''
          logo.className = 'logo'
          heading.classList.add('brand-preview')
          heading.prepend(logo)
        }
      },
      { mobile, authenticated: Boolean(session) },
    )
    const logo = page.locator(
      session && mobile ? '.chat-heading .logo' : session ? '.club-brand .logo' : '.wordmark .logo',
    )
    await logo.waitFor()
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(Array.from(document.images, (img) => img.decode()))
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    assert(
      await logo.evaluate((img) => img.complete && img.naturalWidth === 128),
      'The proposal icon must be visible',
    )
    return await page.screenshot({ animations: 'disabled' })
  } finally {
    await page.close()
  }
}

const png = (buffer) => `data:image/png;base64,${buffer.toString('base64')}`

function proofs(concept, captures) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${concept.key} · ${concept.name} 应用预览</title><style>
  :root{font:15px ${font};color:#161616;background:#ededed}*{box-sizing:border-box}body{margin:0;padding:36px 44px;background:radial-gradient(ellipse at 19% 0%,#fff,#eaeaea 81%)}
  main{width:100%}h1,h2,p,figure{margin:0}header{display:flex;justify-content:space-between;align-items:end;gap:12px;margin-bottom:18px}header h1{font-size:44px;line-height:1.15;letter-spacing:-.04em}header p{font-size:14px;color:#4b4b4b;margin-top:4px}header strong{font-size:17px;white-space:nowrap}
  .variants{display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) minmax(0,1.5fr);gap:10px;margin-bottom:18px}.tile,.launcher{display:grid;align-items:center;justify-items:center;align-content:center;gap:1px;min-height:130px;border:1px solid #ffffffc4;border-radius:14px;overflow:hidden}.tile.light{background:linear-gradient(133deg,#fff,#d9d9d9)}.tile.dark{background:linear-gradient(133deg,#3d3d3d,#151515);color:#fff}.tile p,.launcher p{font-size:12px}.launcher{display:flex;justify-content:space-around;gap:12px;padding:12px;background:linear-gradient(140deg,#eee,#d5d5d5)}.launcher section{display:grid;gap:3px;justify-items:center;min-height:86px;align-content:end}.launcher .dock{display:grid;place-items:center;width:72px;height:46px;border:1px solid #fff9;border-radius:11px;background:#3a3a3a;box-shadow:0 2px 6px #0003}.launcher small{color:#414141;font-size:10px}
  .scenes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}.scene{padding:15px 15px 13px;border-radius:17px;background:#fafafa;border:1px solid white;box-shadow:0 8px 22px #00000012}.scene h2{font-size:19px;margin-bottom:9px}.displays{display:grid;align-items:end;grid-template-columns:minmax(0,3.25fr) minmax(0,1.1fr);gap:9px}.desktop,.mobile{display:block;width:100%;border-radius:9px;border:1px solid #a3a3a3;box-shadow:0 3px 8px #0002}.mobile{border-radius:13px}figcaption{color:#515151;font-size:12px;margin-top:6px}.note{margin-top:12px;color:#535353;font-size:12px}
  </style><main><header><div><h1>${concept.key} · ${concept.name}</h1><p>${concept.caption}</p></div><strong>太鸟转转转 · Ducky Twister</strong></header>
    <section class="variants" aria-label="标志版本和常用图标尺寸">
      <div class="tile light"><img src="${image(glass(concept, 'light'))}" width="90" height="90" alt=""><p>浅色磨砂</p></div>
      <div class="tile dark"><img src="${image(glass(concept, 'dark'))}" width="90" height="90" alt=""><p>深色磨砂</p></div>
      <div class="tile light"><img src="${image(glyph(concept))}" width="60" height="60" alt=""><p>纯黑标记</p></div>
      <div class="tile dark"><img src="${image(glyph(concept, 'dark'))}" width="60" height="60" alt=""><p>纯白标记</p></div>
      <div class="launcher"><section><div class="dock"><img src="${image(glass(concept, 'dark'))}" width="32" height="32" alt=""></div><p>桌面 32 px</p><small>任务栏尺寸</small></section><section><img src="${image(glass(concept, 'light'))}" width="68" height="68" alt=""><p>手机 68 px</p><small>启动图标尺寸</small></section></div>
    </section>
    <div class="scenes">
      <article class="scene"><h2>登录页</h2><div class="displays"><figure><img class="desktop" src="${png(captures.loginDesktop)}" alt="浅色桌面登录页"><figcaption>桌面 · 浅色</figcaption></figure><figure><img class="mobile" src="${png(captures.loginMobile)}" alt="深色手机登录页"><figcaption>手机 · 深色</figcaption></figure></div></article>
      <article class="scene"><h2>聊天页</h2><div class="displays"><figure><img class="desktop" src="${png(captures.chatDesktop)}" alt="深色桌面聊天页"><figcaption>桌面 · 深色</figcaption></figure><figure><img class="mobile" src="${png(captures.chatMobile)}" alt="浅色手机聊天页"><figcaption>手机 · 浅色</figcaption></figure></div></article>
    </div><p class="note">界面来自隔离预览。手机聊天页标志位置和系统图标尺寸为方案示意。</p></main></html>`
}

try {
  const me = await register('白桃气泡', 12)
  const neighbor = await register('南风', 16)
  const room = (await api('/rooms', me.token)).rooms[0].id
  await post(room, neighbor.token, '刚到海边车站，等会儿一起散步？', true)
  await post(room, me.token, '好，我从站台这边过去。')
  await post(room, neighbor.token, '出口见。')
  for (const concept of candidates) {
    const [loginDesktop, loginMobile, chatDesktop, chatMobile] = await Promise.all([
      screenshot(concept, 'light', false),
      screenshot(concept, 'dark', true),
      screenshot(concept, 'dark', false, me),
      screenshot(concept, 'light', true, me),
    ])
    await render(
      proofs(concept, { loginDesktop, loginMobile, chatDesktop, chatMobile }),
      `${concept.key}-Application.png`,
      1460,
      735,
    )
    console.log(concept.key, 'login/chat rendered in both viewport sizes')
  }
  assert.deepEqual(failures, [])
} finally {
  await browser.close()
  await service.close()
  if (resolve(directory, '..') === scratch && directory.startsWith(join(scratch, 'fixture-')))
    await rm(directory, { recursive: true, force: true, maxRetries: 4 })
}
