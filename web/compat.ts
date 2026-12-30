import { useSyncExternalStore } from 'react'
import { build, cache, defaultServer, native, track, uuid, version } from './model'

const platform = ['android', 'windows', 'ios'].includes(native) ? native : 'web'
const arch = platform === 'windows' ? 'x64' : 'universal'
const protocol = 5
const client = [platform, arch, track, build, protocol].join('/')
const instanceKey = 'update-cohort'
let instance = cache.get(instanceKey, '')
if (!/^[a-z0-9-]{36}$/i.test(instance)) {
  instance = uuid()
  cache.set(instanceKey, instance)
}
const key = () => 'compat:v1:' + defaultServer + ':' + client
type Decision = {
  status: 'compatible' | 'required' | 'blocked' | 'unknown'
  reason: string
  minBuild?: number
  update?: unknown
}
const listeners = new Set<() => void>()
let current: Decision = { status: 'unknown', reason: 'network' }
let epoch = 0,
  checked = 0,
  lastGood = 0
let inFlight: Promise<Decision> | undefined
let initialized = false
let locked = false
export const snapshot = () => current
export const canUseOffline = () => !locked && lastGood > 0 && current.status === 'unknown'
export const allowed = () => current.status === 'compatible'
export function observe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export const usePolicy = () => useSyncExternalStore(observe, snapshot)
function publish(result: Decision) {
  current = result
  if (result.status === 'blocked' || result.status === 'required') {
    locked = true
    // A cached refusal survives restarts. Never install from a cached decision.
    cache.set(key(), true)
  } else if (result.status === 'compatible') {
    if (locked) cache.remove(key())
    locked = false
    lastGood = Date.now()
  }
  listeners.forEach((f) => f())
  return result
}
function valid(reply: any): reply is Decision {
  const integer = (n: number) => Number.isInteger(n) && n > 0 && n <= 65535
  return (
    reply?.platform === platform &&
    reply.arch === arch &&
    reply.build === build &&
    reply.track === track &&
    reply.protocol === protocol &&
    integer(reply.minBuild) &&
    integer(reply.protocolMin) &&
    integer(reply.protocolMax) &&
    reply.protocolMin <= reply.protocolMax &&
    ((reply.status === 'compatible' &&
      reply.reason === 'compatible' &&
      reply.minBuild <= build &&
      reply.protocolMin <= protocol &&
      reply.protocolMax >= protocol) ||
      (['required', 'blocked'].includes(reply.status) &&
        ['policy', 'minimum', 'disabled', 'protocol', 'missing', 'invalid'].includes(reply.reason)))
  )
}
function unknown(reason: string) {
  if (locked) return publish({ status: 'blocked', reason: 'recheck' })
  return publish({ status: 'unknown', reason })
}
export function refused(reply: unknown) {
  epoch++
  checked = 0
  if (valid(reply) && reply.status !== 'compatible') publish(reply)
  else publish({ status: 'blocked', reason: 'recheck' })
}
const options: RequestInit = {
  credentials: 'omit',
  referrerPolicy: 'no-referrer',
  cache: 'no-store',
  redirect: 'error',
}
async function probe() {
  const requestEpoch = epoch
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 4800)
  const get = (p: string) => fetch(defaultServer + p, { ...options, signal: abort.signal })
  try {
    const q = new URLSearchParams({
      platform,
      arch,
      track,
      version,
      build: String(build),
      protocol: String(protocol),
      instance,
    })
    const r = await get('/api/compatibility?' + q)
    if (requestEpoch !== epoch) return current
    if (!locked && [401, 404, 405].includes(r.status) && !cache.get('modern:' + defaultServer, false)) {
      // A 404 alone may be a proxy failure. Only downgrade to a known pre-gate service.
      const [meta, health] = await Promise.all([get('/build.json'), get('/api/health')])
      const b = await meta.json(),
        h = await health.json()
      if (requestEpoch !== epoch) return current
      if (
        meta.ok &&
        health.ok &&
        h?.ok === true &&
        (/^0\.[0-5]\.\d+$/.test(b?.version) ||
          (b?.version === '0.6.0' && Number.isInteger(b.build) && b.build > 0 && b.build < 109))
      )
        return publish({ status: 'compatible', reason: 'legacy' })
    }
    const item = await r.json().catch(() => null)
    if (requestEpoch !== epoch) return current
    if (!r.ok || !valid(item)) return unknown(r.status >= 500 ? 'network' : 'invalid')
    cache.set('modern:' + defaultServer, true)
    return publish(item)
  } catch {
    if (requestEpoch !== epoch) return current
    return unknown('network')
  } finally {
    clearTimeout(timer)
  }
}
export function checkPolicy(force = false): Promise<Decision> {
  if (!initialized) {
    initialized = true
    locked = cache.get(key(), false)
  }
  if (inFlight) return inFlight
  if (!force && allowed() && Date.now() >= checked && Date.now() - checked < 20000)
    return Promise.resolve(current)
  inFlight = probe().finally(() => {
    checked = Date.now()
    inFlight = undefined
  })
  return inFlight
}
export async function admit(refresh = false) {
  if (!initialized) await checkPolicy()
  if (!allowed() && !inFlight) throw Error('Compatibility pending')
  if (inFlight || refresh || Date.now() - lastGood > 120000 || Date.now() < lastGood) await checkPolicy(refresh)
  if (!allowed()) throw Error('Compatibility pending')
}
export function transportHeaders(): Record<string, string> {
  return current.reason === 'legacy' ? {} : { 'X-Ducky-Client': client, 'X-Ducky-Instance': instance }
}
export const socketQuery = () =>
  current.reason === 'legacy' ? '' : '?' + new URLSearchParams({ client, instance })
export async function businessFetch(url: string, init: RequestInit = {}) {
  await admit(/\/api\/(?:login|register|registration\/email-code|password\/reset)$/.test(url))
  const headers = new Headers(init.headers)
  for (const [k, v] of Object.entries(transportHeaders())) headers.set(k, v)
  if (!allowed()) throw Error('Compatibility pending')
  const result = await fetch(url, { ...init, headers })
  if (result.status === 426)
    refused(
      await result
        .clone()
        .json()
        .catch(() => null),
    )
  return result
}
