import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createDuckyTwister } from '../server/app.js'
import { runtimeConfig, mailConfig } from '../server/config.js'
import { previewWeb } from './preview.mjs'
const root = fileURLToPath(new URL('..', import.meta.url))
const address = 'http://127.0.0.1:47831'
const app = createDuckyTwister({
  mail: mailConfig({}, 'local'),
  ...runtimeConfig(undefined, {}),
  host: '127.0.0.1',
  publicOrigin: address,
  webDir: previewWeb(),
  dataDir: resolve(root, 'server/data'),
})
try {
  await app.listen(47831)
  console.log('Ducky Twister · 本机联调')
  console.log('登录或注册   ' + address + '/')
  console.log('默认仅本机可见。保持窗口打开，按 Ctrl+C 关闭。')
  const close = async () => {
    await app.close()
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
} catch (e) {
  await app.close()
  if (e.code !== 'EADDRINUSE') throw e
  const known = await fetch(address + '/api/health', { signal: AbortSignal.timeout(1700), redirect: 'error' })
    .then((r) => r.json())
    .then((r) => r.ok && ['open', 'closed', 'invite'].includes(r.registration))
    .catch(() => false)
  console.error(
    known ? 'Ducky Twister 服务已在运行，浏览器打开 ' + address + '/' : '本机 47831 端口已被其他程序占用。',
  )
  process.exitCode = 1
}
