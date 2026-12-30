// Local developer mailbox only. Never served via HTTP or copied to a client.
import { readFile, readdir } from 'node:fs/promises'
const base = new URL('../private/mailbox/', import.meta.url)
const list = await readdir(base).catch((error) => {
  if (error.code === 'ENOENT') return []
  throw error
})
const messages = []
for (const name of list) {
  if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
  try {
    const item = JSON.parse(await readFile(new URL(name, base), 'utf8'))
    if (item.expiresAt > Date.now() && /^\d{6}$/.test(item.code) && !/\p{Cc}/u.test(item.email))
      messages.push(item)
  } catch {
    /* A message can expire during a read. */
  }
}
console.log('Ducky Twister · 本机测试收件箱（仅供本机验证，切勿分享）')
if (!messages.length) console.log('暂无有效邮件。请在注册页获取验证码后再查看。')
for (const item of messages.sort((a, b) => b.expiresAt - a.expiresAt)) {
  console.log(
    item.email,
    ' · ',
    item.code,
    ' · ',
    new Date(item.expiresAt).toLocaleTimeString('zh-CN'),
    '前有效',
  )
}
