// Inspect the actual Git index, including partially staged files. Never print matching values.
import { execFileSync } from 'node:child_process'
import { isIP } from 'node:net'

const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 128 * 1024 ** 2 })
const items = git(['ls-files', '--stage', '-z']).toString().split('\0').filter(Boolean).map((row) => {
  const [mode, id, stage] = row.slice(0, row.indexOf('\t')).split(' ')
  if (stage !== '0' || !mode.startsWith('100')) throw Error('Unresolved or linked file in index')
  return { id, name: row.slice(row.indexOf('\t') + 1) }
})
const contents = git(['cat-file', '--batch'], items.map(x => x.id + '\n').join(''))
const forbiddenPath = /(^|\/)(private|artifacts|output|\.ssh|\.signing|\.cache|node_modules|server\/data|\.npmrc|\.netrc|id_rsa|id_ed25519|password\.txt)(\/|$)|\.(?:pem|pfx|p12|key|p8|ppk|jks|keystore|mobileprovision|sqlite\w*|sqlite-\w+|db|apk|aab|zip|exe|ipa|local)(?:$|\.)/i
const templates = new Set(['ops/local.env.example', 'ops/example.env'])
const rules = [
  [/-----BEGIN [^-]*PRIVATE KEY-----/, 'private key'],
  [/(?:gh[pousr]_|github_pat_|AKID|AKIA|ASIA|sk-proj-)[a-zA-Z0-9_-]{16,}/, 'credential'],
  [/(?:https?|ssh|postgres|mysql):\/\/[^/\s:]+:[^/\s]+@/i, 'credential in URL'],
  [/^\s*(?:export\s+)?(?:\w*(?:PASSWORD|TOKEN|SECRET|ACCESS_KEY|API_KEY|CLOUD_HOST|SSH_HOST|PUBLIC_ORIGIN|REGISTER_INVITE))[ \t]*=[ \t]*(?!self\._peek\(\)|randomUUID\(\))["']?[^\s"'$#]/im, 'private setting'],
  [/\b(?:cos\.[\w-]+\.myqcloud\.com|[\w.-]+\.tencentcloudapi\.com|[\w.-]+\.aliyuncs\.com)\b/i, 'cloud endpoint'],
  [/[a-z]:[\\/]Users[\\/][^\\/\s]+[\\/]/i, 'private user path'],
]
// Known public dependency, standards and documentation hosts. Review new origins explicitly.
const publicHosts = new Set([
  '127.0.0.1', 'localhost', 'app.duckytwister.local', 'example.org', 'chat.example.org', 'wrong.test',
  'android.googlesource.com', 'developer.android.com', 'dl.google.com', 'schemas.android.com',
  'schemas.microsoft.com', 'developer.microsoft.com', 'www.apple.com', 'www.w3.org',
  'github.com', 'registry.npmjs.org', 'opencollective.com', 'tidelift.com',
])
const problems = new Set()
let offset = 0
for (const { id, name } of items) {
  const newline = contents.indexOf(10, offset)
  const header = contents.subarray(offset, newline).toString().split(' ')
  if (header[0] !== id || header[1] !== 'blob' || !Number.isSafeInteger(Number(header[2]))) throw Error('Invalid index')
  const body = contents.subarray(newline + 1, newline + 1 + Number(header[2]))
  offset = newline + 2 + body.length
  const flag = reason => problems.add(name + ' (' + reason + ')')
  if (forbiddenPath.test(name) || (/(?:^|\/|\.)env(?:\.|$)/i.test(name) && !templates.has(name))) flag('private path')
  if (body.includes(0)) {
    if (!/\.(?:webp|png|ico)$/i.test(name)) flag('unexpected binary file')
    continue
  }
  const text = body.toString()
  if (templates.has(name)) {
    for (const line of text.split(/\r?\n/)) {
      if (line && !line.startsWith('#') && !/^(?:REGISTRATION=(?:open|closed)|REGISTER_INVITE=|PUBLIC_ORIGIN=|TRUST_PROXY=[01]|MAX_DB_MIB=\d+|DUCKYTWISTER_PORT=\d+)$/.test(line)) flag('non-template value')
    }
  }
  for (const match of text.matchAll(/\b(?:https?|wss?|ssh):\/\/([\w.-]+)/gi)) {
    if (!publicHosts.has(match[1].toLowerCase())) flag('unreviewed network destination')
  }
  for (const [pattern, reason] of rules) if (pattern.test(text)) flag(reason)
  for (const match of text.replaceAll('nsis-3.0.4.1', 'nsis').matchAll(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g)) {
    if (isIP(match[0]) === 4 && !['127.0.0.1', '0.0.0.0', '0.1.0.0'].includes(match[0])) flag('review IP address')
  }
}
if (problems.size) {
  console.error([...problems].join('\n'))
  process.exitCode = 1
} else console.log('Git privacy check passed for', items.length, 'files')
