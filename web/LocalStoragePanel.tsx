import { useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  FileText,
  FolderOpen,
  Image,
  MessageCircle,
  Mic,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { getLocale, t } from './i18n'
import {
  cancelVaultMigration,
  vaultAction,
  vaultSupported,
  type VaultAction as Action,
  type VaultStatus,
} from './localVault'
import { Dialog, IconButton, Spinner } from './ui'
import './localStoragePanel.css'

type Confirmation = { action: 'clean'; path: string } | { action: 'move' | 'purge' }
type Progress = { stage: string; done: number; total: number }
type Props = { account: string; close: () => void; back: () => void; onMigrated: () => void }
const categories = [
  ['chats', () => t('聊天记录'), MessageCircle],
  ['images', () => t('图片'), Image],
  ['voice', () => t('语音'), Mic],
  ['files', () => t('文件'), FileText],
] as const

function amount(bytes: number) {
  const unit = Math.min(4, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024)))
  return (
    (bytes / 1024 ** unit).toLocaleString(getLocale(), { maximumFractionDigits: 2 }) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]
  )
}

function issue(e: unknown) {
  const code = e instanceof Error ? e.message : ''
  switch (code) {
    case 'MISSING_ATTACHMENT':
      return t('有待发附件尚未保存，请稍后重试。若附件已失效，请在会话中重新选择或移除。')
    case 'STALE':
      return t('迁移预览已失效，请重新选择目录。')
    case 'SPACE':
      return t('目标磁盘空间不足，请腾出空间或选择其他目录。')
    case 'UNAVAILABLE':
      return t('无法访问目录，请检查磁盘连接和读写权限。')
    case 'INTEGRITY':
      return t('文件校验未通过，请刷新后重试。')
    case 'UNSAFE':
      return t('无法确认目录安全，请选择独立的本地文件夹。')
    case 'BUSY':
      return t('数据正在使用中，请稍后刷新。')
    case 'TIMEOUT':
      return t('等待超时，请刷新以确认当前存储位置。')
    default:
      return t('未能完成本机存储操作，请刷新后重试。')
  }
}

function activity(action: Action, stage?: string) {
  if (stage === 'copy') return t('正在复制数据')
  if (stage === 'verify') return t('正在校验文件')
  if (stage === 'inspect') return t('正在检查加密数据')
  if (stage === 'switch') return t('正在切换目录')
  if (action === 'status') return t('正在计算本机用量')
  if (action === 'clean' || action === 'purge') return t('正在清理')
  if (action === 'move') return t('正在准备迁移')
  if (action === 'open') return t('正在打开目录')
  if (action === 'relocate') return t('请选择原数据目录')
  return action === 'browse' ? t('请选择目标目录') : t('正在检查目标目录')
}

