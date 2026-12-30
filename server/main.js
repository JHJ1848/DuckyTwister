import { readFileSync } from 'node:fs'
import { createDuckyTwister } from './app.js'
import { runtimeConfig, mailConfig, validateDeployment, validateWebBuild } from './config.js'
import { createMailer } from './mailer.js'

const env = process.env
const mail = mailConfig()
const { mode, origin } = validateDeployment(env, mail)
const runtime = runtimeConfig()
if (mode === 'production') {
  const build = JSON.parse(readFileSync(new URL('../dist/build.json', import.meta.url), 'utf8'))
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
  validateWebBuild(build, version, origin + (env.PUBLIC_PATH || ''))
  if (env.VERIFY_MAIL_ONLY === '1') {
    const sender = createMailer(mail)
    try { await sender.verify() } finally { sender.close() }
    console.log('SMTP 验证成功，未发送邮件')
    process.exit(0)
  }
}
const port = Number(env.PORT ?? 47831)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口无效')
const secret=(path)=>path?readFileSync(path,'utf8').trim():undefined
const app = createDuckyTwister({
  botToken:secret(env.TIBO_TOKEN_FILE),xRelayToken:secret(env.X_RELAY_TOKEN_FILE),xAuthorId:env.X_AUTHOR_ID,
  host: env.HOST, publicOrigin: origin, trustProxy: env.TRUST_PROXY === '1',
  ...runtime, mail, dataDir: env.DATA_DIR, updatesDir: env.UPDATES_DIR || undefined,
})
try {
  await app.listen(port)
  console.log(JSON.stringify({ type: 'ready', mode, mail: mail.mode, registration: runtime.registration }))
} catch {
  await app.close()
  throw new Error('服务启动失败，请检查监听地址、端口占用和数据目录权限')
}
const metrics = setInterval(() => console.log(JSON.stringify(app.metrics())), 60_000)
metrics.unref()
let closing = false
async function stop() {
  if (closing) return
  closing = true
  clearInterval(metrics)
  await app.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
