import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { HttpError } from './input.js'

const tracks = ['stable', 'beta', 'dev']
const platforms = ['windows', 'android']
const maxManifest = 64 * 1024
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const versionOK = value => typeof value === 'string' &&
  /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(value) && value.split('.').every(n => +n <= 65535)
const buildOK = n => Number.isInteger(n) && n >= 1 && n <= 65535
const invalid = () => { throw new HttpError(503, 'UPDATE_INVALID', '更新清单或安装包未通过完整性检查') }
const missing = () => { throw new HttpError(404, 'NOT_FOUND', '更新包不存在或已撤回') }
const badRequest = () => { throw new HttpError(400, 'UPDATE_QUERY', '更新请求参数错误') }
const extension = platform => platform === 'windows' ? '.exe' : '.apk'
const allowedKeys = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key))
const stamp = info => [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':')

function metadata(row, track) {
  if (!plain(row)) invalid()
  const { version, size, sha256, build, publishedAt, notes } = row
  if (!versionOK(version) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) || size < 1 || size > 256 * 1024 * 1024) invalid()
  if (!track) return { version, size, sha256 }
  if (!buildOK(build) || row.track !== track || typeof publishedAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(publishedAt) ||
      !Number.isFinite(Date.parse(publishedAt)) || !Array.isArray(notes) || !notes.length || notes.length > 20 ||
      notes.some(line => typeof line !== 'string' || !line.trim() || line.length > 220 || /[\p{Cc}\p{Bidi_Control}]/u.test(line)))
    invalid()
  return { version, build, track, size, sha256, publishedAt, notes }
}

// Only fixed names derived from validated values may be served. No paths/URLs in the manifest.
function entry(row, platform, track) {
  const item = metadata(row, track)
  const name = item.version + (track ? '.' + item.build : '') + extension(platform)
  return { item, name, file: 'DuckyTwister-' + (track ? track + '-' : '') + name }
}

function parse(raw) {
  const manifest = JSON.parse(raw)
  if (!plain(manifest)) invalid()
  if (!Object.hasOwn(manifest, 'schema')) {
    if (!allowedKeys(manifest, platforms)) invalid()
    return { legacy: true, legacyTrack: 'stable', tracks: { stable: manifest } }
  }
  if (manifest.schema !== 2 || !allowedKeys(manifest.tracks, tracks) ||
      !['stable', 'beta'].includes(manifest.legacyTrack ?? 'stable')) invalid()
  for (const bucket of Object.values(manifest.tracks)) {
    if (!allowedKeys(bucket, [...platforms, 'rollout']) || ![0, 100].includes(bucket.rollout ?? 100)) invalid()
  }
  if (manifest.revoked !== undefined && !Array.isArray(manifest.revoked)) invalid()
  return { legacy: false, legacyTrack: manifest.legacyTrack ?? 'stable', tracks: manifest.tracks, revoked: manifest.revoked }
}

export function upgrade(candidate, current, build) {
  const parts = current.split('.').map(Number)
  for (const [i, n] of candidate.version.split('.').map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i] && (!candidate.build || candidate.build > build)
  }
  return candidate.build > build
}

// Keep the v1 deployment's existing startup integrity guard. A v2 update outage
// must not stop chat, including when the read-only mount is still being populated.
function verifyLegacy(directory, manifest) {
  if (!directory || !isAbsolute(directory)) return
  let data
  try {
    const info = lstatSync(manifest)
    if (!lstatSync(directory).isDirectory() || !info.isFile() || info.size > maxManifest) return
    data = parse(readFileSync(manifest, 'utf8'))
  } catch { return }
  if (!data.legacy) return
  try {
    for (const platform of platforms) {
      const row = data.tracks.stable[platform]
      if (!row) continue
      const { file, item } = entry(row, platform)
      const path = join(directory, file)
      const info = lstatSync(path)
      if (!info.isFile() || info.size !== item.size) invalid()
      const fd = openSync(path, 'r')
      try {
        const hash = createHash('sha256')
        const buf = Buffer.allocUnsafe(128 * 1024)
        let n
        while ((n = readSync(fd, buf))) hash.update(buf.subarray(0, n))
        if (hash.digest('hex') !== item.sha256) invalid()
      } finally { closeSync(fd) }
    }
  } catch { invalid() }
}