function Usage({ sizes }: { sizes: VaultStatus['sizes'] }) {
  const total = categories.reduce((sum, [key]) => sum + sizes[key], 0)
  return (
    <section className="vault-usage" aria-label={t('当前账号的本机用量')}>
      <strong title={total.toLocaleString(getLocale()) + ' B'}>{amount(total)}</strong>
      <div aria-hidden="true" className="vault-meter">
        {categories.map(([key]) => (
          <span key={key} style={{ flexGrow: total ? sizes[key] / total : 0 }} />
        ))}
      </div>
      <dl>
        {categories.map(([key, label, Icon]) => (
          <div key={key}>
            <dt>
              <Icon size={15} aria-hidden="true" />
              {label()}
            </dt>
            <dd title={sizes[key].toLocaleString(getLocale()) + ' B'}>{amount(sizes[key])}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function VaultRecovery({
  account,
  retry,
  logout,
}: {
  account: string
  retry: () => void
  logout: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  async function reconnect() {
    setBusy(true)
    fail('')
    try {
      await vaultAction(account, 'relocate', () => {})
      retry()
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) fail(issue(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="blank restore vault-recovery">
      <h2>无法读取本地数据</h2>
      <p>请接回原磁盘后重试。若盘符或上级目录已变更，请重新定位原来的 DuckyTwister-… 文件夹。</p>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy} onClick={retry}>
        重试
      </button>
      <button className="secondary" disabled={busy} onClick={() => void reconnect()}>
        重新定位
      </button>
      <button className="text-btn" disabled={busy} onClick={logout}>
        退出登录
      </button>
    </main>
  )
}

export function LocalStoragePanel(props: Props) {
  if (!vaultSupported)
    return (
      <Dialog title={t('存储与数据')} close={props.close} back={props.back} className="vault-panel">
        <div className="panel-body">
          <h3>本地数据目录</h3>
          <p>
            此设备由系统管理应用或浏览器存储，无法更改数据目录。Windows 桌面端的目录设置仅在该安装实例生效。
          </p>
          <p>如需清理临时媒体，请前往“隐私与数据”。</p>
        </div>
      </Dialog>
    )
  return <WindowsStorage {...props} />
}

function WindowsStorage({ account, close, back, onMigrated }: Props) {
  const [pathInput, setPathInput] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [data, setData] = useState<VaultStatus>()
  const [busy, setBusy] = useState<Action>()
  const [progress, setProgress] = useState<Progress>()
  const [confirm, setConfirm] = useState<Confirmation>()
  const [error, fail] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [notice, report] = useState('')
  const locked = useRef(false),
    runId = useRef(0)
  const feedback = useRef<HTMLDivElement>(null)
  async function execute(action: Action, path?: string) {
    if (locked.current) return
    locked.current = true
    const seq = ++runId.current
    setBusy(action)
    setUnavailable(false)
    setCancelling(false)
    setProgress(undefined)
    setConfirm(undefined)
    fail('')
    report('')
    try {
      const result = await vaultAction(
        account,
        action,
        (stage, done, total) => {
          if (runId.current === seq) setProgress({ stage, done, total })
        },
        path,
      )
      if (seq !== runId.current) return
      setData(result)
      if (result.plan) setConfirm({ action: 'move' })
      else if (action === 'relocate') {
        onMigrated()
        report(t('已重新连接原数据目录。'))
      } else if (action === 'move') {
        setPathInput('')
        onMigrated()
        report(result.root === data?.root ? t('存储位置未更改') : t('迁移完成，正在使用新目录。'))
      } else if (action === 'clean') report(t('旧副本已清理'))
      else if (action === 'purge') report(t('已清理本机缓存'))
    } catch (e) {
      if (seq !== runId.current) return
      if (e instanceof Error && e.name === 'AbortError') report(t('存储位置未更改'))
      else {
        setUnavailable(action === 'status' || action === 'relocate' || action === 'open')
        fail(issue(e))
      }
    } finally {
      if (seq === runId.current) {
        locked.current = false
        setBusy(undefined)
        setProgress(undefined)
      }
    }
  }
  useEffect(() => {
    void execute('status')
    return () => {
      runId.current++
      locked.current = false
    }
  }, [account])
  useEffect(() => {
    if ((busy && busy !== 'status') || notice || error) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [busy, notice, error])
  function ask(next: Confirmation) {
    fail('')
    report('')
    setConfirm(next)
  }
  function leave(fn: () => void) {
    if (busy === 'move') return
    if (confirm) setConfirm(undefined)
    else fn()
  }
  const working = !!busy,
    atDefault = data && data.root.toLowerCase() === data.defaultRoot.toLowerCase()
  const percent =
    progress && progress.stage !== 'inspect' && progress.total > 0
      ? Math.min(100, Math.max(0, Math.floor((progress.done / progress.total) * 100)))
      : undefined
  const check = (kind: Confirmation['action'], path?: string) => {
    if (confirm?.action !== kind || (confirm.action === 'clean' && confirm.path !== path)) return null
    const plan = kind === 'move' ? data?.plan : undefined
    return (
      <section className="vault-confirm" role="group" aria-label={t('请确认')}>
        {plan ? (
          <>
            <h3>确认迁移本地数据</h3>
            <p>当前目录</p>
            <bdi dir="ltr">{plan.source}</bdi>
            <p>目标目录</p>
            <bdi dir="ltr">{plan.target}</bdi>
            <p>
              预计 {amount(plan.bytes)}，目标磁盘可用 {amount(plan.free)}。
            </p>
            <p>
              迁移此账号的文字草稿、待发消息及已保存的附件、收藏、阅读位置、最近搜索和已缓存的聊天记录与媒体。无需重启，原目录保留为旧副本。
            </p>
            <p>登录信息、偏好设置、另存的文件、云端及其他设备的数据保持原位。</p>
          </>
        ) : (
          <p>
            {kind === 'purge'
              ? t('仅清理当前目录的历史和媒体缓存。草稿、待发送内容、设置和旧副本都会保留。')
              : t('确认清理此目录中本账号的旧副本？清理后无法撤销。')}
          </p>
        )}
        <div className="vault-actions">
          <button type="button" autoFocus className="secondary" onClick={() => setConfirm(undefined)}>
            取消
          </button>
          <button type="button" className="primary" onClick={() => void execute(kind, plan?.token ?? path)}>
            {plan ? t('确认迁移') : t('确认清理')}
          </button>
        </div>
      </section>
    )
  }
  return (
    <Dialog
      locked={busy === 'move'}
      title={t('存储与数据')}
      close={() => leave(close)}
      back={() => leave(back)}
      className="vault-panel"
    >
      <div className="panel-body">
        <div className="vault-heading">
          <h3>当前账号的本机用量</h3>
          <IconButton disabled={working || !!confirm} label={t('刷新')} onClick={() => void execute('status')}>
            <RefreshCw size={16} />
          </IconButton>
        </div>
        {data && <Usage sizes={data.sizes} />}
        <div className="vault-status" ref={feedback} role={error ? 'alert' : 'status'} aria-live="polite">
          {busy ? (
            <>
              <div>
                <Spinner />
                <span>{activity(busy, progress?.stage)}</span>
                {percent !== undefined && <b>{percent}%</b>}
              </div>
              {busy === 'move' && data?.plan && progress && progress.stage !== 'switch' && (
                <button
                  className="text-btn"
                  disabled={cancelling}
                  onClick={() => {
                    setCancelling(true)
                    void cancelVaultMigration(account, data.plan!.token).catch(() => setCancelling(false))
                  }}
                >
                  {cancelling ? t('正在取消') : t('取消迁移')}
                </button>
              )}
              {progress && progress.stage !== 'inspect' && (
                <progress aria-label={activity(busy, progress.stage)} max={100} value={percent} />
              )}
            </>
          ) : error ? (
            <div>
              <CircleAlert size={18} />
              <span>{error}</span>
              {unavailable && (
                <button className="text-btn" onClick={() => void execute('relocate')}>
                  重新定位
                </button>
              )}
              <button className="text-btn" onClick={() => void execute('status')}>
                刷新
              </button>
            </div>
          ) : notice ? (
            <div>
              <CheckCircle2 size={17} />
              {notice}
            </div>
          ) : null}
        </div>
        {data && (
          <>
            <div className="vault-location">
              <div className="vault-heading">
                <h3>本地数据目录</h3>
                <button
                  className="text-btn"
                  disabled={working || !!confirm}
                  onClick={() => void execute('open')}
                >
                  打开目录
                </button>
              </div>
              <bdi dir="ltr">{data.root}</bdi>
              {Number.isFinite(data.free) && <p>磁盘可用 {amount(data.free)}</p>}
              <label className="vault-path">
                <span>更改目录</span>
                <input
                  value={pathInput}
                  dir="ltr"
                  disabled={working || !!confirm}
                  onChange={(event) => setPathInput(event.target.value)}
                  placeholder={t('输入已有文件夹路径，或点击选择目录')}
                />
              </label>
              <div className="vault-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={working || !!confirm || unavailable}
                  onClick={() =>
                    void (pathInput.trim() ? execute('preview', pathInput.trim()) : execute('browse'))
                  }
                >
                  <FolderOpen size={16} />
                  {pathInput.trim() ? t('检查目录') : t('选择目录')}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={working || !!confirm || unavailable || atDefault}
                  onClick={() => void execute('default')}
                >
                  <RotateCcw size={15} />
                  恢复默认位置
                </button>
              </div>
              {check('move')}
              <p>
                仅影响此安装中的当前账号。聊天记录和媒体仅含已缓存内容，读取时需联网核实权限。另存文件不会移动。
              </p>
            </div>
            <div className="vault-purge">
              <button
                type="button"
                className="secondary"
                disabled={working || !!confirm || unavailable}
                onClick={() => ask({ action: 'purge' })}
              >
                <Trash2 size={15} />
                清理本机缓存
              </button>
              {check('purge')}
            </div>
            {data.previous.length > 0 && (
              <section className="vault-old">
                <h3>旧副本</h3>
                <p>请先核对新目录中的数据，再决定是否清理。</p>
                {data.previous.map((path) => (
                  <div key={path}>
                    <bdi dir="ltr">{path}</bdi>
                    <button
                      type="button"
                      className="text-btn"
                      disabled={
                        working || !!confirm || !!error || path.toLowerCase() === data.root.toLowerCase()
                      }
                      onClick={() => ask({ action: 'clean', path })}
                    >
                      <Trash2 size={15} />
                      清理旧副本
                    </button>
                    {check('clean', path)}
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
