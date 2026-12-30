import { checkPolicy, snapshot } from './compat'
import { flushPendingMedia } from './pendingMedia'
import { authorizedRoute } from './githubFeed'
import { checkFeed, independent, InvalidFeed, restartNeeded, assetLink } from './githubFeed'
import { AboutBird } from './Workspace'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, CheckCircle2, Clock3, RotateCw, ShieldCheck } from 'lucide-react'
import { brand, number, t, useLocale } from './i18n'
import { build, cache, defaultServer, native, production, track, version } from './model'
import { Dialog, Logo, Spinner } from './ui'
import { host } from './WindowChrome'
import { useBackground } from './visibility'
import './updates.css'

type Release = {
  envelope?: string
  version: string
  build: number
  track: string
  size: number
  sha256: string
  publishedAt: string
  notes: string[]
}
type Result =
  | { status: 'available'; update: Release }
  | { status: 'web'; update: Pick<Release, 'version' | 'build'> }
  | { status: 'current' | 'empty' | 'disabled' | 'unsupported' | 'invalid' | 'unavailable' | 'network' | 'ios' }
type NativeState =
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'cancelled'
  | 'failed'
  | 'untrusted'
  | 'permission'
  | 'unsigned'
const app = native === 'android' || native === 'windows'
const trusted = app && production && defaultServer.startsWith('https://')
const endpoint = () => defaultServer + '/api/updates/' + native
const reminderKey = 'updates:' + native + ':' + track + ':' + build
const day = 86400000
const channel = { stable: 'Stable', beta: 'Beta', dev: 'Dev' }[track]
const android = () => (window as Window & { duckyFiles?: { postMessage: (json: string) => void } }).duckyFiles
function command(action: 'download' | 'cancelUpdate', release?: Release) {
  const data = JSON.stringify(
    release
      ? {
          action,
          ...(release.envelope ? { source: 'github', envelope: release.envelope } : authorizedRoute()),
          version: release.version,
          build: release.build,
          track,
          size: release.size,
          sha256: release.sha256,
        }
      : { action },
  )
  if (native === 'windows' && host) host.postMessage('ducky:update:' + data)
  else if (native === 'android' && android()) android()!.postMessage(data)
  else throw Error('Native updater unavailable')
}
function validVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(value) &&
    value.split('.').every((n) => +n <= 65535)
  )
}
function newer(candidate: Pick<Release, 'version' | 'build'>) {
  const parts = version.split('.').map(Number)
  for (const [i, n] of candidate.version.split('.').map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i] && candidate.build > build
  }
  return candidate.build > build
}
async function query(signal: AbortSignal, manual = false): Promise<Result> {
  const policy = manual ? await checkPolicy(true) : snapshot()
  if (policy.status === 'required') return parseUpdate({ status: 'available', update: policy.update })
  if (policy.status === 'blocked') return { status: 'unavailable' }
  if (independent) {
    try {
      const feed = await checkFeed(signal, manual)
      if (feed) {
        const item = feed.updates[native]
        if (item !== undefined) return parseUpdate({ status: 'available', update: item }, feed.envelope)
        if (policy.status === 'compatible' && !policy.update) return { status: 'empty' }
      }
    } catch (error) {
      if (error instanceof InvalidFeed) return { status: 'invalid' }
      throw error
    }
  }
  if (policy.status === 'unknown') return { status: policy.reason === 'invalid' ? 'invalid' : 'network' }
  if (policy.update && app) return parseUpdate({ status: 'available', update: policy.update })
  if (native === 'ios') return { status: 'ios' }
  const params = new URLSearchParams({ track, version, build: String(build) })
  const result = await fetch(app ? endpoint() + '?' + params : defaultServer + '/build.json', {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
  })
  const data = await result.json().catch(() => undefined)
  if (!result.ok)
    return { status: ['UPDATE_INVALID', 'UPDATE_MISSING'].includes(data?.code) ? 'invalid' : 'unavailable' }
  return parseUpdate(data)
}
function parseUpdate(data: any, envelope?: string): Result {
  if (!data || typeof data !== 'object') return { status: 'invalid' }
  if (app) {
    if (['current', 'empty', 'disabled'].includes(data.status) && data.update === null)
      return { status: data.status }
    // The original service returned null for disabled, empty and unconfigured alike.
    if (data.status === 'legacy' || (!data.status && 'update' in data)) return { status: 'unsupported' }
    if (data.status !== 'available') return { status: 'invalid' }
  }
  const r = app ? data.update : data
  if (
    !validVersion(r?.version) ||
    !Number.isInteger(r.build) ||
    r.build < 1 ||
    r.build > 65535 ||
    r.track !== track
  )
    return { status: 'invalid' }
  if (!app) return newer(r) ? { status: 'web', update: r } : { status: 'current' }
  if (
    (!envelope && !newer(r)) ||
    !Number.isSafeInteger(r.size) ||
    r.size < 1 ||
    r.size > 256 * 1024 * 1024 ||
    typeof r.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(r.sha256) ||
    typeof r.publishedAt !== 'string' ||
    !Number.isFinite(Date.parse(r.publishedAt)) ||
    !Array.isArray(r.notes) ||
    r.notes.length < 1 ||
    r.notes.length > 20 ||
    r.notes.some(
      (line: unknown) =>
        typeof line !== 'string' || !line.trim() || line.length > 220 || /[\p{Cc}\p{Bidi_Control}]/u.test(line),
    )
  )
    return { status: 'invalid' }
  if (!newer(r)) return { status: 'current' }
  return { status: 'available', update: { ...r, envelope } }
}

