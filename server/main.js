import { createDuckyTwister } from './app.js'
import { runtimeConfig } from './config.js'

const env = process.env
const app = createDuckyTwister({
  host: env.HOST,
  publicOrigin: env.PUBLIC_ORIGIN,
  trustProxy: env.TRUST_PROXY === '1',
  ...runtimeConfig(),
  dataDir: env.DATA_DIR,
})
const url = await app.listen(Number(env.PORT ?? 47831))
console.log('Ducky Twister 服务已启动', url)

let closing = false
async function stop() {
  if (closing) return
  closing = true
  await app.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
