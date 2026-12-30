import { resolve } from 'node:path'
import { checkDraft } from './compatibility.js'
import { publishedUpdates } from './updates.js'

if (process.argv.length !== 3 || !process.argv[2]) {
  console.error('用法：node server/compat-check.js <更新目录>')
  process.exitCode = 2
} else {
  try {
    const directory = resolve(process.argv[2])
    const result = await checkDraft(directory, publishedUpdates(directory))
    console.log(JSON.stringify(result, null, 2))
  } catch {
    console.error('预检失败。请检查候选策略、目标构建及协议、渠道是否已启用、实际文件与批准摘要是否一致。')
    process.exitCode = 1
  }
}
