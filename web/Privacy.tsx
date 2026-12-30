import { useState, useEffect, useRef } from 'react'
import { ArrowDownToLine, RefreshCw, Trash2 } from 'lucide-react'
import { type Client, type Message, type Room, errorText, cache } from './model'
import { Dialog, Spinner } from './ui'
import { saveBlob, photoDownload, downloadFile } from './FileCard'
import { ConsentFields, Retention, type Policy, type Rules } from './PrivacyConsent'
import { t, getLocale } from './i18n'

type Kind = 'avatars' | 'images' | 'voice' | 'files' | 'stickers' | 'text'
type Item = {
  summary?: string
  roomId: number
  id: number
  kind: Kind
  expiresAt: number | null
  createdAt: number
  bytes: number
}
type Usage = Record<Kind | 'cloud', number>
type Preview = { token: string; enabled: boolean; count: number; bytes: number; more: boolean }
type Admin = {
  disk: { used: number; max: number; state: string; free: number; percent: number }
  usage: Usage
  db: number
  wal: number
  temp: number
  backups: number
  backup: { at: number; size: number } | null
  days: { days: number; span: number; daily: number; peak: number; forecast: number }[]
  audit: { at: number; action: string; bytes: number; count: number }[]
}
type StorageInfo = {
  usage: Usage
  daily: number
  admin: Admin | null
  rules: Rules
  items: Item[]
  records: { kind: string; acceptedAt: number; version: string; digest: string }[]
}
const date = (at: number) =>
  new Date(at).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })
const bytes = (n: number) => {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const index = Math.min(4, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024)))
  return (n / 1024 ** index).toLocaleString(getLocale(), { maximumFractionDigits: 2 }) + ' ' + units[index]
}
const kind = (k: Kind) =>
  t({ avatars: '头像', images: '图片', voice: '语音', files: '文件', stickers: '个人表情', text: '文字' }[k])
