// Dedicated, opt-in X source. No API for user-selected accounts or destinations.
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const handle = 'thsottiaux'
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)
const cmp = (a, b) => a.length - b.length || a.localeCompare(b)
function token(path) {
  const value = readFileSync(path, 'utf8').trim()
  if (!/^[!-~]{32,512}$/.test(value)) throw Error('Invalid secret file')
  return value
}
async function checked(res) {
  if (!res.ok) {
    const error = Error('HTTP ' + res.status)
    if (res.status === 429)
      error.delay = Math.min(
        86400000,
        Math.max(60000, (Number(res.headers.get('x-rate-limit-reset')) || Date.now()/1000+900) * 1000 - Date.now() + 5000),
      )
    throw error
  }
  return res.json()
}
export function source(bearer) {
  const get = async (path) =>
    checked(
      await fetch('https://api.x.com/2/' + path, {
        headers: { Authorization: 'Bearer ' + bearer },
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      }),
    )
  return {
    async identify() {
      const { data } = await get('users/by/username/' + handle)
      if (data?.username?.toLowerCase() !== handle || !valid(data.id)) throw Error('Identity mismatch')
      return data.id
    },
    async posts(id, after, next) {
      if (!valid(id)) throw Error('Invalid author')
      const params = new URLSearchParams({
        max_results: after ? '100' : '5',
        exclude: 'replies,retweets',
        'tweet.fields': 'created_at,author_id,referenced_tweets,note_tweet',
      })
      if (after) params.set('since_id', after)
      if (next) params.set('pagination_token', next)
      return get('users/' + id + '/tweets?' + params)
    },
  }
}
export function destination(base, secret) {
  const url = new URL(base)
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['chat', 'localhost', '127.0.0.1'].includes(url.hostname))
    )
  )
    throw Error('Invalid destination')
  url.pathname = url.pathname.replace(/\/$/, '') + '/api/bot/x-relay'
  return async (post) => {
    const result = await checked(
      await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
        body: JSON.stringify(post),
        signal: AbortSignal.timeout(15000),
      }),
    )
    if (result.ok !== true) throw Error('Missing acknowledgment')
    return result
  }
}
export function relay(db, id, api, post) {
  if (!valid(id)) throw Error('Pin X_AUTHOR_ID before starting')
  db.exec('CREATE TABLE IF NOT EXISTS cursor(author TEXT PRIMARY KEY,last TEXT NOT NULL)')
  const load = db.prepare('SELECT last FROM cursor WHERE author=?')
  const save = db.prepare('INSERT OR REPLACE INTO cursor(author,last) VALUES(?,?)')
  return async () => {
    const last = load.get(id)?.last
    let next,
      pages = 0
    const found = new Map()
    do {
      const page = await api.posts(id, last, next)
      if (
        page.errors?.length ||
        !Number.isInteger(page.meta?.result_count) ||
        page.meta.result_count !== (page.data?.length ?? 0)
      )
        throw Error('Partial timeline')
      for (const p of page.data || []) {
        if (p.author_id !== id || !valid(p.id) || !Number.isFinite(Date.parse(p.created_at)))
          throw Error('Unverified post')
        if (last && cmp(p.id, last) <= 0) continue
        found.set(p.id, p)
      }
      next = last ? page.meta.next_token : undefined
      if (++pages >= 10 && next) throw Error('Too many pending posts; manual review required')
    } while (next)
    const keys = [...found.keys()].sort(cmp)
    if (!last) {
      if (!keys.length) throw Error('No baseline; check account before starting')
      save.run(id, keys.at(-1))
      return { baseline: true, sent: 0 }
    }
    let sent = 0
    for (const key of keys) {
      const p = found.get(key)
      if (!(p.referenced_tweets || []).some((ref) => ref.type === 'replied_to' || ref.type === 'retweeted')) {
        const body = (p.note_tweet?.text || p.text || '').replace(/[\p{Bidi_Control}\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu,'').trim()
        if (!body) throw Error('Empty post')
        const chars = Array.from(body)
        await post({
          id: key,
          authorId: id,
          createdAt: p.created_at,
          text: chars.length > 1800 ? chars.slice(0, 1798).join('') + ' …' : body,
        })
        sent++
      }
      save.run(id, key)
      if (sent === 3) break
    }
    return { baseline: false, sent }
  }
}
async function main() {
  const env = process.env
  if (!process.argv.includes('--identify') && env.X_RELAY_ENABLED !== '1') {
    console.log('X listener disabled')
    return
  }
  const api = source(token(env.X_BEARER_FILE || '/run/secrets/x_bearer'))
  const id = await api.identify()
  if (process.argv.includes('--identify')) {
    console.log('@' + handle, id)
    return
  }
  if (env.X_AUTHOR_ID !== id) throw Error('Unexpected X identity')
  const folder = env.X_STATE_DIR || '/var/lib/x-relay'
  mkdirSync(folder, { mode: 0o700, recursive: true })
  const db = new DatabaseSync(join(folder, 'relay.sqlite'))
  const sync = relay(
    db,
    id,
    api,
    destination(
      env.TIBO_SERVER || 'http://chat:47831',
      token(env.X_RELAY_TOKEN_FILE || '/run/secrets/x_relay_token'),
    ),
  )
  const period = Math.min(86400,Math.max(60, Number(env.X_INTERVAL_SECONDS) || 300)) * 1000
  let errors = 0,
    verified = Date.now()
  do {
    let wait = period
    try {
      if (Date.now() - verified > 86400000) {
        if ((await api.identify()) !== id) throw Error('Identity changed')
        verified = Date.now()
      }
      const result = await sync()
      if (result.sent || result.baseline) console.log(JSON.stringify(result))
      errors = 0
    } catch (e) {
      console.error('X relay paused for retry', e.message.startsWith('HTTP ') ? e.message : 'sync error')
      wait = e.delay || Math.min(3600000, period * 2 ** Math.min(6, ++errors))
      if (process.argv.includes('--once')) process.exitCode = 1
    }
    if (process.argv.includes('--once')) break
    await sleep(wait)
  } while (true)
  db.close()
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error('X relay did not start. Check source, credentials and author pin.')
    process.exitCode = 1
  })
