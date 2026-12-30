import { readFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function config(env = process.env) {
  const defaults = JSON.parse(readFileSync(new URL('./defaults.json', import.meta.url), 'utf8'))
  const positive = (key, fallback, max) => {
    const n = Number(env[key] ?? fallback)
    if (!Number.isFinite(n) || n < 0 || n > max) throw Error('Invalid setting: ' + key)
    return n
  }
  const data = env.TIBO_DATA || join(homedir(), '.tibo')
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const server = new URL(env.TIBO_SERVER || 'http://127.0.0.1:47831')
  if (
    !['http:', 'https:'].includes(server.protocol) ||
    server.username ||
    server.password ||
    server.pathname !== '/' ||
    server.search ||
    server.hash
  )
    throw Error('Invalid TIBO_SERVER')
  const readSecret = (name) => {
    const path = env[name + '_FILE']
    return (path ? readFileSync(path, 'utf8') : env[name] || '').trim()
  }
  const modelEnabled = (env.TIBO_MODEL_ENABLED ?? String(defaults.modelEnabled)) === 'true'
  return {
    data,
    server,
    token() {
      const value = readSecret('TIBO_TOKEN')
      if (!/^[!-~]{32,256}$/.test(value)) throw Error('Missing or invalid bot credential')
      return value
    },
    apiKey: () => (modelEnabled ? readSecret('OPENAI_API_KEY') : ''),
    modelEnabled,
    dailyTokens: Math.floor(positive('TIBO_DAILY_TOKENS', defaults.dailyTokens, 1e8)),
    dailyUsd: positive('TIBO_DAILY_USD', defaults.dailyUsd, 1e4),
    inputRate: positive('TIBO_INPUT_USD_PER_MTOK', 0, 1e5),
    outputRate: positive('TIBO_OUTPUT_USD_PER_MTOK', 0, 1e5),
    perUser: Math.floor(positive('TIBO_USER_RPM', defaults.maxPerUserMinute, 300)),
    global: Math.floor(positive('TIBO_GLOBAL_RPM', defaults.maxGlobalMinute, 3000)),
    retentionDays: Math.max(1, positive('TIBO_RETENTION_DAYS', defaults.retentionDays, 90)),
  }
}
