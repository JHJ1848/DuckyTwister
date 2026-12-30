import { cache, track, native, production, defaultServer, selectService } from './model'

export const independent =
  production && (native === 'windows' || native === 'android') && defaultServer.startsWith('https://')
const repo = 'JHJ1848/DuckyTwister'
const key = 'distribution:v1:' + track
const endpoint = 'https://api.github.com/repos/' + repo + '/releases/tags/ducky-' + track
const settings: RequestInit = {
  cache: 'no-store',
  credentials: 'omit',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
}
const compiled = defaultServer
type Feed = {
  sequence: number
  expires: number
  services: string[]
  updates: Record<string, unknown>
  envelope: string
}
let pinned: Feed | undefined
let fetched = 0
let changed = false
export const restartNeeded = () => changed
export function assetLink(version: string, build: number) {
  return (
    'https://github.com/' +
    repo +
    '/releases/download/v' +
    version +
    '-' +
    track +
    '.' +
    build +
    '/' +
    (native === 'windows' ? 'DuckyTwister-Windows-x64.exe' : 'DuckyTwister-Android.apk')
  )
}
function bytes(str: string) {
  if (typeof str !== 'string' || !str) throw Error('Invalid encoding')
  const raw = atob(str)
  if (btoa(raw) !== str) throw Error('Invalid encoding')
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}
function validBase(base: unknown) {
  if (typeof base !== 'string' || base.length > 270) return false
  const u = new URL(base)
  return (
    u.hostname.length <= 253 &&
    !/\.(?:localhost|local|internal|lan|home|onion)$/.test(u.hostname) &&
    u.protocol === 'https:' &&
    !u.port &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(u.hostname) &&
    (base === u.origin || base === u.origin + '/ducky')
  )
}
async function verify(envelope: string): Promise<Feed> {
  if (typeof envelope !== 'string' || envelope.length > 48000) throw Error('Invalid envelope')
  const { payload, signature } = JSON.parse(envelope)
  if (JSON.stringify({ payload, signature }) !== envelope) throw Error('Noncanonical envelope')
  const body = bytes(payload)
  const key = await crypto.subtle.importKey(
    'spki',
    bytes(__DUCKY_FEED_KEY__),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(signature), body)))
    throw Error('Invalid signature')
  const info = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  const { sequence, expires, services, updates } = info
  if (
    info.schema !== 1 ||
    info.track !== track ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    sequence > 2147483647 ||
    !Number.isSafeInteger(expires) ||
    expires < 1 ||
    expires > Date.now() / 1000 + 90 * 86400 + 300 ||
    !Array.isArray(services) ||
    services.length > 2 ||
    !services.every(validBase) ||
    new Set(services).size !== services.length ||
    !updates ||
    typeof updates !== 'object' ||
    Array.isArray(updates) ||
    (!services.length && !Object.keys(updates).length) ||
    Object.keys(updates).some((k) => !['windows', 'android'].includes(k))
  )
    throw Error('Invalid feed')
  return { sequence, expires, services, updates, envelope }
}
declare const __DUCKY_FEED_KEY__: string
export class InvalidFeed extends Error {}
const fresh = (feed?: Feed): boolean => !!feed && feed.expires > Date.now() / 1000
async function readFeed(signal: AbortSignal) {
  const response = await fetch(endpoint, { ...settings, signal })
  if (!response.ok) throw Error('Feed unavailable')
  try {
    const data = await response.json()
    if (data.tag_name !== 'ducky-' + track || data.draft !== false) throw Error()
    const next = await verify(data.body.trim())
    if (
      !fresh(next) ||
      (pinned &&
        (next.sequence < pinned.sequence ||
          (next.sequence === pinned.sequence && next.envelope !== pinned.envelope)))
    )
      throw Error()
    if (signal.aborted) throw signal.reason
    cache.set(key, next.envelope)
    pinned = next
    fetched = Date.now()
    changed = next.services.length ? !next.services.includes(defaultServer) : compiled !== defaultServer
    return next
  } catch (e) {
    if (signal.aborted) throw e
    throw new InvalidFeed()
  }
}
async function bounded<T>(action: (signal: AbortSignal) => Promise<T>, ms: number, outer?: AbortSignal) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (outer?.aborted) cancel()
  outer?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, ms)
  try {
    return await action(controller.signal)
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', cancel)
  }
}
export async function checkFeed(signal: AbortSignal, manual: boolean) {
  if (!manual && fresh(pinned) && Date.now() - fetched < 60000) return pinned
  try {
    return await bounded(readFeed, 4500, signal)
  } catch (e) {
    if (e instanceof InvalidFeed || signal.aborted) throw e
    if (fresh(pinned)) return pinned
    if (pinned?.services.length || defaultServer !== compiled || (!pinned && cache.get(key, ''))) throw e
    return undefined
  }
}
async function reachable(base: string) {
  try {
    return await bounded(async (signal) => {
      const r = await fetch(base + '/api/health', { ...settings, signal })
      return r.ok && (await r.json()).ok === true
    }, 1700)
  } catch {
    return false
  }
}
// Only switch before React creates a Remote. Never rebind in-flight sessions.
export async function bootstrapService() {
  if (!independent) return true
  const saved = cache.get<string>(key, '')
  if (saved)
    try {
      pinned = await verify(saved)
    } catch {
      /* An unreadable cache can never supply a URL. */
    }
  const invalidCache = !!saved && !pinned
  const previous = pinned?.services[0] || compiled
  const probe = !invalidCache && (!pinned || fresh(pinned)) ? reachable(previous) : Promise.resolve(false)
  const last = cache.get(key + ':checked', 0)
  const due =
    Date.now() - last > (pinned ? 6 * 3600000 : 900000) || last > Date.now() || (!!pinned && !fresh(pinned))
  const load = async () => {
    try {
      await bounded(readFeed, 2700)
      cache.set(key + ':checked', Date.now())
    } catch {
      if (!pinned) cache.set(key + ':checked', Date.now())
    }
  }
  if (due) await load()
  else if (!(await probe)) await load()
  if ((invalidCache && !pinned) || (pinned?.services.length && !fresh(pinned))) return false
  const routes = pinned?.services.length ? pinned.services : [compiled]
  const primary = routes[0]
  const useBackup =
    routes.length === 2 &&
    !(await (primary === previous ? probe : reachable(primary))) &&
    (await reachable(routes[1]))
  selectService(useBackup ? routes[1] : primary)
  changed = false
  return true
}

export function authorizedRoute() {
  if (defaultServer === compiled) return {}
  if (!pinned || !fresh(pinned) || !pinned.services.includes(defaultServer)) throw Error('Route expired')
  return { source: 'server', origin: defaultServer, envelope: pinned.envelope }
}
