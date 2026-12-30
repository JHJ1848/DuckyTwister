import { statfsSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

// No request path, identity, headers, query, body or raw exception is retained.
export function monitoring(db, directory) {
  const pageSize = db.prepare('PRAGMA page_size').get().page_size
  const maxPages = db.prepare('PRAGMA max_page_count').get().max_page_count
  const pages = db.prepare('PRAGMA page_count')
  const reusable = db.prepare('PRAGMA freelist_count')
  const probe = db.prepare('SELECT 1 FROM rooms WHERE id = ?')
  let requests = 0, pending = 0, failed = 0, rejected = 0, limited = 0, interrupted = 0, slow = 0, longest = 0
  let nextCheck = 0
  let space = { ok: false, databaseUsedPct: 0, diskFreeMiB: 0 }

  function start(response) {
    const at = performance.now()
    pending++
    response.once('close', () => {
      pending--
      requests++
      const ms = performance.now() - at
      if (!response.writableFinished) interrupted++
      else if (response.statusCode >= 500) failed++
      else if (response.statusCode === 429) limited++
      else if (response.statusCode >= 400) rejected++
      if (ms > 1000) slow++
      longest = Math.max(longest, Math.ceil(ms))
    })
  }
  function storage(plazaId) {
    if (performance.now() < nextCheck) return space
    nextCheck = performance.now() + 5000
    try {
      const { bsize, bavail } = statfsSync(directory)
      const diskFreeMiB = Math.floor(bavail * bsize / (1024 * 1024))
      const usedPages = pages.get().page_count - reusable.get().freelist_count
      const databaseUsedPct = Math.floor(100 * usedPages / maxPages)
      const ok = Boolean(probe.get(plazaId)) && usedPages < maxPages && diskFreeMiB > 8
      space = { ok, databaseUsedPct, diskFreeMiB }
    } catch {
      space = { ok: false, databaseUsedPct: null, diskFreeMiB: null }
    }
    return space
  }
  function snapshot(plazaId, online) {
    const stats = storage(plazaId)
    return {
      type: 'service', uptimeSeconds: Math.floor(process.uptime()), online,
      requests, pending, failed, rejected, limited, interrupted, slow, longestMs: longest,
      rssMiB: Math.ceil(process.memoryUsage().rss / 1048576),
      ...stats, alert: !stats.ok || stats.databaseUsedPct >= 85 || stats.diskFreeMiB < 256,
    }
  }
  return { start, storage, snapshot }
}
