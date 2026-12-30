// Inspect the actual Git index, including partially staged files. Never print matching values.
import { execFileSync } from 'node:child_process'
import { isIP } from 'node:net'

import { lstatSync, readFileSync } from 'node:fs'
const working = process.argv.includes('--working-tree')
const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 128 * 1024 ** 2 })
const items = working
  ? git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
      .toString()
      .split('\0')
      .filter(Boolean)
      .map((name) => ({ name }))
  : git(['ls-files', '--stage', '-z'])
      .toString()
      .split('\0')
      .filter(Boolean)
      .map((row) => {
        const [mode, id, stage] = row.slice(0, row.indexOf('\t')).split(' ')
        if (stage !== '0' || !mode.startsWith('100')) throw Error('Unresolved or linked file in index')
        return { id, name: row.slice(row.indexOf('\t') + 1) }
      })
const contents = working ? null : git(['cat-file', '--batch'], items.map((x) => x.id + '\n').join(''))
const forbiddenPath =
  /(^|\/)(private|artifacts|output|\.ssh|\.signing|\.cache|node_modules|server\/data|\.npmrc|\.netrc|id_rsa|id_ed25519|password\.txt)(\/|$)|\.(?:pem|pfx|p12|key|p8|ppk|jks|keystore|mobileprovision|sqlite\w*|sqlite-\w+|db|apk|aab|zip|exe|ipa|local)(?:$|\.)/i
const templates = new Set(['ops/mail.env.example', 'ops/local.env.example', 'ops/example.env'])
const rules = [
  [/-----BEGIN [^-]*PRIVATE KEY-----/, 'private key'],
  [/(?:gh[pousr]_|github_pat_|AKID|AKIA|ASIA|sk-proj-)[a-zA-Z0-9_-]{16,}/, 'credential'],
  [/(?:https?|ssh|postgres|mysql):\/\/[^/\s:]+:[^/\s]+@/i, 'credential in URL'],
  [
    /^\s*(?:export\s+)?(?:\w*(?:PASSWORD|TOKEN|SECRET|ACCESS_KEY|API_KEY|SMTP_HOST|SMTP_USER|SMTP_PASS|SMTP_FROM|CLOUD_HOST|SSH_HOST|PUBLIC_ORIGIN|REGISTER_INVITE))[ \t]*=[ \t]*(?!self\._peek\(\)|randomUUID\(\))["']?[^\s"'$#]/im,
    'private setting',
  ],
  [
    /\b(?:cos\.[\w-]+\.myqcloud\.com|[\w.-]+\.tencentcloudapi\.com|[\w.-]+\.aliyuncs\.com)\b/i,
    'cloud endpoint',
  ],
  [/[a-z]:[\\/]Users[\\/][^\\/\s]+[\\/]/i, 'private user path'],
]
// Known public dependency, standards and documentation hosts. Review new origins explicitly.
const publicHosts = new Set([
  '127.0.0.1',
  'localhost',
  'chat', // internal Docker service
  'tibo-egress', // private Compose DNS name for the model-only HTTP proxy
  'api.openai.com',
  'api.x.com',
  'x.com',
  'docs.x.com',
  'codexreset.live',
  'app.duckytwister.local',
  'example.org',
  'chat.example.org',
  'mail.qq.com',
  'wrong.test',
  'android.googlesource.com',
  'developer.android.com',
  'dl.google.com',
  'schemas.android.com',
  'schemas.microsoft.com',
  'developer.microsoft.com',
  'www.apple.com',
  'www.w3.org',
  'github.com',
  'api.github.com', // Public signed release feeds.
  'registry.npmjs.org',
  'opencollective.com',
  'tidelift.com',
])
const problems = new Set()
let offset = 0
for (const { id, name } of items) {
  let body
  if (working) {
    const item = lstatSync(name, { throwIfNoEntry: false })
    if (!item) continue
    if (!item.isFile()) throw Error('Unexpected working tree entry')
    body = readFileSync(name)
  }
  else {
    const newline = contents.indexOf(10, offset)
    const header = contents.subarray(offset, newline).toString().split(' ')
    if (header[0] !== id || header[1] !== 'blob' || !Number.isSafeInteger(Number(header[2])))
      throw Error('Invalid index')
    body = contents.subarray(newline + 1, newline + 1 + Number(header[2]))
    offset = newline + 2 + body.length
  }
  const flag = (reason) => problems.add(name + ' (' + reason + ')')
  if (forbiddenPath.test(name) || (/(?:^|\/|\.)env(?:\.|$)/i.test(name) && !templates.has(name)))
    flag('private path')
  if (body.includes(0)) {
    if (!/\.(?:webp|png|ico)$/i.test(name)) flag('unexpected binary file')
    continue
  }
  const text = body.toString()
  if (templates.has(name)) {
    for (const line of text.split(/\r?\n/)) {
      if (
        line &&
        !line.startsWith('#') &&
        !/^(?:MAIL_MODE=disabled|SMTP_(?:HOST|USER|PASS|FROM)=|SMTP_PORT=465|REGISTRATION=(?:open|closed)|REGISTER_INVITE=|PUBLIC_ORIGIN=|PUBLIC_PATH=|MODERATOR_IDS=|DEPLOYMENT_MODE=production|ALLOW_LOGIN_ONLY=0|TRUST_PROXY=[01]|MAX_DB_MIB=\d+|DUCKYTWISTER_PORT=\d+)$/.test(
          line,
        )
      )
        flag('non-template value')
    }
  }
  for (const match of text.matchAll(/\b(?:https?|wss?|ssh):\/\/([\w.-]+)/gi)) {
    if (!publicHosts.has(match[1].toLowerCase())) flag('unreviewed network destination')
  }
  // C# runtime field reads and null resets contain no stored credential.
  // Match only whole statements. Quoted values and trailing text still go through the scanner.
  const settings = name.endsWith('.cs')
    ? text.replace(/^[ \t]*\w+Token[ \t]*=[ \t]*(?:null|Field\(args, "path"\));[ \t]*\r?$/gm, '')
    : text
  for (const [pattern, reason] of rules)
    if (pattern.test(reason === 'private setting' ? settings : text)) flag(reason)
  // Windows uses four numeric version components in both the current and staged build.
  const addresses = /^clients\/windows\/(?:DuckyTwister\.Windows\.csproj|app\.net48\.manifest|installer\.nsi)$/.test(name)
    ? text.replace(/(?:<(?:AssemblyVersion|FileVersion)>|<assemblyIdentity version="|VIProductVersion "|VIAddVersionKey "FileVersion" ")\d+(?:\.\d+){3}(?=["<])/g, '')
    : text
  for (const match of addresses
    .replaceAll('nsis-3.0.4.1', 'nsis')
    .matchAll(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g)) {
    // The original indexed scanner listed the first Windows version as a literal.
    if (name === 'tools/check-privacy.mjs' && match[0] === '0.1.0.0') continue
    if (isIP(match[0]) === 4 && !['127.0.0.1', '0.0.0.0'].includes(match[0]))
      flag('review IP address')
  }
}
if (problems.size) {
  console.error([...problems].join('\n'))
  process.exitCode = 1
} else console.log('Git privacy check passed for', items.length, 'files')
