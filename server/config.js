import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

// Only these runtime settings belong to this process. Never load cloud or signing files.
export function runtimeConfig(source = new URL('../private/server.env', import.meta.url), env = process.env) {
  let local = {}
  try {
    local = parseEnv(readFileSync(source, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const get = key => env[key] ?? local[key]
  return {
    registration: get('REGISTRATION') ?? 'open',
    invite: get('REGISTER_INVITE') ?? '',
    maxMiB: Number(get('MAX_DB_MIB') ?? 2048),
  }
}
