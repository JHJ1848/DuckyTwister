import { useState, useEffect } from 'react'
import { Dialog, SearchField, Spinner } from './ui'
import { t } from './i18n'
import { version, build } from './model'
type Chapter = { title: string; entries: { title: string; body: string; platform: string }[] }
const manuals = import.meta.glob<Chapter[]>('./manual.json', { import: 'default' })
export function Help({ close, back }: { close: () => void; back: () => void }) {
  const [q, search] = useState('')
  const [platform, filter] = useState('全部')
  const [chapters, set] = useState<Chapter[]>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    ;(manuals['./manual.json']?.() || Promise.reject()).then(set).catch(() => fail(true))
  }, [])
  const results = chapters
    ?.map((c) => ({
      ...c,
      entries: c.entries.filter(
        (i) =>
          (platform === '全部' || i.platform === '全部' || i.platform === platform) &&
          (c.title + i.title + i.body).toLowerCase().includes(q.trim().toLowerCase()),
      ),
    }))
    .filter((c) => c.entries.length)
  return (
    <Dialog className="manual-view" title="帮助与使用手册" close={close} back={back}>
      <div className="panel-body">
        <div className="manual-tools">
          <SearchField placeholder="搜索手册" value={q} change={search} />
          <select aria-label={t('平台')} value={platform} onChange={(e) => filter(e.target.value)}>
            {['全部', 'Windows', 'Android', 'iOS', '网页'].map((p) => (
              <option value={p} key={p}>
                {t(p)}
              </option>
            ))}
          </select>
        </div>
        <button
          className="text-btn"
          onClick={() => {
            close()
            requestAnimationFrame(() => window.dispatchEvent(new Event('ducky-guide')))
          }}
        >
          {t('重新体验新手引导')}
          <span aria-hidden="true"> ↗</span>
        </button>
        <div className="hint">
          Ducky Twister · {version} / {build} · 简体中文
        </div>
        {failed ? (
          t('手册暂不可用')
        ) : !results ? (
          <Spinner />
        ) : !results.length ? (
          t('未找到结果')
        ) : (
          results.map((c, i) => (
            <details key={platform + q + c.title} open={!!q}>
              <summary>
                {c.title}
                <small>{c.entries.length}</small>
              </summary>
              {c.entries.map((e, j) => (
                <section key={i + '-' + j}>
                  <h4>{e.title}</h4>
                  <p>{e.body}</p>
                </section>
              ))}
            </details>
          ))
        )}
      </div>
    </Dialog>
  )
}
