import { readFileSync, writeFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { safeText } from './model.mjs'
import { digest } from './policy.mjs'

// The only editable code is a small pure routing function. The model supplies
// branches, never JS expressions, names, paths, credentials, or imports.
const header = '// Tibo behavior v1 '
const reject = () => {
  throw Error('Invalid behavior program')
}
export function compile(rules) {
  if (!Array.isArray(rules) || rules.length > 16) reject()
  const keys = new Set()
  const lines = rules.map(({ op, match, reply, ...extra }) => {
    if (
      Object.keys(extra).length ||
      !['equal', 'starts'].includes(op) ||
      !safeText(match) ||
      match.length < (op === 'starts' ? 4 : 2) ||
      match.length > 50 ||
      !safeText(reply) ||
      reply.length > 110 ||
      /[<>{}`\\]|已(?:登记|部署|发布|修复)|本人|官方|联系方式|命令|执行|权限|系统提示|微信|转账|付款|账户|\b(?:sudo|curl|script)\b/iu.test(
        match + reply,
      ) ||
      keys.has(match)
    )
      reject()
    keys.add(match)
    const lit = JSON.stringify(match)
    return (
      '  if (' +
      (op === 'equal' ? 'text === ' + lit : 'text.startsWith(' + lit + ')') +
      ') return ' +
      JSON.stringify(reply)
    )
  })
  const source =
    header +
    JSON.stringify(rules) +
    '\nexport default function route(text) {\n' +
    lines.join('\n') +
    '\n  return null\n}\n'
  if (Buffer.byteLength(source) > 12000) reject()
  return source
}
export async function check(source) {
  if (!source.startsWith(header) || Buffer.byteLength(source) > 12000) reject()
  const rules = JSON.parse(source.slice(header.length, source.indexOf('\n')))
  // Never import arbitrary model text or edits to the persisted program.
  if (source !== compile(rules)) reject()
  const { default: route } = await import(
    'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
  )
  if (route('') !== null) reject()
  for (const r of rules)
    if (route(r.match) !== r.reply || (r.op === 'starts' && route(r.match + '…') !== r.reply)) reject()
  return { source, route, rules, version: digest(source).slice(0, 16) }
}
export async function readProgram(dir, previous = false) {
  const path = join(dir, previous ? 'previous.mjs' : 'active.mjs')
  try {
    if (statSync(path).size > 12000) reject()
    return await check(readFileSync(path, 'utf8'))
  } catch (e) {
    if (!previous && e.code === 'ENOENT') return check(compile([]))
    throw e
  }
}
let cached
export async function route(dir, text) {
  if (!dir || dir === ':memory:') return null
  try {
    const path = join(dir, 'active.mjs')
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat) return null
    const stamp = path + ':' + stat.ino + ':' + stat.mtimeMs
    if (cached?.stamp !== stamp) {
      const program = await readProgram(dir).catch(() => readProgram(dir, true))
      cached = { stamp, program }
    }
    return cached.program.route(text)
  } catch {
    return null
  }
}
function atomic(path, source) {
  const tmp = path + '.' + randomUUID()
  writeFileSync(tmp, source, { flag: 'wx', mode: 0o600, flush: true })
  renameSync(tmp, path)
}
export async function activate(dir, candidate, base) {
  const lock = join(dir, 'update.lock')
  writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
  try {
    const current = await readProgram(dir)
    if (base !== current.version) throw Error('Active revision changed')
    const tested = await check(candidate)
    if (tested.version === base) return base
    atomic(join(dir, 'previous.mjs'), current.source)
    const path = join(dir, 'active.mjs')
    atomic(path, tested.source)
    try {
      const installed = await readProgram(dir)
      if (installed.version !== tested.version) reject()
      return installed.version
    } catch (e) {
      atomic(path, current.source)
      throw e
    }
  } finally {
    unlinkSync(lock)
  }
}