export function publishedUpdates(directory) {
  const manifest = directory && join(directory, 'latest.json')
  verifyLegacy(directory, manifest)
  const verified = new Map()

  async function index() {
    try {
      if (!isAbsolute(directory) || !(await lstat(directory)).isDirectory()) invalid()
      const info = await lstat(manifest)
      if (!info.isFile() || info.size > maxManifest) invalid()
      const fd = await open(manifest, 'r')
      try {
        if ((await fd.stat()).size > maxManifest) invalid()
        return parse(await fd.readFile('utf8'))
      } finally { await fd.close() }
    } catch (e) {
      if (e.code === 'ENOENT') throw new HttpError(503, 'UPDATE_MISSING', '未找到更新目录或清单')
      invalid()
    }
  }

  // Reopen the pointer on every check. Deduplicate streaming hashes per platform,
  // never hold a whole installer in memory or block the chat thread during rollout.
  async function checkedFile(key, release) {
    const path = join(directory, release.file)
    let handle
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.size !== release.item.size) invalid()
      handle = await open(path, 'r')
      const fingerprint = stamp(info)
      if (stamp(await handle.stat()) !== fingerprint) invalid()
      const identity = release.file + ':' + release.item.sha256 + ':' + fingerprint
      let record = verified.get(key)
      if (record?.identity !== identity) {
        const check = async () => {
          const hash = createHash('sha256')
          for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) hash.update(chunk)
          if (hash.digest('hex') !== release.item.sha256) invalid()
        }
        record = { identity, ready: check() }
        verified.set(key, record)
      }
      await record.ready
      if (stamp(await handle.stat()) !== fingerprint || stamp(await lstat(path)) !== fingerprint) invalid()
      return handle
    } catch {
      // Keep a failed digest for this exact file identity. Otherwise every
      // blocked client would hash the same broken installer again on retry.
      await handle?.close()
      invalid()
    }
  }

  // Compatibility checks use exactly the active schema-2 download, including
  // channel rollout, revocations and the streaming digest check used by route().
  async function release(platform, track) {
    if (!directory || !platforms.includes(platform) || !tracks.includes(track)) return null
    const data = await index()
    const bucket = data.tracks[track]
    if (data.legacy || !bucket || bucket.rollout === 0 || !Object.hasOwn(bucket, platform)) return null
    const candidate = entry(bucket[platform], platform, track)
    if (data.revoked?.includes(track + '-' + candidate.item.build)) return null
    const fd = await checkedFile(track + ':' + platform, candidate)
    await fd.close()
    return candidate.item
  }

  async function route(path, params, response, send) {
    response.setHeader('Cache-Control', 'private, no-store, max-age=0')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    const match = /^\/api\/updates\/(windows|android)(?:\/(?:(stable|beta|dev)\/)?([\d.]+\.(?:exe|apk)))?$/.exec(path)
    if (!match) missing()
    const [, platform, branch, download] = match
    const legacy = !branch && !params.size
    const track = branch ?? params.get('track')
    const installed = params.get('version')
    const code = params.get('build')
    if (download && params.size) badRequest()
    if (!legacy && !download && (params.size !== 3 || !tracks.includes(track) || !versionOK(installed) ||
        !buildOK(Number(code)) || String(Number(code)) !== code)) badRequest()
    const unavailable = status => {
      if (download) missing()
      return send(response, legacy ? {update:null} : {status, update:null})
    }
    if (!directory) return unavailable('disabled')
    const data = await index()
    const selected = legacy ? data.legacyTrack : track
    const bucket = data.tracks[selected]
    if (!bucket || bucket.rollout === 0 || !Object.hasOwn(bucket, platform)) return unavailable('empty')
    const release = entry(bucket[platform], platform, data.legacy ? null : selected)
    if (data.revoked?.includes(selected + '-' + release.item.build)) return unavailable('empty')
    const {version, size, sha256} = release.item
    if (download && data.legacy && !legacy) missing()
    if (download && download !== (legacy ? version + extension(platform) : release.name)) missing()
    const fd = await checkedFile(selected + ':' + platform, release)
    try {
      if (!download) {
        if (legacy) return send(response, { update: { version, size, sha256 } })
        if (!upgrade(release.item, installed, Number(code))) return unavailable('current')
        if (data.legacy) return unavailable('legacy')
        return send(response, { status: 'available', update: release.item })
      }
      response.setHeader('Content-Type','application/octet-stream')
      response.setHeader('Content-Disposition','attachment; filename="' + release.file + '"')
      response.setHeader('Content-Length', size)
      await pipeline(fd.createReadStream({ autoClose:false, start:0 }), response)
    } finally { await fd.close() }
  }
  return { route, release }
}
