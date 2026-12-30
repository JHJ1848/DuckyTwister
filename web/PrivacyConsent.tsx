import { businessFetch as fetch } from './compat'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Dialog } from './ui'
import { defaultServer } from './model'
import { t } from './i18n'
import './Privacy.css'

type Kind = 'service' | 'privacy' | 'storage'
export type Rules = {
  enabled: boolean
  plaza: number
  private: number
  image: number
  file: number
  daily: number
  cloud: number
  imageMiB: number
  fileMiB: number
  voiceSeconds: number
  voiceMiB: number
  stickerMiB: number
  stickerCount: number
}
export type Policy = {
  rules: Rules
  consent: Record<string, string>
  accepted?: boolean
  dueSoon?: boolean
  documents: { kind: Kind; version: string; digest: string; lines: string[] }[]
}
const label = (k: Kind) =>
  k === 'service' ? t('用户服务协议') : k === 'privacy' ? t('隐私政策') : t('数据存储与清理说明')
export function Retention({ rules: r }: { rules: Rules }) {
  return (
    <aside className="privacy-rules">
      <strong>{r.enabled ? t('当前保留规则') : t('尚未启用到期清理')}</strong>
      {r.enabled && <small>{t('到期后由管理员分批清理，请提前保存。')}</small>}
      {r.enabled && (
        <p>
          {t('广场文字')} {r.plaza} {t('天')} · {t('私聊与群聊文字')} {r.private} {t('天')} · {t('图片与语音')}{' '}
          {r.image} {t('天')} · {t('文件')} {r.file} {t('天')}
        </p>
      )}
      <p>
        {t('压缩图')} {r.imageMiB} MiB · {t('文件与原图')} {r.fileMiB} MiB · {t('语音')} {r.voiceSeconds}{' '}
        {t('秒')} / {r.voiceMiB} MiB · {t('个人表情')} {r.stickerCount} × {r.stickerMiB} MiB
      </p>
      <p>
        {t('每日上传')} {r.daily / 1048576} MiB · {t('云端媒体')} {r.cloud / 1048576} MiB
      </p>
    </aside>
  )
}
type Props = {
  confirmed?: Record<string, string>
  change?: (value?: Record<string, string>) => void
  policy?: Policy
}
export function ConsentFields({ confirmed, change, policy }: Props) {
  const [latest, set] = useState<Policy>()
  const [retry, bump] = useState(0)
  const [failed, fail] = useState(false)
  const [which, show] = useState<Kind>()
  const info = policy || latest
  useEffect(() => {
    if (policy) return
    const controller = new AbortController()
    let live = true
    fail(false)
    const timeout = setTimeout(() => controller.abort(), 12000)
    fetch(defaultServer + '/api/privacy/policy', {
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const v = await response.json()
        if (
          !v.rules ||
          !Array.isArray(v.documents) ||
          v.documents.length !== 3 ||
          !['service', 'privacy', 'storage'].every(
            (k) =>
              v.consent?.[k] &&
              v.documents.some(
                (x: Policy['documents'][number]) =>
                  x.kind === k && v.consent[k] === x.version + '.' + x.digest && Array.isArray(x.lines),
              ),
          )
        )
          throw Error()
        if (live) set(v)
      })
      .catch(() => {
        if (live) fail(true)
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      live = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [policy, retry])
  const documentInfo = info?.documents.find((d) => d.kind === which)
  return (
    <div className="privacy-choice">
      {change && (
        <p>
          {t(
            '广场成员可见公开发言，私聊和群聊各有访问范围。媒体可能早于文字到期，请及时保存。可在隐私与数据中管理缓存和下载数据。录音需主动开启并授权。',
          )}
        </p>
      )}
      {failed ? (
        <button className="text-btn" type="button" onClick={() => bump((n) => n + 1)}>
          {t('声明加载失败，点击重试')}
        </button>
      ) : !info ? (
        <span>{t('正在获取声明')}</span>
      ) : (
        <>
          {change && (
            <label>
              <input
                type="checkbox"
                name="consent"
                checked={!!confirmed}
                onChange={(e) => change(e.target.checked ? info.consent : undefined)}
              />
              {t('我已阅读并同意以下三份声明')}
            </label>
          )}
          <div className="privacy-links">
            {info.documents.map((d) => (
              <button key={d.kind} type="button" onClick={() => show(d.kind)}>
                {label(d.kind)}
              </button>
            ))}
          </div>
        </>
      )}
      {documentInfo &&
        info &&
        createPortal(
          <Dialog
            title={label(documentInfo.kind)}
            close={() => show(undefined)}
            back={() => show(undefined)}
            className="privacy-panel"
          >
            <div className="panel-body">
              <small>
                {t('草案版本')} {documentInfo.version}
              </small>
              {documentInfo.lines.map((line, i) => (
                <p key={i}>{t(line)}</p>
              ))}
              {documentInfo.kind === 'storage' && <Retention rules={info.rules} />}
              <details>
                <summary>SHA-256</summary>
                <code>{documentInfo.digest}</code>
              </details>
              <button type="button" className="secondary" onClick={() => show(undefined)}>
                {t('返回')}
              </button>
            </div>
          </Dialog>,
          document.body,
        )}
    </div>
  )
}