function UsageList({ values }: { values: Usage }) {
  return (
    <dl className="privacy-usage">
      {(['images', 'voice', 'files', 'stickers', 'avatars', 'text'] as const).map((k) => (
        <div key={k}>
          <dt>{kind(k)}</dt>
          <dd>{bytes(values[k])}</dd>
        </div>
      ))}
    </dl>
  )
}
export function ConsentGate({
  client,
  logout,
  notice,
  onReady,
}: {
  client: Client
  logout: () => void
  notice?: (s: string) => void
  onReady?: () => void
}) {
  const [info, set] = useState<Policy>()
  const [choice, choose] = useState<Record<string, string>>()
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const [retry, reload] = useState(0)
  useEffect(() => {
    let alive = true
    client
      .social<Policy>('/privacy/consent')
      .then((data) => {
        if (alive) set(data)
      })
      .catch((e) => {
        if (alive) fail(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [client, retry])
  useEffect(() => {
    if (!info?.accepted || !info.dueSoon || !notice) return
    const key = client.key + 'expiry-notice'
    if (Date.now() - cache.get(key, 0) < 86400000) return
    const timer = setTimeout(() => {
      if (document.hidden || cache.get(client.key + 'dnd', false)) return
      cache.set(key, Date.now())
      notice(t('有内容已到期或将在三天内到期，请前往隐私与数据保存。'))
    }, 1800)
    return () => clearTimeout(timer)
  }, [info, notice, client])
  const callback = useRef(onReady)
  callback.current = onReady
  useEffect(() => {
    if (info?.accepted) callback.current?.()
  }, [info?.accepted])
  if (info?.accepted || (!info && !error)) return null
  async function accept() {
    if (!choice || !info) return
    work(true)
    fail('')
    try {
      await client.social('/privacy/accept', { consent: choice })
      set({ ...info, accepted: true })
    } catch (e) {
      fail(errorText(e))
      choose(undefined)
      reload((n) => n + 1)
    } finally {
      work(false)
    }
  }
  return (
    <Dialog title={t('请确认最新声明')} close={() => {}} className="privacy-panel required-consent">
      <div className="panel-body">
        {info && <ConsentFields policy={info} confirmed={choice} change={choose} />}
        {error && <p role="alert">{error}</p>}
        {info ? (
          <button className="primary" disabled={busy || !choice} onClick={() => void accept()}>
            {t('同意并继续')}
          </button>
        ) : (
          <button className="primary" onClick={() => reload((n) => n + 1)}>
            {t('重试')}
          </button>
        )}
        <button className="secondary" onClick={logout}>
          {t('退出登录')}
        </button>
      </div>
    </Dialog>
  )
}
type Props = {
  rooms: Room[]
  jump: (m: Message) => void
  client: Client
  back: () => void
  close: () => void
  account: () => void
}
export function PrivacyPanel({ client, rooms, jump, back, close, account }: Props) {
  const [manage, open] = useState(false)
  const [masked, mask] = useState(true)
  const [page, show] = useState<{ items: Item[]; before: number | null }>()
  const [legacy, fallback] = useState(false)
  const roomName = (item: Item) =>
    rooms.find((r) => r.id === item.roomId)?.name || t('会话') + ' #' + item.roomId
  async function more(before?: number) {
    if (legacy) return show({ items: data?.items ?? [], before: null })
    const next = await client.social<{ items: Item[]; before: number | null }>('/privacy/messages', { before })
    show((prev) => ({
      items: before ? [...(prev?.items ?? []), ...next.items] : next.items,
      before: next.before,
    }))
  }
  async function locate(r: Item) {
    const m = (await client.history(r.roomId, { around: r.id })).messages.find(
      (m) => m.id === r.id && !m.recalled,
    )
    if (!m) throw Error(t('消息已失效'))
    jump(m)
  }
  const [data, set] = useState<StorageInfo>()
  const [local, measure] = useState<number>()
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const [reload, refresh] = useState(0)
  const [item, pick] = useState<Item>()
  const [preview, plan] = useState<Preview>()
  const [confirm, ask] = useState<'delete' | 'clean' | 'cache' | 'export'>()
  const [controller] = useState(() => new AbortController())
  useEffect(() => () => controller.abort(), [controller])
  useEffect(() => {
    let live = true
    void client
      .social<StorageInfo>('/privacy/overview')
      .catch(async (e) => {
        if (e?.status !== 404) throw e
        if (live) fallback(true)
        return client.social<StorageInfo>('/privacy/data')
      })
      .then((value) => {
        if (live) set(value)
      })
      .catch((e) => {
        if (live) fail(errorText(e))
      })
    void client.mediaCache().then((n) => {
      if (live) measure(n)
    })
    return () => {
      live = false
    }
  }, [client, reload])
  async function task(fn: () => Promise<unknown>) {
    if (busy) return
    work(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail(errorText(e))
    } finally {
      work(false)
    }
  }
  async function save(r: Item) {
    const m = (await client.history(r.roomId, { around: r.id })).messages.find(
      (m) => m.id === r.id && !m.recalled,
    )
    if (!m) throw Error(t('消息已失效'))
    if (m.document) return downloadFile(client, m, 'file', m.document.name)
    if (m.voice) {
      const b = await client.voice(m)
      return void (await saveBlob(
        b,
        'voice-' + r.id + '.' + (b.type.includes('mp4') ? 'm4a' : b.type.includes('ogg') ? 'ogg' : 'webm'),
        controller.signal,
      ))
    }
    if (m.image) {
      const { kind, name } = photoDownload(m)
      return downloadFile(client, m, kind, name)
    }
    await saveBlob(new Blob([m.text], { type: 'text/plain' }), 'message-' + r.id + '.txt', controller.signal)
  }
  async function exportData() {
    type Page = { profile: unknown; messages: unknown[]; records: unknown[]; next: number | null }
    let after: number | null = 0
    let part = 1
    let rows: unknown[] = []
    let length = 0
    do {
      if (controller.signal.aborted) return
      const page: Page = await client.social('/privacy/export', { after })
      rows.push(...page.messages)
      length += new Blob([JSON.stringify(page.messages)]).size
      after = page.next
      if (!after || length > 8 * 1048576) {
        const blob = new Blob(
          [JSON.stringify({ profile: page.profile, records: page.records, messages: rows })],
          { type: 'application/json' },
        )
        await saveBlob(blob, 'DuckyTwister-' + part++ + '.json', controller.signal)
        rows = []
        length = 0
      }
    } while (after)
  }
  async function run() {
    ask(undefined)
    if (confirm === 'export') return exportData()
    if (confirm === 'cache') {
      client.clearMedia()
      measure(0)
    }
    if (confirm === 'delete' && item) {
      await client.social('/privacy/delete', { id: item.id, roomId: item.roomId, confirm: String(item.id) })
      show((prev) => prev && { ...prev, items: prev.items.filter((r) => r.id !== item.id) })
      pick(undefined)
    }
    if (confirm === 'clean' && preview)
      await client.social('/privacy/clean', { token: preview.token, confirm: preview.count })
    plan(undefined)
    refresh((x) => x + 1)
  }
  const a = data?.admin
  const pressure = (state: string) =>
    t(
      (
        {
          normal: '正常',
          protect: '保护模式',
          restrict: '限制大文件',
          review: '需要排查',
          notice: '容量提醒',
        } as Record<string, string>
      )[state],
    )
  return (
    <Dialog
      key={String(manage)}
      title={manage ? t('管理我的消息') : t('隐私与数据')}
      back={
        manage
          ? () => {
              open(false)
              fail('')
              show(undefined)
            }
          : back
      }
      close={close}
      className="privacy-panel"
    >
      <div className="panel-body">
        {error && (
          <button
            role="alert"
            onClick={() => {
              fail('')
              if (manage) void task(() => more(page?.before ?? undefined))
              else refresh((x) => x + 1)
            }}
          >
            {error} · {t('重试')}
          </button>
        )}
        {!data && !error && <Spinner />}
        {data && !manage && (
          <>
            <section>
              <h3>
                {t('云端媒体')}
                <button aria-label={t('刷新')} onClick={() => refresh((x) => x + 1)}>
                  <RefreshCw size={15} />
                </button>
              </h3>
              <strong>
                {bytes(data.usage.cloud)} / {bytes(data.rules.cloud)}
              </strong>
              <progress max={data.rules.cloud} value={data.usage.cloud} />
              <small>
                {t('每日上传')} · UTC · {bytes(data.daily)} / {bytes(data.rules.daily)}
              </small>
              <UsageList values={data.usage} />
            </section>
            <section>
              <h3>
                {t('设备媒体缓存')} · {local === undefined ? '…' : bytes(local)}
              </h3>
              <button className="secondary" disabled={busy} onClick={() => ask('cache')}>
                {t('清空媒体缓存')}
              </button>
            </section>
            <Retention rules={data.rules} />
            <section>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  open(true)
                  void task(() => more())
                }}
              >
                {t('管理我的消息')}
              </button>
              <small>
                {t(
                  '清缓存仅影响本机。删除云端消息会对所有成员撤回，包括附件。导出仅含资料、声明和仍可访问的本人发言，附件需另存。',
                )}
              </small>
            </section>
            <button className="secondary" disabled={busy} onClick={() => ask('export')}>
              {t('导出个人数据')}
            </button>
            <section>
              <h3>{t('声明与确认记录')}</h3>
              <ConsentFields />
              <details>
                <summary>{t('查看记录')}</summary>
                {data.records.map((row, i) => (
                  <p key={i}>
                    {t(
                      (
                        {
                          service: '用户服务协议',
                          privacy: '隐私政策',
                          storage: '数据存储与清理说明',
                        } as Record<string, string>
                      )[row.kind],
                    )}{' '}
                    · {row.version}
                    <small>{date(row.acceptedAt)}</small>
                    <code>{row.digest}</code>
                  </p>
                ))}
              </details>
            </section>
            {a && (
              <section>
                <h3>
                  {t('管理端容量')} · {pressure(a.disk.state)}
                </h3>
                <p>
                  {bytes(a.disk.used)} / {bytes(a.disk.max)} · {a.disk.percent}%
                </p>
                <small>
                  {t('磁盘剩余')} {bytes(a.disk.free)} · SQLite {bytes(a.db)} · WAL {bytes(a.wal)}
                </small>
                <UsageList values={a.usage} />
                <p>
                  {t('临时文件')} {bytes(a.temp)} · {t('备份文件')} {bytes(a.backups)}
                </p>
                <small>
                  {a.backup ? date(a.backup.at) : t('未发现本地备份')} · {t('恢复未核实')}
                </small>
                {a.days.map((d) => (
                  <p key={d.days}>
                    {d.days} {t('天')} · {t('采样')} {d.span} {t('天')}
                    <small>
                      {t('日均上传')} {bytes(d.daily)} · {t('峰值')} {bytes(d.peak)} · {t('预测')}{' '}
                      {bytes(d.forecast)}
                    </small>
                  </p>
                ))}
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void task(async () => {
                      plan(await client.social<Preview>('/privacy/preview', {}))
                    })
                  }
                >
                  {t('清理预演')}
                </button>
                {preview && (
                  <>
                    <p>
                      {t('本批到期内容')} {preview.count} · {bytes(preview.bytes)} {preview.more ? '…' : ''}
                    </p>
                    {preview.enabled && preview.count > 0 && (
                      <button disabled={busy} className="secondary" onClick={() => ask('clean')}>
                        {t('清理本批')}
                      </button>
                    )}
                  </>
                )}
                {a.audit.map((r, i) => (
                  <small key={i}>
                    {date(r.at)} · {r.action === 'delete' ? t('主动删除') : t('到期清理')} × {r.count}
                  </small>
                ))}
              </section>
            )}
            <button className="secondary" onClick={account}>
              {t('账号与注销')}
            </button>
          </>
        )}
        {manage && (
          <section>
            <button className="secondary" aria-pressed={!masked} onClick={() => mask(!masked)}>
              {masked ? t('显示摘要') : t('隐藏摘要')}
            </button>
            <small>
              {legacy ? t('当前服务仅返回最多 40 条。') : t('仅显示你仍可访问的发言，点击会话可定位原消息。')}
            </small>
            {page?.items.map((r) => (
              <div className="privacy-item" key={r.id}>
                <div>
                  <button
                    className="my-message-link"
                    disabled={busy}
                    onClick={() => void task(() => locate(r))}
                  >
                    <strong>
                      {roomName(r)} · {kind(r.kind)}
                    </strong>
                    <small>{masked ? t('内容已隐藏') : r.summary || kind(r.kind)}</small>
                  </button>
                  <small>
                    {date(r.createdAt) + (r.expiresAt ? ' · ' + t('到期') + ' ' + date(r.expiresAt) : '')}
                  </small>
                </div>
                <button
                  aria-label={t('保存') + ' #' + r.id}
                  disabled={busy}
                  onClick={() => void task(() => save(r))}
                >
                  <ArrowDownToLine size={17} />
                </button>
                <button
                  aria-label={t('删除') + ' #' + r.id}
                  disabled={busy}
                  onClick={() => {
                    pick(r)
                    ask('delete')
                  }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
            {busy && <Spinner />}
            {!busy && page && !page.items.length && !page.before && <p>{t('暂无内容')}</p>}
            {!busy && (!page || page.before) && (
              <button className="secondary" onClick={() => void task(() => more(page?.before ?? undefined))}>
                {page ? t('加载更多') : t('重试')}
              </button>
            )}
            <button className="secondary" disabled={busy} onClick={() => ask('export')}>
              {t('导出个人数据')}
            </button>
          </section>
        )}
        {confirm && (
          <Dialog title={t('确认操作')} close={() => ask(undefined)} className="privacy-panel">
            <div className="panel-body">
              <p>
                {confirm === 'cache'
                  ? t('仅清空当前设备的媒体缓存，不影响云端消息、下载文件或登录。')
                  : confirm === 'export'
                    ? t('将个人资料、声明记录和可访问的本人发言保存为 JSON，附件需另存。请妥善保管。')
                    : confirm === 'delete'
                      ? t('撤回本人消息及其附件。所有会话成员将无法再从原消息读取，无法恢复。') +
                        ' #' +
                        item?.id +
                        ' · ' +
                        roomName(item!) +
                        ' · ' +
                        date(item!.createdAt)
                      : t('永久清理本批到期内容，涉及所有会话。仅媒体到期时保留未到期文字。操作不可恢复。') +
                        ' × ' +
                        preview?.count}
              </p>
              <button className="primary" onClick={() => void task(run)}>
                {t('确认')}
              </button>
              <button className="secondary" onClick={() => ask(undefined)}>
                {t('取消')}
              </button>
            </div>
          </Dialog>
        )}
      </div>
    </Dialog>
  )
}
