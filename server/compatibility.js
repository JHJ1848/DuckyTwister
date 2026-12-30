import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { upgrade, versionOK } from './updates.js'

const architectures = new Map([
  ['windows', ['x64', 'arm64', 'x86']],
  ['android', ['universal']],
  ['web', ['universal']],
  ['ios', ['universal']],
])
const validLane = (platform, arch, track) =>
  architectures.get(platform)?.includes(arch) && ['beta', 'stable', 'dev'].includes(track)
const integer = n => Number.isInteger(n) && n > 0 && n <= 65535
const decimal = s => typeof s === 'string' && integer(Number(s)) && String(Number(s)) === s
const lane = client => [client.platform, client.arch, client.track].join('/')
const defaults = { minBuild: 1, protocolMin: 1, protocolMax: 5, disabled: [], rollout: 100 }
const empty = { missing: 'allow', rules: new Map() }

function validate(ok) {
  if (!ok) throw new Error('Invalid compatibility policy')
}
function shape(value, names) {
  validate(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => names.includes(key)))
}
function parsePolicy(raw) {
  const doc = JSON.parse(raw)
  shape(doc, ['schema', 'missing', 'rules'])
  validate(doc.schema === 1 && ['allow', 'block'].includes(doc.missing) && Array.isArray(doc.rules))
  const rules = new Map()
  for (const row of doc.rules) {
    shape(row, ['platform', 'arch', 'track', 'target', ...Object.keys(defaults)])
    const r = { ...defaults, ...row }
    validate(validLane(r.platform, r.arch, r.track) && !rules.has(lane(r)))
    validate(integer(r.minBuild) && integer(r.protocolMin) && integer(r.protocolMax) &&
      r.protocolMin <= r.protocolMax && Array.isArray(r.disabled) && r.disabled.every(integer) &&
      Number.isInteger(r.rollout) && r.rollout >= 0 && r.rollout <= 100)
    if (r.target !== undefined) {
      shape(r.target, ['build', 'sha256', 'protocol'])
      validate(integer(r.target.build) && typeof r.target.sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(r.target.sha256) && integer(r.target.protocol) &&
        r.target.protocol >= r.protocolMin && r.target.protocol <= r.protocolMax &&
        r.target.build >= r.minBuild && !r.disabled.includes(r.target.build))
    }
    rules.set(lane(r), r)
  }
  return { missing: doc.missing, rules }
}

function matchesTarget(target, release) {
  return target && release && target.build === release.build && target.sha256 === release.sha256
}
const supportedPackage = c => (c.platform === 'windows' && c.arch === 'x64') || c.platform === 'android'

// Read-only operator preflight. The switch itself stays a separate, explicit
// atomic replacement so the administrator can verify installations first.
export async function checkDraft(directory, updates) {
  const draft = join(directory, 'compatibility.next.json')
  const file = lstatSync(draft)
  validate(file.isFile() && file.size <= 65536 && lstatSync(directory).isDirectory())
  const policy = parsePolicy(readFileSync(draft, 'utf8'))
  const checked = []
  for (const rule of policy.rules.values()) {
    if (!supportedPackage(rule)) {
      validate(!rule.target)
      checked.push({ lane: lane(rule), manual: true })
      continue
    }
    const release = await updates.release(rule.platform, rule.track)
    validate(matchesTarget(rule.target, release))
    checked.push({ lane: lane(rule), build: release.build, sha256: release.sha256 })
  }
  return { missing: policy.missing, checked }
}

function identity(header, instance, ip, version) {
  if (header === undefined) return { issue: 'missing' }
  if (typeof header !== 'string' || header.length > 90) return { issue: 'invalid' }
  const [platform, arch, track, build, protocol, ...rest] = header.split('/')
  if (rest.length || !validLane(platform, arch, track) || !decimal(build) || !decimal(protocol) ||
      (version !== undefined && !versionOK(version))) return { issue: 'invalid' }
  const cohort = /^[a-zA-Z0-9_-]{8,80}$/.test(instance ?? '') ? instance : ip
  const bucket = createHash('sha256').update(String(cohort)).digest().readUInt32BE() % 100
  return { platform, arch, track, build: +build, protocol: +protocol, version, bucket }
}

function query(params, ip) {
  const fields = ['platform', 'arch', 'track', 'build', 'protocol']
  if (!params.size) return identity(undefined)
  if ([...params.keys()].some(k => ![...fields, 'version', 'instance'].includes(k) || params.getAll(k).length !== 1))
    return { issue: 'invalid' }
  return identity(fields.map(k => params.get(k)).join('/'), params.get('instance'), ip, params.get('version') ?? undefined)
}

// The policy is small, read-only and atomically replaced. Only a changed inode
// or timestamp is parsed. A broken replacement never relaxes the last good gate.
export function compatibility(directory, updates) {
  const path = directory && isAbsolute(directory) && join(directory, 'compatibility.json')
  let policy = empty
  let stamp
  let notify
  let timer
  function refresh() {
    if (!path) return
    let next
    try {
      const file = lstatSync(path, { throwIfNoEntry: false, bigint: true })
      if (!file) return
      const signature = [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':')
      if (stamp === signature) return
      stamp = signature
      validate(file.isFile() && file.size <= 65536n && lstatSync(directory).isDirectory())
      next = parsePolicy(readFileSync(path, 'utf8'))
    } catch {
      if (policy !== empty) return
      next = { ...empty, invalid: true }
    }
    policy = next
    notify?.()
  }
  function decide(client) {
    const rule = policy.rules.get(lane(client))
    const applied = rule && client.bucket < rule.rollout ? rule : defaults
    const { minBuild, protocolMin, protocolMax } = applied
    let reason = 'compatible'
    if (policy.invalid) reason = 'policy'
    else if (client.issue) {
      if (client.issue !== 'missing' || policy.missing === 'block') reason = client.issue
    } else if (applied.disabled.includes(client.build)) reason = 'disabled'
    else if (client.build < minBuild) reason = 'minimum'
    else if (client.protocol < protocolMin || client.protocol > protocolMax) reason = 'protocol'
    const { platform = null, arch = null, track = null, build = null, protocol = null } = client
    return {
      status: reason === 'compatible' ? 'compatible' : 'blocked', reason,
      platform, arch, track, build, protocol, minBuild, protocolMin, protocolMax, update: null,
    }
  }

  // Resolve only on a compatibility check or refusal, never on admitted traffic.
  // A withdrawn/invalid package must not be offered, nor lift a known restriction.
  async function resolve(client, result) {
    const snapshot = policy
    const rule = snapshot.rules.get(lane(client))
    const target = rule?.target
    if (!supportedPackage(client) || snapshot.invalid || client.protocol > result.protocolMax ||
        (result.status === 'blocked' && !target)) return result
    const release = await updates.release(client.platform, client.track).catch(() => null)
    refresh()
    if (snapshot !== policy) return decide(client)
    if (!release || release.build <= client.build || rule?.disabled.includes(release.build) ||
        release.build < result.minBuild || (client.version && !upgrade(release, client.version, client.build)) ||
        (target && !matchesTarget(target, release))) return result
    return { ...result, status: result.status === 'blocked' ? 'required' : 'compatible', update: release }
  }
  function watch(fn) {
    notify = fn
    refresh()
    if (path) {
      timer = setInterval(refresh, 1000)
      timer.unref()
    }
    return () => { clearInterval(timer); notify = undefined }
  }
  return { identity, query, watch, refresh, decide, resolve }
}