// Only check the public manifest. Downloading is always a separate user action.
export function useUpdateNotice(notice: (message: string) => void) {
  const hidden = useBackground()
  const current = useRef(notice)
  current.current = notice
  useEffect(() => {
    if (!trusted || hidden) return
    let timer = 0,
      abort: AbortController | undefined,
      closed = false
    const check = async () => {
      clearTimeout(timer)
      if (closed || document.hidden || abort) return
      const pending = cache.get(reminderKey, 0) - Date.now()
      if (pending > 0 && pending <= day) {
        timer = window.setTimeout(check, pending)
        return
      }
      abort = new AbortController()
      const limit = window.setTimeout(() => abort?.abort(), 12000)
      const result = await query(abort.signal).catch(() => undefined)
      clearTimeout(limit)
      abort = undefined
      if (closed) return
      const interval = result && !['network', 'invalid', 'unavailable'].includes(result.status) ? day : 3600000
      cache.set(reminderKey, Date.now() + interval)
      if (result?.status === 'available' && !document.hidden && !document.querySelector('dialog[open]'))
        current.current(t('发现新版本') + ' · ' + result.update.version + ' (' + result.update.build + ')')
      timer = window.setTimeout(check, interval)
    }
    timer = window.setTimeout(check, 6500)
    return () => {
      closed = true
      abort?.abort()
      clearTimeout(timer)
    }
  }, [hidden])
}

