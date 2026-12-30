import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto'
import {
  createReadStream,
  readdirSync,
  unlinkSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
function check(ok, message) {
  if (!ok) throw new Error(message)
}
function directory(parent, name, create = false) {
  const path = join(parent, name)
  if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 })
  check(lstatSync(path).isDirectory(), '需要真实目录，不接受链接')
  return path
}
const privateDir = join(root, 'private')
const pem = join(privateDir, 'github-feed.pem')
const pub = join(directory(root, 'public'), 'update-public.json')
const encode = (bytes) => bytes.toString('base64')
function publicFields(key) {
  const { n, e } = key.export({ format: 'jwk' })
  return {
    n: encode(Buffer.from(n, 'base64url')),
    e: encode(Buffer.from(e, 'base64url')),
    spki: encode(key.export({ type: 'spki', format: 'der' })),
  }
}
function init() {
  directory(root, 'private', true)
  check(!existsSync(pem) && !existsSync(pub), '密钥文件已存在，拒绝覆盖')
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 })
  writeFileSync(pem, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
  writeFileSync(pub, JSON.stringify(publicFields(publicKey)) + '\n', { flag: 'wx' })
  console.log('已生成分发公钥 public/update-public.json，请单独离线备份私钥。')
}
const assets = { windows: 'DuckyTwister-Windows-x64.exe', android: 'DuckyTwister-Android.apk' }
const maxEnvelope = 48000
const now = () => Math.floor(Date.now() / 1000)
const positive = (n, limit) => Number.isSafeInteger(n) && n > 0 && n <= limit
const trackOK = (track) => ['beta', 'stable', 'dev'].includes(track)
const tag = (row) => 'v' + row.version + '-' + row.track + '.' + row.build
function shape(object, keys) {
  check(
    object &&
      typeof object === 'object' &&
      !Array.isArray(object) &&
      Object.keys(object).length === keys.length &&
      keys.every((k) => Object.hasOwn(object, k)),
    '字段不符合规范',
  )
}
function regular(path, limit) {
  const stat = lstatSync(path)
  check(stat.isFile() && positive(stat.size, limit), '文件类型或大小无效')
  return stat
}
function read(path, limit = 65536) {
  regular(path, limit)
  return readFileSync(path)
}
function parse(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('需要 UTF-8 JSON，请检查格式')
  }
}
function decode(value) {
  check(
    typeof value === 'string' && value.length > 0 && encode(Buffer.from(value, 'base64')) === value,
    '需要标准 base64',
  )
  return Buffer.from(value, 'base64')
}
function trustedKey() {
  const fields = parse(read(pub))
  shape(fields, ['n', 'e', 'spki'])
  const key = createPublicKey({ format: 'der', type: 'spki', key: decode(fields.spki) })
  const expected = publicFields(key)
  check(
    key.asymmetricKeyType === 'rsa' &&
      key.asymmetricKeyDetails.modulusLength === 3072 &&
      Object.keys(fields).every((k) => fields[k] === expected[k]),
    '公钥格式不正确',
  )
  return key
}
function version(row) {
  check(
    trackOK(row.track) &&
      typeof row.version === 'string' &&
      /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(row.version) &&
      row.version.split('.').every((n) => +n <= 65535) &&
      positive(row.build, 65535),
    '版本、构建号或渠道无效',
  )
  check(
    Array.isArray(row.notes) &&
      positive(row.notes.length, 20) &&
      row.notes.every(
        (s) => typeof s === 'string' && s.trim() && s.length <= 220 && !/[\p{Cc}\p{Bidi_Control}]/u.test(s),
      ),
    '更新说明无效',
  )
}
function service(value) {
  check(
    typeof value === 'string' && /^https:\/\/[a-z0-9.-]+(?:\/ducky)?$/.test(value),
    '服务必须为规范 HTTPS 地址',
  )
  const host = value.slice(8).split('/')[0]
  const labels = host.split('.')
  check(
    host.length <= 253 &&
      labels.length >= 2 &&
      /^[a-z]{2,63}$/.test(labels.at(-1)) &&
      labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
      !/\.(?:localhost|local|internal|lan|home|onion)$/.test(host) &&
      new URL(value).hostname === host,
    '服务域名无效',
  )
}
function validate(payload) {
  shape(payload, ['schema', 'track', 'sequence', 'expires', 'services', 'updates'])
  const { schema, track, sequence, expires, services, updates } = payload
  check(schema === 1 && trackOK(track) && positive(sequence, 2147483647), '清单版本、渠道或序列无效')
  check(
    Number.isSafeInteger(expires) && expires > now() && expires <= now() + 90 * 86400,
    '清单过期或有效期超出 90 天',
  )
  check(
    Array.isArray(services) && services.length <= 2 && new Set(services).size === services.length,
    '服务列表无效',
  )
  services.forEach(service)
  check(
    updates &&
      typeof updates === 'object' &&
      !Array.isArray(updates) &&
      (services.length || Object.keys(updates).length),
    '需要服务地址或更新包',
  )
  for (const [platform, row] of Object.entries(updates)) {
    check(Object.hasOwn(assets, platform), '平台无效')
    shape(row, ['version', 'build', 'track', 'size', 'sha256', 'publishedAt', 'notes'])
    version(row)
    check(
      row.track === track &&
        positive(row.size, 256 * 1024 * 1024) &&
        typeof row.sha256 === 'string' &&
        /^[0-9a-f]{64}$/.test(row.sha256),
      '安装包元数据无效',
    )
    check(
      typeof row.publishedAt === 'string' &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(row.publishedAt) &&
        Number.isFinite(Date.parse(row.publishedAt)) &&
        new Date(row.publishedAt).toISOString().slice(0, 19) === row.publishedAt.slice(0, 19),
      '发布时间无效',
    )
  }
}
function unpack(bytes, expectedTrack, minimum) {
  const outer = parse(bytes)
  shape(outer, ['payload', 'signature'])
  check(
    bytes.length <= maxEnvelope && Buffer.from(JSON.stringify(outer)).equals(bytes),
    '清单须为紧凑单行 JSON',
  )
  const raw = decode(outer.payload)
  check(
    verify('sha256', raw, { key: trustedKey(), padding: constants.RSA_PKCS1_PADDING }, decode(outer.signature)),
    '签名无效',
  )
  const payload = parse(raw)
  validate(payload)
  check(payload.track === expectedTrack && payload.sequence >= minimum, '渠道不符或序列回退')
  return payload
}
async function inspect(platform, row) {
  const folder = directory(directory(directory(root, 'output'), 'github-assets'), tag(row))
  const path = join(folder, assets[platform])
  const info = regular(path, 256 * 1024 * 1024)
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    size += chunk.length
    check(size <= info.size, '读取期间安装包已变化')
    hash.update(chunk)
  }
  const current = lstatSync(path)
  check(
    size === info.size && current.ino === info.ino && current.ctimeMs === info.ctimeMs,
    '读取期间安装包已变化',
  )
  return { size, sha256: hash.digest('hex') }
}
async function pack() {
  directory(root, 'private')
  const config = parse(read(join(privateDir, 'github-feed.json')))
  shape(config, ['track', 'sequence', 'validDays', 'services', 'platforms'])
  const { track, sequence, validDays, services, platforms } = config
  check(
    positive(validDays, 90) &&
      Array.isArray(platforms) &&
      platforms.every((p) => typeof p === 'string' && Object.hasOwn(assets, p)) &&
      new Set(platforms).size === platforms.length,
    '有效期或平台列表无效',
  )
  const updates = {}
  if (platforms.length) {
    const release = parse(read(join(root, 'release.json')))
    version(release)
    check(release.track === track, '渠道必须匹配 release.json')
    const publishedAt = new Date().toISOString()
    for (const platform of platforms) {
      updates[platform] = {
        version: release.version,
        build: release.build,
        track,
        ...(await inspect(platform, release)),
        publishedAt,
        notes: release.notes,
      }
    }
  }
  const payload = { schema: 1, track, sequence, expires: now() + 86400 * validDays, services, updates }
  validate(payload)
  const raw = Buffer.from(JSON.stringify(payload))
  const key = createPrivateKey(read(pem))
  const signature = sign('sha256', raw, { key, padding: constants.RSA_PKCS1_PADDING })
  const envelope = Buffer.from(JSON.stringify({ payload: encode(raw), signature: encode(signature) }))
  unpack(envelope, track, sequence)
  const out = directory(directory(root, 'output', true), 'github-feed', true)
  const ledger = directory(privateDir, 'github-feed-history', true)
  const lock = join(ledger, track + '.lock')
  writeFileSync(lock, 'signing', { flag: 'wx' })
  try {
    const prefix = 'ducky-' + track + '-'
    for (const file of [...readdirSync(ledger), ...readdirSync(out)]) {
      if (file.startsWith(prefix) && /^\d+\.json$/.test(file.slice(prefix.length))) {
        check(sequence > Number(file.slice(prefix.length, -5)), '序列号必须高于同渠道所有历史清单')
      }
    }
    const file = prefix + sequence + '.json'
    check(!existsSync(join(out, file)), '拒绝覆盖已有清单')
    writeFileSync(
      join(ledger, file),
      JSON.stringify({ sequence, sha256: createHash('sha256').update(envelope).digest('hex') }),
      { flag: 'wx', mode: 0o600 },
    )
    writeFileSync(join(out, file), envelope, { flag: 'wx' })
    console.log('已签名 output/github-feed/' + file)
    for (const platform of platforms) console.log(tag(updates[platform]), assets[platform])
  } finally {
    unlinkSync(lock)
  }
}
async function main([action, track, file, minimum = '1', flag]) {
  if (minimum === '--assets' && flag === undefined) {
    flag = minimum
    minimum = '1'
  }
  if (process.argv.length === 3 && action === 'init') return init()
  if (process.argv.length === 3 && action === 'sign') return pack()
  if (
    action === 'verify' &&
    trackOK(track) &&
    file &&
    positive(Number(minimum), 2147483647) &&
    (!flag || flag === '--assets') &&
    process.argv.length <= 7
  ) {
    const feed = unpack(read(file, maxEnvelope), track, Number(minimum))
    if (flag)
      for (const [platform, row] of Object.entries(feed.updates)) {
        const actual = await inspect(platform, row)
        check(actual.sha256 === row.sha256 && actual.size === row.size, '安装包内容不符')
      }
    console.log(
      '验证通过',
      track,
      feed.sequence,
      '服务数',
      feed.services.length,
      '平台',
      Object.keys(feed.updates).join(','),
      flag ? '已核验安装包' : '仅核验清单',
    )
    return
  }
  throw new Error('用法：node tools/github-feed.mjs init | sign | verify <track> <file> [最低序列] [--assets]')
}
main(process.argv.slice(2)).catch((error) => {
  console.error(error.code ? '操作失败 ' + error.code : error.message)
  process.exitCode = 1
})
