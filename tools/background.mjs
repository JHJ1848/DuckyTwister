// Isolated Windows host, local-only build, two fixture accounts and a disposable loopback TCP relay.
import { createDuckyTwister } from '../server/app.js'
import { seedUsers } from '../tests/plaza-bench.mjs'
import { previewWeb } from '../ops/preview.mjs'
import { createServer, connect } from 'node:net'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, copyFile, cp, readdir, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const preview = previewWeb(process.env.DUCKYTWISTER_TEST_WEB)
const stage = resolve(
  process.argv.includes('--native-build')
    ? 'output/r4native'
    : process.argv.includes('--isolated')
      ? 'clients/windows/out/isolated/stage'
      : 'clients/windows/out/stage',
)
const checkRead = process.argv.includes('--read-delay')
const smoke = checkRead || process.argv.includes('--smoke')
const folder = await mkdtemp(resolve('output/background-'))
const dataDir = join(folder, 'db')
let app,
  probe,
  relay,
  blocked = false,
  up = 0,
  down = 0
const active = new Set()
const report = {}
async function setup() {
  const [viewer, author] = await seedUsers(dataDir, 2, 1)
  app = createDuckyTwister({ dataDir, registration: 'closed', host: '127.0.0.1' })
  const source = await app.listen(0)
  const room = app.db.prepare('SELECT id FROM rooms WHERE owner_id=0').get().id
  relay = createServer((sock) => {
    if (blocked) return sock.destroy()
    const dst = connect(+new URL(source).port, '127.0.0.1')
    active.add(sock)
    sock.on('data', (b) => (up += b.length))
    dst.on('data', (b) => (down += b.length))
    const end = () => {
      active.delete(sock)
      sock.destroy()
      dst.destroy()
    }
    sock.on('error', end).on('close', end)
    dst.on('error', end).on('close', end)
    sock.pipe(dst).pipe(sock)
  })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const base = 'http://127.0.0.1:' + relay.address().port
  const read = () =>
    app.db.prepare('SELECT last_read_id FROM members WHERE user_id=? AND room_id=?').get(viewer.userId, room)
      .last_read_id
  const post = async (text, photo = false) => {
    const body = new FormData()
    body.set('text', text)
    body.set('clientId', randomUUID())
    if (photo === 'sticker') {
      const result = await fetch(source + '/api/me/stickers', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + author.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'sample', messageId: report.trayImage.id }),
      })
      if (!result.ok) throw Error('sample sticker failed ' + result.status)
      const { sticker } = await result.json()
      body.set('stickerId', String(sticker.id))
    } else if (photo)
      body.set(
        'image',
        new Blob([await readFile('public/art/coast.webp')], { type: 'image/webp' }),
        'example.webp',
      )
    const started = Date.now()
    const res = await fetch(source + '/api/rooms/' + room + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + author.token },
      body,
    })
    if (!res.ok) throw Error('fixture post error ' + res.status)
    const { message } = await res.json()
    return { id: message.id, started }
  }
  const site = join(folder, 'site')
  await cp(preview, site, { recursive: true })
  let replaced = 0
  for (const name of await readdir(join(site, 'assets')))
    if (name.endsWith('.js')) {
      const p = join(site, 'assets', name)
      const code = await readFile(p, 'utf8')
      const updated = code.replaceAll('http://127.0.0.1:47831', () => {
        replaced++
        return base
      })
      await writeFile(p, updated)
    }
  assert(replaced, 'No preview endpoint')
  for (const name of [
    'DuckyTwister.exe',
    'DuckyTwister.exe.config',
    'WebView2Loader.dll',
    'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll',
  ])
    await copyFile(join(stage, name), join(folder, name))
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  execFileSync(
    compiler,
    [
      '/nologo',
      '/platform:x64',
      '/target:exe',
      '/out:Background.exe',
      '/win32manifest:' + resolve('clients/windows/app.net48.manifest'),
      ...[
        'System.Drawing',
        'System.Windows.Forms',
        'System.Web.Extensions',
        'Microsoft.Web.WebView2.Core',
        'Microsoft.Web.WebView2.WinForms',
      ].map((x) => '/r:' + x + '.dll'),
      resolve('tools/background.cs'),
    ],
    { cwd: folder, windowsHide: true, stdio: 'inherit' },
  )
  probe = spawn(join(folder, 'Background.exe'), [], {
    cwd: folder,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      ...process.env,
      DUCKYTWISTER_TEST_NO_NOTIFICATIONS: '1',
      TMP: folder,
      TEMP: folder,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--disable-background-networking --disable-component-update --disable-sync --no-first-run',
    },
  })
  const lines = createInterface({ input: probe.stdout })[Symbol.asyncIterator]()
  const command = async (name) => {
    probe.stdin.write(name + '\n')
    const { value, done } = await Promise.race([
      lines.next(),
      delay(26000, undefined, { ref: false }).then(() => {
        throw Error('probe timed out')
      }),
    ])
    if (done) throw Error('host ended early')
    return JSON.parse(value)
  }
  const initial = await command(JSON.stringify({ base, token: viewer.token, user: { id: viewer.userId } }))
  return { initial, command, post, read }
}
try {
  const { initial, command, post, read } = await setup()
  console.log(initial)
  report.host = initial
  const snapshot = async (label) => {
    const { page, ...rest } = await command('state')
    report[label] = { ...rest, ...page, read: read(), online: app.metrics().online }
    console.log(
      label,
      rest.visible,
      rest.window,
      rest.tray,
      page.hidden,
      page.dom.length,
      page.wire.ready,
      page.wire.media,
      read(),
    )
    return page
  }
  const sample = async (label, ms) => {
    await command('gpuStart')
    const a = await command('stats')
    const u = up,
      d = down,
      t = performance.now()
    await delay(ms)
    const b = await command('stats')
    const span = performance.now() - t
    const sent = up - u,
      received = down - d
    const gpu = await command('gpuEnd')
    report[label + 'Idle'] = {
      gpu,
      ms: Math.round(span),
      cpuMs: b.cpu - a.cpu,
      oneCore: +((100 * (b.cpu - a.cpu)) / span).toFixed(3),
      rssMiB: [a, b].map((x) => +(x.rss / 1048576).toFixed(2)),
      privateMiB: [a, b].map((x) => +(x.priv / 1048576).toFixed(2)),
      stable: b.ids.length === a.ids.length && a.ids.every((id) => b.ids.includes(id)),
      processes: b.ids.length,
      up: sent,
      down: received,
    }
    console.log(label, report[label + 'Idle'])
  }
  await delay(800)
  await snapshot('front')
  if (!smoke) {
    await sample('front', 4000)
    report.frontText = await post('front')
    await delay(1300)
  }
  if (checkRead) {
    await command('testFocus')
    report.pending = await post('pending')
    await delay(200)
    await snapshot('beforeDelay')
  }
  await command('min')
  await delay(checkRead ? 1100 : 550)
  await snapshot('min')
  if (!smoke) {
    await sample('min', 4000)
    report.minText = await post('min')
    await delay(900)
    await snapshot('minReceived')
  }
  if (initial.nativeTray) {
    await command('close')
    await delay(600)
    await snapshot('tray')
    if (!smoke) {
      await sample('tray', 31000)
      report.trayText = await post('tray')
      report.trayImage = await post('photo', true)
      await delay(1500)
      await snapshot('trayReceived')
      await command('dndOn')
      await delay(650)
      report.dndPersisted = app.db.prepare('SELECT count(*) n FROM presence_preferences WHERE dnd=1').get().n
      report.sticker = await post('', 'sticker')
      await delay(1300)
      await snapshot('dndReceived')
      await command('dndOff')
      await delay(500)
      blocked = true
      for (const conn of active) conn.destroy()
      await delay(1300)
      report.onlineDuringOutage = app.metrics().online
      report.offlineText = await post('during-test-outage')
      blocked = false
      const start = performance.now()
      let reconnected = false
      for (let i = 0; i < 40; i++) {
        await delay(250)
        const { page } = await command('state')
        if (page.wire.ready > 1) {
          reconnected = true
          break
        }
      }
      report.reconnectMs = reconnected ? Math.round(performance.now() - start) : null
      report.afterText = await post('reconnected')
      await delay(1600)
      await snapshot('reconnected')
    }
    report.wake = await command('restore')
    await delay(1300)
    await snapshot('restored')
    if (checkRead) {
      await command('testFocus')
      report.followUp = await post('read-after-delay')
      await delay(250)
      await snapshot('earlyRead')
      await delay(800)
      await snapshot('lateRead')
    }
    if (!smoke) {
      report.repeats = []
      for (let i = 0; i < 2; i++) {
        await command('close')
        await delay(650)
        const { nativeMs, ms } = await command('restore')
        report.repeats.push({ nativeMs, ms })
        await delay(750)
      }
      await snapshot('final')
    }
  }
  report.quit = await command('quit')
  if (probe.exitCode === null) await once(probe, 'exit', { signal: AbortSignal.timeout(6000) })
  await delay(500)
  report.openConnectionsAfterExit = active.size
  report.onlineAfterExit = app.metrics().online
  if (report.onlineAfterExit) {
    await delay(3100)
    report.onlineAfterGrace = app.metrics().online
  }
  await writeFile(
    'output/background-' + (checkRead ? 'read' : smoke ? 'smoke' : 'measure') + '.json',
    JSON.stringify(report, null, 2),
  )
  if (checkRead) {
    assert.equal(report.min.read, 0)
    assert.equal(report.tray.read, 0)
    assert(report.earlyRead.read < report.followUp.id)
    assert.equal(report.restored.read, report.pending.id)
    // This deliberately non-activating host can receive a real focus loss
    // after injecting a focus event. In that case pending reads must stop.
    if (report.lateRead.wire.focused) assert.equal(report.lateRead.read, report.followUp.id)
    else console.log('Focus changed before the second read check. No sustained-focus result.')
    assert.equal(report.quit.readyToExit, true)
    assert.equal(report.openConnectionsAfterExit, 0)
  }
  if (initial.nativeTray && !smoke) {
    assert.equal(report.tray.visible, false)
    assert.equal(report.tray.tray, true)
    assert.equal(report.reconnected.read, 0)
    assert.equal(report.reconnected.wire.media, 0)
    assert.equal(report.dndPersisted, 1)
    assert.deepEqual(report.dndReceived.noticeIds, report.trayReceived.noticeIds)
    assert.deepEqual(report.final.dom, [1, 2, 3, 4, 5, 6, 7])
    assert.equal(report.reconnected.unread, 7)
    assert.equal(report.onlineAfterGrace ?? report.onlineAfterExit, 0)
    assert.equal(report.quit.disposed, true)
  }
} finally {
  if (probe?.exitCode === null) {
    probe.stdin.end()
    await once(probe, 'exit', { signal: AbortSignal.timeout(4500) }).catch(() => probe.kill())
  }
  for (const sock of active) sock.destroy()
  relay?.close()
  await app?.close()
  await rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }).catch(() =>
    console.warn('Temporary test profile pending release'),
  )
}
