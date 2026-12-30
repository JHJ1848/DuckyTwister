/* Temporary, loopback-only fixture to test packaged clients on an isolated emulator.
 * No live database or registered users are used. Exit with Ctrl+C. */
import { createDuckyTwister } from '../server/app.js'
import { randomUUID } from 'node:crypto'
import { resolve, join } from 'node:path'
import { mkdir, rm, readFile, mkdtemp } from 'node:fs/promises'
import { once } from 'node:events'
const root = resolve('output')
await mkdir(root, { recursive: true })
const dataDir = await mkdtemp(join(root, 'device-validation-'))
let code
const app = createDuckyTwister({
  dataDir,
  mailer: {
    send: async (message) => {
      code = message.code
    },
  },
})
const base = await app.listen(Number(process.env.DUCKYTWISTER_DEVICE_PORT || 47835))
const testSecret = 'DuckyTwister' + randomUUID().replaceAll('-', '').slice(0, 10)
async function call(path, token = '', data) {
  const headers = {}
  if (token) headers.Authorization = 'Bearer ' + token
  const body = data instanceof FormData ? data : JSON.stringify(data)
  if (data && !(data instanceof FormData)) headers['Content-Type'] = 'application/json'
  const res = await fetch(base + '/api' + path, { headers, method: data ? 'POST' : 'GET', body })
  if (!res.ok) throw new Error(await res.text())
  if (res.headers.get('content-type') === 'image/webp') return (await res.arrayBuffer()).byteLength
  return res.json()
}
const users = []
const { consent } = await call('/privacy/policy')
for (const [name, avatar] of [
  ['小满', 0],
  ['DuckyTwisterQA', 1],
  ['DuckyTwisterDesk', 4],
]) {
  const email = 'fixture' + avatar + '@example.org'
  await call('/registration/email-code', '', { email })
  users.push(
    await call('/register', '', { name, avatar, gender: 'private', password: testSecret, email, code, consent }),
  )
}
const host = users[0].token
const room = (await call('/rooms', host)).rooms.find((r) => r.isPlaza)
const path = '/rooms/' + room.id + '/messages'
async function send(text, file = false) {
  const form = new FormData()
  form.set('clientId', randomUUID())
  form.set('text', text)
  if (file)
    form.set('image', new Blob([await readFile('public/art/coast.webp')], { type: 'image/webp' }), 'test.webp')
  return call(path, host, form)
}
await send('周六来海边看露天电影吗？')
await send('放映场就在车站旁边。', true)
const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws')
await once(ws, 'open')
ws.send(JSON.stringify({ type: 'auth', token: host }))
ws.onmessage = async (e) => {
  const event = JSON.parse(e.data)
  if (event.type === 'ready') console.log('Device fixture ready', base, 'temporary QA password', testSecret)
  if (event.type !== 'message' || event.message.user.id === users[0].user.id) return
  const { user, image, id } = event.message
  console.log('Received message', id, 'from', user.name, 'photo', !!image)
  if (image) {
    console.log(
      'Verified thumbnail/full bytes',
      await call(path + '/' + id + '/image?size=thumb', host),
      await call(path + '/' + id + '/image?size=full', host),
    )
    await send('照片收到啦，周六见！')
  } else await send('好呀，傍晚六点见。')
}
async function close() {
  ws.close()
  await app.close()
  if (resolve(dataDir, '..') === root && dataDir.includes('device-validation-'))
    await rm(dataDir, { force: true, recursive: true, maxRetries: 3 })
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