function label(status: Result['status'] | NativeState | 'checking') {
  switch (status) {
    case 'checking':
      return t('正在检查更新')
    case 'current':
      return t('已是最新版本')
    case 'empty':
      return t('当前渠道暂无已发布版本')
    case 'disabled':
      return t('更新服务尚未启用')
    case 'unsupported':
      return t('服务端版本较旧，无法确认更新。请联系管理员升级服务。')
    case 'unavailable':
      return t('更新服务不可用，请稍后重试。')
    case 'invalid':
      return t('更新清单或安装包异常，已停止更新。')
    case 'network':
      return t('无法连接更新服务，请检查网络。')
    case 'ios':
      return t('请通过原安装渠道获取更新。')
    case 'verifying':
      return t('正在验证安装包')
    case 'downloading':
      return t('正在下载')
    case 'installing':
      return t('请在系统安装界面确认更新')
    case 'permission':
      return t('安装权限未开启，也可以用浏览器下载。')
    case 'unsigned':
      return t('当前客户端未签名，无法自动安装。请核实发布者后手动升级。')
    case 'untrusted':
      return t('安装包未通过安全验证，已停止安装。')
    case 'failed':
      return t('更新失败，请稍后重试。')
    case 'cancelled':
      return t('已取消下载')
    default:
      return ''
  }
}
export function UpdatePanel({
  close,
  back,
  gate,
}: {
  close: () => void
  back: () => void
  gate?: ReturnType<typeof snapshot>
}) {
  const mandatory = gate?.status === 'required'
  const [checking, recheck] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const reason = gate?.reason
  const pauseText =
    reason === 'disabled'
      ? t('当前构建已停用。')
      : reason === 'minimum'
        ? t('当前构建低于服务支持的最低版本。')
        : reason === 'protocol'
          ? t('客户端与服务端协议不兼容。')
          : reason === 'network'
            ? t('无法核对兼容性，请检查网络。')
            : reason === 'recheck'
              ? t('未能重新确认兼容性，仍暂停连接。')
              : t('暂时无法核实服务版本。')
  async function afterSave(action: () => void) {
    if (checking) return
    recheck(true)
    await flushPendingMedia()
    if (!mounted.current) return
    recheck(false)
    action()
  }
  function quit() {
    cancel()
    if (native === 'windows' && host) host.postMessage('ducky:window:exitUpgrade')
    else if (native === 'android' && android())
      android()!.postMessage(JSON.stringify({ action: 'exitUpgrade' }))
    else window.close()
  }
  const locale = useLocale()
  function bytes(value: number) {
    const unit = value >= 1048576 ? 1048576 : value >= 1024 ? 1024 : 1
    return (
      (value / unit).toLocaleString(locale, { maximumFractionDigits: 2 }) +
      (unit === 1 ? ' B' : unit === 1024 ? ' KiB' : ' MiB')
    )
  }
  const [result, setResult] = useState<Result>()
  const [transfer, setTransfer] = useState<NativeState>()
  const [received, setReceived] = useState(0)
  const [retry, refresh] = useState(0)
  const working = transfer === 'downloading' || transfer === 'verifying'
  const release = result?.status === 'available' ? result.update : undefined
  const status = transfer || result?.status || 'checking'
  const problem = [
    'network',
    'unavailable',
    'invalid',
    'failed',
    'untrusted',
    'permission',
    'unsigned',
  ].includes(status)
  useEffect(() => {
    const abort = new AbortController()
    let alive = true
    const timeout = window.setTimeout(() => abort.abort(), 12000)
    setResult(undefined)
    setTransfer(undefined)
    void (
      gate && gate.status !== 'unknown'
        ? Promise.resolve(
            mandatory
              ? parseUpdate({ status: 'available', update: gate.update })
              : ({ status: 'unavailable' } as Result),
          )
        : query(abort.signal, !gate)
    )
      .catch((): Result => ({ status: 'network' }))
      .then((value) => {
        clearTimeout(timeout)
        if (alive) setResult(value)
      })
    return () => {
      alive = false
      abort.abort()
      clearTimeout(timeout)
    }
  }, [retry, gate?.status, gate?.reason, JSON.stringify(gate?.update)])
  useEffect(() => {
    if (!release) return
    function update(e: Event) {
      const { status, received } = (e as CustomEvent).detail || {}
      if (
        ![
          'downloading',
          'verifying',
          'installing',
          'failed',
          'cancelled',
          'untrusted',
          'permission',
          'unsigned',
        ].includes(status)
      )
        return
      if (Number.isFinite(received)) setReceived(Math.min(release!.size, Math.max(0, received)))
      setTransfer(status)
    }
    window.addEventListener('ducky-update', update)
    return () => window.removeEventListener('ducky-update', update)
  }, [release])
  useEffect(() => {
    if (!working) return
    const timer = window.setTimeout(() => {
      cancel()
      setTransfer('failed')
    }, 310000)
    return () => clearTimeout(timer)
  }, [working])
  async function install() {
    if (!release || !trusted || working || checking) return
    if (gate) {
      recheck(true)
      const verdict = await checkPolicy(true)
      recheck(false)
      if (
        !mounted.current ||
        verdict.status !== 'required' ||
        JSON.stringify(verdict.update) !== JSON.stringify(gate.update)
      )
        return
    }
    setReceived(0)
    setTransfer('downloading')
    try {
      command('download', release)
    } catch {
      setTransfer('failed')
    }
  }
  function cancel() {
    try {
      command('cancelUpdate')
    } catch {
      setTransfer('failed')
    }
  }
  const exit = (next: () => void) => () => {
    if (working) cancel()
    next()
  }
  const downloadUrl =
    release &&
    (release.envelope
      ? assetLink(release.version, release.build)
      : endpoint() +
        '/' +
        track +
        '/' +
        release.version +
        '.' +
        release.build +
        (native === 'windows' ? '.exe' : '.apk'))
  const manual = trusted && release && (transfer === 'unsigned' || !(native === 'windows' ? host : android()))
  return (
    <Dialog
      locked={!!gate}
      title={gate ? (mandatory ? t('需要更新') : t('连接已暂停')) : t('版本与更新')}
      close={gate ? () => {} : exit(close)}
      back={gate ? undefined : exit(back)}
      className="update-panel"
    >
      <div className="panel-body">
        <div className="version-card">
          <AboutBird>
            <Logo size={62} />
          </AboutBird>
          <h3>{brand()}</h3>
          {locale.startsWith('zh') && <small lang="en">Ducky Twister</small>}
          <div className="update-build">
            <span>
              {t('当前版本')} {version}
            </span>
            <span>
              {channel} · {t('构建')} {number(build)}
            </span>
          </div>
        </div>
        {gate && (
          <div className="compatibility-info" role="alert">
            <strong>{pauseText}</strong>
            {gate.minBuild && (
              <span>
                {t('最低支持构建')} {gate.minBuild} · {channel}
              </span>
            )}
            <span>
              {mandatory
                ? t('更新后重新启动即可继续。')
                : gate.status === 'unknown'
                  ? t('重新检查通过后会自动恢复连接。')
                  : t('暂时没有适用的升级包，请稍后重试。')}
            </span>
          </div>
        )}
        {restartNeeded() && (
          <p className="hint" role="status">
            {t('服务地址已更新，请重新启动应用并登录。')}
          </p>
        )}
        {release && (
          <section className="update-release">
            <div className="update-release-title">
              <b>
                {t('发现新版本')} {release.version}
              </b>
              <span>#{release.build}</span>
            </div>
            <p>
              <time dateTime={release.publishedAt}>
                {new Date(release.publishedAt).toLocaleDateString(locale, { dateStyle: 'medium' })}
              </time>{' '}
              · <span title={number(release.size) + ' B'}>{bytes(release.size)}</span>
            </p>
            <ul>
              {release.notes
                .filter((line) => native !== 'android' || !/^Windows\b/i.test(line))
                .map((line, i) => (
                  <li key={i}>{t(line)}</li>
                ))}
            </ul>
            <details>
              <summary>SHA-256</summary>
              <p className="digest">{release.sha256}</p>
            </details>
          </section>
        )}
        {label(status) && (!gate || status !== 'unavailable') && (
          <div className={'update-state' + (problem ? ' warning' : '')} role={problem ? 'alert' : 'status'}>
            {status === 'checking' ? (
              <Spinner />
            ) : status === 'current' ? (
              <CheckCircle2 size={17} />
            ) : status === 'verifying' ? (
              <ShieldCheck size={17} />
            ) : null}
            <span>{label(status)}</span>
          </div>
        )}
        {transfer === 'downloading' && release && (
          <div className="update-progress">
            <progress value={received} max={release.size} aria-label={t('正在下载')} />
            <small>
              {bytes(received)} / {bytes(release.size)}
            </small>
          </div>
        )}
        {working && (
          <button className="secondary" onClick={cancel}>
            {t('取消更新')}
          </button>
        )}
        {release && !working && transfer !== 'installing' && (
          <>
            {!trusted ? (
              <p className="hint">{t('本机预览不允许安装更新。')}</p>
            ) : manual && !gate ? (
              <a className="primary" target="_blank" rel="noreferrer noopener" href={downloadUrl}>
                <ArrowDownToLine size={17} />
                {t('在浏览器下载')}
              </a>
            ) : (
              transfer !== 'untrusted' &&
              transfer !== 'unsigned' &&
              !manual && (
                <button className="primary" disabled={checking} onClick={() => afterSave(install)}>
                  <ArrowDownToLine size={17} />
                  {transfer === 'permission' ? t('去授权') : t('立即更新')}
                </button>
              )
            )}
            {transfer === 'permission' && native === 'android' && trusted && (
              <a className="secondary" target="_blank" rel="noreferrer noopener" href={downloadUrl}>
                {t('在浏览器下载')}
              </a>
            )}
            {!gate && transfer !== 'permission' && (
              <button
                className="update-later"
                onClick={() => {
                  cache.set(reminderKey, Date.now() + day)
                  back()
                }}
              >
                <Clock3 size={14} />
                {t('明天提醒我')}
              </button>
            )}
          </>
        )}
        {result?.status === 'web' && (
          <button className="primary" disabled={checking} onClick={() => afterSave(() => location.reload())}>
            {t('刷新至')} {result.update.version} · #{result.update.build}
          </button>
        )}
        {gate && !working && (
          <div className="compatibility-actions">
            <button
              className="secondary"
              disabled={checking}
              onClick={async () => {
                recheck(true)
                try {
                  await checkPolicy(true)
                } finally {
                  recheck(false)
                }
              }}
            >
              {checking ? <Spinner /> : <RotateCw size={15} />}
              {t('检查更新')}
            </button>
            {app ? (
              <button className="text-btn" disabled={checking} onClick={() => afterSave(quit)}>
                {t('退出应用')}
              </button>
            ) : (
              <button
                className="text-btn"
                disabled={checking}
                onClick={() => afterSave(() => location.reload())}
              >
                {t('刷新')}
              </button>
            )}
          </div>
        )}
        {!gate && !working && trusted && track === 'beta' && (
          <a
            className="secondary"
            href="https://github.com/JHJ1848/DuckyTwister/releases/latest"
            target="_blank"
            rel="noopener noreferrer"
          >
            <ArrowDownToLine size={15} />
            {t('查看正式版下载')}
          </a>
        )}
        {!gate &&
          result &&
          native !== 'ios' &&
          !working &&
          (!release || (transfer && transfer !== 'permission')) && (
            <button className="secondary" onClick={() => refresh((n) => n + 1)}>
              <RotateCw size={15} />
              {t('检查更新')}
            </button>
          )}
      </div>
    </Dialog>
  )
}
