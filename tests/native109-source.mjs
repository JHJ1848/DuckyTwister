// Loopback-only, short-lived update source for tests/native109.py. No production configuration.
import { publishedUpdates } from '../server/updates.js'
import { compatibility } from '../server/compatibility.js'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { join, basename, resolve } from 'node:path'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

const home = resolve(process.argv[2])
assert.match(basename(home), /^upgrade109-[a-z0-9_-]+$/)
const dir = join(home, 'source')
await mkdir(dir)
const sha = (data) => createHash('sha256').update(data).digest('hex')
const payloads = { windows: 'DuckyTwister-Windows-x64.exe', android: 'DuckyTwister-Android.apk' }
const beta = {},
  rules = []
for (const [platform, file] of Object.entries(payloads)) {
  const body = await readFile(join('artifacts', 'transition-109', file))
  await writeFile(join(dir, 'DuckyTwister-beta-0.6.0.109.' + file.split('.').pop()), body, { flag: 'wx' })
  beta[platform] = {
    version: '0.6.0',
    build: 109,
    track: 'beta',
    size: body.length,
    sha256: sha(body),
    publishedAt: new Date().toISOString(),
    notes: ['Local integration check'],
  }
  rules.push({
    platform,
    arch: platform === 'windows' ? 'x64' : 'universal',
    track: 'beta',
    minBuild: 109,
    target: { build: 109, sha256: sha(body), protocol: 5 },
  })
}
await writeFile(join(dir, 'latest.json'), JSON.stringify({ schema: 2, tracks: { beta } }))
await writeFile(join(dir, 'compatibility.json'), JSON.stringify({ schema: 1, missing: 'block', rules }))
const updates = publishedUpdates(dir),
  policy = compatibility(dir, updates)
const send = (res, value) => {
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(value))
}
const server = createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1')
    if (pathname === '/api/compatibility') {
      policy.refresh()
      const id = policy.query(searchParams, '127.0.0.1')
      send(res, await policy.resolve(id, policy.decide(id)))
    } else await updates.route(pathname, searchParams, res, send)
  } catch (e) {
    res.statusCode = e.status || 500
    send(res, { code: e.code })
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
try {
  const get = (url) =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/' + url, {
      redirect: 'error',
      credentials: 'omit',
    })
  const json = async (url) => (await get(url)).json()
  for (const { platform, arch } of rules) {
    const file = payloads[platform],
      ext = file.split('.').pop(),
      q = 'updates/' + platform
    const compatible = (build) =>
      json(
        'compatibility?platform=' +
          platform +
          '&arch=' +
          arch +
          '&version=0.6.0&track=beta&build=' +
          build +
          '&protocol=5&instance=isolation',
      )
    const check = await compatible(108)
    assert.equal(check.status, 'required')
    const next = await compatible(109)
    assert.equal(next.status, 'compatible')
    assert.equal(next.update, null)
    const catalog = await json(q + '?track=beta&version=0.6.0&build=108')
    assert.equal(catalog.status, 'available')
    assert.deepEqual(catalog.update, check.update)
    assert.equal((await json(q + '?track=stable&version=0.6.0&build=108')).status, 'empty')
    assert.equal((await json(q + '?track=beta&version=0.6.0&build=109')).status, 'current')
    const path = q + '/beta/0.6.0.109.' + ext
    const response = await get(path)
    assert.equal(response.status, 200)
    const body = Buffer.from(await response.arrayBuffer())
    assert.equal(sha(body), catalog.update.sha256)
    assert.equal(body.length, catalog.update.size)
    await writeFile(join(home, file), body, { flag: 'wx' })
    if (platform === 'windows') {
      await writeFile(join(home, 'catalog.json'), JSON.stringify(catalog))
      await writeFile(join(home, 'compatible.json'), JSON.stringify(next))
    }
    body[35] ^= 1
    await writeFile(join(dir, 'DuckyTwister-beta-0.6.0.109.' + ext), body)
    assert.equal((await get(path)).status, 503)
    assert.equal((await compatible(108)).status, 'blocked')
    console.log(
      platform,
      '108 required, 109 compatible, stable empty, download SHA matched, corrupt artifact withheld',
    )
  }
} finally {
  server.closeAllConnections()
  server.close()
}
