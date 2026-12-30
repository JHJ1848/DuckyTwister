import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { isIP } from 'node:net'
import { join } from 'node:path'

// Shared by the release build and the service. Never infer a destination from
// HTTP Host, a saved preview login, or cloud credentials on the build machine.
export function releaseOrigin(raw) {
  let url
  try { url = new URL(raw) } catch { /* Report a fixed error, never a raw value. */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash || ![url.origin, url.origin + '/'].includes(raw) ||
    isIP(url.hostname) || !url.hostname.includes('.') || url.hostname.length > 253 ||
    url.hostname.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
    /(?:^|\.)(?:localhost|local|internal|invalid|test|example|example\.(?:org|net|com))$/.test(url.hostname))
    throw new Error('PUBLIC_ORIGIN 需要公开的 HTTPS 域名，不允许账号、路径或参数')
  return url.origin
}

// Dedicated browser builds use the current HTTPS site. Native builds pin the full endpoint.
export function validateWebBuild(build, version, endpoint) {
  const sameOrigin = build.channel === 'server' && build.origin === ''
  const pinned = ['candidate', 'release'].includes(build.channel) && build.origin === endpoint
  if (build.version !== version || (!sameOrigin && !pinned))
    throw new Error('客户端渠道、版本或公开路径不匹配')
}

export function validateDeployment(env, mail) {
  const mode = env.DEPLOYMENT_MODE || (env.NODE_ENV === 'production' ? 'production' : 'local')
  if (!['local', 'test', 'production'].includes(mode)) throw new Error('DEPLOYMENT_MODE 不正确')
  if (!['0', '1'].includes(env.TRUST_PROXY ?? '0')) throw new Error('TRUST_PROXY 不正确')
  if (mode === 'production') {
    const origin = releaseOrigin(env.PUBLIC_ORIGIN)
    if (mail.mode !== 'smtp' && !(env.REGISTRATION === 'closed' && mail.mode === 'disabled' && env.ALLOW_LOGIN_ONLY === '1'))
      throw new Error('正式环境需要配置 SMTP，未配置时仅可显式启用关闭注册的登录模式')
    if (!['open', 'closed'].includes(env.REGISTRATION)) throw new Error('请显式设置 REGISTRATION')
    if (env.TRUST_PROXY !== '1') throw new Error('正式服务需要由受信任的 HTTPS 反向代理转发')
    if (env.PUBLIC_PATH && env.PUBLIC_PATH !== '/ducky') throw new Error('PUBLIC_PATH 仅支持 /ducky 或留空')
    return { mode, origin }
  }
  const localHost = ['127.0.0.1', '::1', 'localhost'].includes(env.HOST ?? '127.0.0.1')
  if (!localHost && mode === 'local') throw new Error('本机模式限回环监听')
  if (env.TRUST_PROXY === '1' || (env.PUBLIC_ORIGIN && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(env.PUBLIC_ORIGIN)))
    throw new Error('测试和本机模式禁止对外代理或公开地址')
  if (mode === 'test' && mail.mode !== 'disabled') throw new Error('容器测试需要禁用发信')
  return {mode, origin: env.PUBLIC_ORIGIN || ''}
}

// Only these runtime settings belong to this process. Never load cloud or signing files.
export function runtimeConfig(source = new URL('../private/server.env', import.meta.url), env = process.env) {
  let local = {}
  if (env.NODE_ENV !== 'production' && env.DEPLOYMENT_MODE !== 'production') {
    try {
      local = parseEnv(readFileSync(source, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const get = key => env[key] ?? local[key]
  const raw = get('MODERATOR_IDS')?.trim() ?? ''
  const ids = raw ? raw.split(',').map(id => id.trim()) : []
  if (ids.some(id => !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))))
    throw new Error('MODERATOR_IDS 需要以逗号分隔的正整数')
  return {
    ...(ids.length ? { moderatorIds: [...new Set(ids.map(Number))] } : {}),
    registration: get('REGISTRATION') ?? 'open',
    invite: get('REGISTER_INVITE') ?? '',
    maxMiB: Number(get('MAX_DB_MIB') ?? 2048),
  }
}

export function mailConfig(env = process.env, fallback = 'disabled') {
  let local = {}
  if (env.CREDENTIALS_DIRECTORY) {
    try {
      local = parseEnv(readFileSync(join(env.CREDENTIALS_DIRECTORY, 'mail.env'), 'utf8'))
    } catch {
      throw new Error('无法读取专用发信配置')
    }
  } else if (env.NODE_ENV !== 'production' && env.DEPLOYMENT_MODE !== 'production') {
    try {
      local = parseEnv(readFileSync(new URL('../private/mail.env', import.meta.url), 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const get = key => env.CREDENTIALS_DIRECTORY ? local[key] : env[key] ?? local[key]
  return {
    mode: get('MAIL_MODE') || fallback,
    host: get('SMTP_HOST'), port: Number(get('SMTP_PORT') || 465),
    user: get('SMTP_USER'), pass: get('SMTP_PASS'), from: get('SMTP_FROM'),
    outboxDir: fileURLToPath(new URL('../private/mailbox/', import.meta.url)),
  }
}
