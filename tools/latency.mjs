// Instrument only two throwaway, loopback browser contexts. Use a synthetic microphone.
import { chromium } from 'playwright'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createDuckyTwister } from '../server/app.js'
import { previewWeb } from '../ops/preview.mjs'
import { seedUsers } from '../tests/plaza-bench.mjs'

const stages = new Map()
process.on('duckyTrace', (id, stage, at) => {
  if (!stages.has(id)) stages.set(id, {})
  stages.get(id)[stage] = at
})
const legacy = process.argv.includes('--http')
const webDir = previewWeb(process.env.DUCKYTWISTER_TEST_WEB)
const dataDir = await mkdtemp(join(tmpdir(), 'ducky-view-'))
const epoch = () => performance.timeOrigin + performance.now()
const round = (n) => +n.toFixed(3)
async function sync(page) {
  const probes = []
  for (let i = 0; i < 12; i++) {
    const t = epoch(),
      p = await page.evaluate(() => performance.timeOrigin + performance.now()),
      u = epoch()
    probes.push({ offset: (t + u) / 2 - p, bound: (u - t) / 2 + 0.1 })
  }
  return probes.sort((a, b) => a.bound - b.bound)[0]
}
function probe({ session, sender, legacy }) {
  localStorage.setItem('duckytwister:session', JSON.stringify(session))
  const clock = () => performance.timeOrigin + performance.now()
  const afterFrame = (fn) =>
    requestAnimationFrame(() => {
      const pair = new MessageChannel()
      pair.port1.onmessage = () => {
        fn()
        pair.port1.close()
        pair.port2.close()
      }
      pair.port2.postMessage(0)
    })
  const start = () => {
    const r = window.trace
    if (!sender || !r || r.T0) return
    r.T0 = clock()
    requestAnimationFrame(() => {
      const el = document.querySelector('[aria-label="消息内容"]')
      r.free = !!el && !el.disabled && !el.readOnly && !el.value
    })
  }
  addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && e.target.matches('textarea')) start()
    },
    true,
  )
  addEventListener(
    'click',
    (e) => {
      if (e.target.closest('.send,.recall-action')) start()
      if (!sender && e.target.closest('.chat-photo,.voice-play')) window.trace.open ??= clock()
    },
    true,
  )
  const receive = (f, at) => {
    const r = window.trace
    if (!r || f.type !== (r.kind === 'recall' ? 'recall' : 'message')) return
    const m = f.message
    if (!m || (r.id && m.clientId !== r.id) || (r.kind === 'recall' && m.id !== r.mid)) return
    r.id = m.clientId
    r.mid = m.id
    r.mentions = m.mentions?.length
    r.reply = m.replyTo?.id
    r[sender ? 'T8' : 'T6'] ??= at
  }
  const Audio = window.AudioContext
  if (Audio)
    window.AudioContext = class extends Audio {
      constructor(...args) {
        const start = clock()
        super(...args)
        if (window.trace) window.trace.audioInitMs = clock() - start
      }
    }
  const Socket = window.WebSocket
  window.WebSocket = class extends Socket {
    constructor(url, ...args) {
      if (new URL(url).host !== location.host) throw Error('Only loopback is allowed')
      super(url, ...args)
      this.addEventListener('message', (event) => {
        const at = clock(),
          f = JSON.parse(event.data)
        if (f.type === 'ready') window.ready = true
        receive(f, at)
      })
    }
    send(raw) {
      const f = JSON.parse(raw)
      if (legacy && f.type === 'auth') {
        delete f.textV1
        raw = JSON.stringify(f)
      }
      if (f.type === 'post') Object.assign(window.trace, { id: f.clientId, T2: clock(), transport: 'ws' })
      super.send(raw)
    }
  }
  const xhrSend = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (data) {
    const r = window.trace
    if (sender && r && data instanceof FormData && data.has('voice')) {
      r.id = data.get('clientId')
      r.bytes = data.get('voice').size
      r.transport = 'xhr'
      this.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable && e.total) r.percent = Math.floor((100 * e.loaded) / e.total)
      })
      this.addEventListener('load', () => {
        if (this.status >= 200 && this.status < 300 && this.response?.message) {
          r.xhrLoad = clock()
          receive({ type: 'message', message: this.response.message }, r.xhrLoad)
        }
      })
      r.T2 = clock()
    }
    return xhrSend.call(this, data)
  }
  const original = window.fetch.bind(window)
  window.fetch = async (url, opts) => {
    const r = window.trace
    const form = opts?.body instanceof FormData
    const recall = String(url).endsWith('/recall')
    if (sender && r && (form || recall)) {
      if (form) {
        r.id = opts.body.get('clientId')
        r.bytes = (opts.body.get('image') || opts.body.get('voice'))?.size
      }
      r.transport = 'http'
      r.T2 = clock()
    }
    const res = await original(url, opts)
    if (sender && r && (form || recall)) {
      const json = res.json.bind(res)
      res.json = async () => {
        const data = await json()
        receive({ type: recall ? 'recall' : 'message', ...data }, clock())
        return data
      }
    }
    if (!sender && r && /\/(voice|image\?size=full)$/.test(String(url))) {
      const blob = res.blob.bind(res)
      res.blob = async () => {
        const data = await blob()
        r.loaded = clock()
        return data
      }
    }
    return res
  }
  document.addEventListener(
    'playing',
    (e) => {
      if (!sender && e.target instanceof HTMLAudioElement) window.trace.play = clock()
    },
    true,
  )
  document.addEventListener(
    'load',
    (e) => {
      if (sender || !window.trace || !e.target.matches?.('.chat-photo img')) return
      const r = window.trace,
        field = e.target.closest('.full') ? 'full' : 'thumb'
      afterFrame(() => {
        r[field] = clock()
      })
    },
    true,
  )
  new MutationObserver(() => {
    const r = window.trace
    if (!r || r.painted || !(sender ? r.T0 : r.T6)) return
    const selector =
      r.kind === 'recall'
        ? '.messages .recalled[data-message="' + r.mid + '"]'
        : '.messages .message:last-child .bubble'
    const match = () => {
      const e = document.querySelector(selector)
      if (!e) return false
      if (r.kind === 'recall') return true
      if (!sender && e.closest('[data-message]')?.dataset.message !== String(r.mid)) return false
      return r.kind === 'voice' ? e.matches('.voice-player') : e.textContent.includes(r.text)
    }
    if (!match()) return
    r.painted = true
    afterFrame(() => {
      if (match()) r[sender ? 'T1' : 'T7'] = clock()
      else r.painted = false
    })
  }).observe(document, { subtree: true, childList: true, characterData: true })
}
let service, browser
try {
  const users = await seedUsers(dataDir, 2, 1)
  service = createDuckyTwister({ dataDir, webDir, host: '127.0.0.1', registration: 'closed' })
  const base = await service.listen(0)
  browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  const pages = await Promise.all(
    users.map(async ({ token }, i) => {
      const res = await fetch(base + '/api/me', { headers: { authorization: 'Bearer ' + token } })
      const { user } = await res.json()
      const page = await browser.newPage({ viewport: { width: 1120, height: 744 }, locale: 'zh-CN' })
      page.setDefaultTimeout(5500)
      await page.route(
        (url) => url.origin !== base,
        (route) => route.abort(),
      )
      await page.addInitScript(probe, { session: { base, user, token }, sender: !i, legacy })
      await page.goto(base)
      await page.locator('.compose-row').waitFor()
      await page.waitForFunction(() => window.ready)
      return page
    }),
  )
  const [a, b] = pages
  const input = a.getByRole('textbox', { name: '消息内容' })
  const begin = await Promise.all(pages.map(sync))
  const rows = []
  async function menu(id, name) {
    await a.locator('[data-message="' + id + '"] .bubble').click({ button: 'right' })
    await a.getByRole('menuitem', { name, exact: true }).click()
  }
  async function send(kind) {
    const text = '周末一起看海吗' + String(rows.length).padStart(2, '0')
    const last = rows.at(-1)
    const mid = kind === 'recall' ? last.mid : undefined
    if (kind === 'image') {
      await a.locator('.compose-row input[type=file]').setInputFiles('assets/coast.png')
      await a.locator('.attachment img').waitFor()
    }
    if (kind === 'reply') await menu(last.mid, '回复')
    if (kind === 'mention') {
      await input.fill('@')
      await a.getByRole('option').filter({ hasText: 'bench-1-1' }).first().click()
      await input.pressSequentially(text)
    } else if (kind === 'voice') {
      await a.getByRole('button', { name: '语音消息', exact: true }).click()
      const stop = a.getByRole('button', { name: /停止录音/ })
      await stop.waitFor()
      await delay(10100)
      await stop.click()
    } else if (!mid) await input.fill(text)
    await Promise.all(pages.map((page) => page.evaluate((r) => (window.trace = r), { kind, text, mid })))
    if (mid) {
      stages.delete(last.id)
      await menu(mid, '撤回')
    } else if (kind === 'voice') await a.getByRole('button', { name: /发送语音/ }).click()
    else await input.press('Enter')
    try {
      await Promise.all([
        a.waitForFunction(() => window.trace.T1 && window.trace.T8),
        b.waitForFunction(() => window.trace.T7),
      ])
      if (kind === 'image') {
        await b.waitForFunction(() => window.trace.thumb)
        await b.locator('.messages .chat-photo').last().click()
        await b.waitForFunction(() => window.trace.full)
        await b.locator('.chat-photo.full').click()
      }
      if (kind === 'voice') {
        await b.locator('.messages .voice-play').last().click()
        await b.waitForFunction(() => window.trace.play)
      }
    } catch (e) {
      console.error(kind, await Promise.all(pages.map((p) => p.evaluate(() => window.trace))))
      throw e
    }
    const [l, r] = await Promise.all(pages.map((page) => page.evaluate(() => window.trace)))
    if (l.id !== r.id || !r.id || (kind === 'mention' && !r.mentions) || (kind === 'reply' && !r.reply))
      throw Error('Trace mismatch')
    const trace = {
      kind,
      mid: r.mid,
      id: r.id,
      transport: l.transport,
      free: l.free,
      bytes: l.bytes,
      percent: l.percent,
    }
    for (const [record, i, keys] of [
      [l, 0, ['T0', 'T1', 'T2', 'T8', 'xhrLoad']],
      [r, 1, ['T6', 'T7', 'thumb', 'full', 'loaded', 'play', 'open']],
    ]) {
      for (const k of keys) if (record[k]) trace[k] = record[k] + begin[i].offset
    }
    Object.assign(trace, stages.get(r.id))
    if (l.audioInitMs) trace.audioInitMs = round(l.audioInitMs)
    for (const key of [
      'xhrLoad',
      'T1',
      'T2',
      'T3',
      'T4',
      'T5',
      'T6',
      'T7',
      'T8',
      'thumb',
      'open',
      'full',
      'loaded',
      'play',
    ])
      if (trace[key]) trace[key] = round(trace[key] - trace.T0)
    trace.T0 = 0
    rows.push(trace)
    if (kind !== 'text') console.log(kind, trace.T1, trace.T7, trace.T8)
  }
  const voiceOnly = process.argv.includes('--voice')
  if (voiceOnly) await send('voice')
  else {
    await send('warm')
    for (let i = 0; i < (process.argv.includes('--cold') ? 0 : 24); i++) {
      await delay(170)
      await send('text')
    }
    if (!process.argv.includes('--cold')) {
      await send('reply')
      await send('recall')
      await send('image')
      if (!legacy && process.argv.includes('--im')) {
        await send('mention')
        await send('voice')
      }
    }
  }
  const end = await Promise.all(pages.map(sync))
  const bound = begin.reduce(
    (sum, x, i) => sum + Math.max(x.bound, end[i].bound + Math.abs(x.offset - end[i].offset)),
    0,
  )
  await mkdir('output', { recursive: true })
  const suffix = voiceOnly ? 'voice' : process.argv.includes('--cold') ? 'cold' : legacy ? 'http' : 'ws'
  await writeFile(
    'output/latency-' + suffix + '.json',
    JSON.stringify({ browser: browser.version(), node: process.version, bound, rows }, null, 2),
  )
  console.log(suffix, rows.length, 'clock bound', round(bound))
} finally {
  await browser?.close()
  await service?.close()
  await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
}
