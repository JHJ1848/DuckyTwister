import { brand } from './i18n'
import { useState } from 'react'
import { CheckCircle2, Download } from 'lucide-react'
import { bytes, defaultServer, native, production, version } from './model'
import { Dialog, Logo, Spinner } from './ui'

type Update = { version: string; size: number; sha256: string }
function newer(candidate: string) {
  if (!/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(candidate)) return false
  const installed = version.split('.').map(Number)
  for (const [index, n] of candidate.split('.').map(Number).entries()) {
    if (n !== installed[index]) return n > installed[index]
  }
  return false
}

export function UpdatePanel({ close, back }: { close: () => void; back: () => void }) {
  const [status, setStatus] = useState<'idle' | 'busy' | 'current' | 'failed' | 'available'>('idle')
  const [update, setUpdate] = useState<Update>()
  const app = native === 'android' || native === 'windows'
  async function check() {
    setStatus('busy')
    setUpdate(undefined)
    const abort = new AbortController()
    const timeout = setTimeout(() => abort.abort(), 12000)
    try {
      const result = await fetch(defaultServer + (app ? '/api/updates/' + native : '/build.json'), {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: abort.signal,
        referrerPolicy: 'no-referrer',
      })
      if (!result.ok) throw Error()
      const data = await result.json()
      const selected = app ? data.update : data
      if (selected === null || selected?.version === version) return setStatus('current')
      if (
        typeof selected?.version !== 'string' ||
        !/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(selected.version)
      )
        throw Error()
      if (!newer(selected.version)) return setStatus('current')
      if (app) {
        if (
          !production ||
          !Number.isSafeInteger(selected.size) ||
          selected.size <= 0 ||
          !/^[a-f0-9]{64}$/.test(selected.sha256)
        )
          throw Error()
      }
      setUpdate(selected)
      setStatus('available')
    } catch {
      setStatus('failed')
    } finally {
      clearTimeout(timeout)
    }
  }
  return (
    <Dialog title="版本与更新" close={close} back={back} className="update-panel">
      <div className="panel-body">
        <div className="version-card">
          <Logo size={66} />
          <h3>{brand()}</h3>
          <small>{version}</small>
        </div>
        {status === 'current' && (
          <p className="send-status" role="status">
            <CheckCircle2 size={16} />
            暂无可用更新
          </p>
        )}
        {status === 'failed' && (
          <p className="error" role="alert">
            暂时无法确认版本，请稍后重试。
          </p>
        )}
        {update && app && (
          <>
            <b>
              发现新版本 {update.version} · {bytes(update.size)}
            </b>
            <p className="hint">
              请在系统浏览器下载并核对文件摘要。
              {native === 'windows' ? '选择原目录即可更新当前安装。' : '安装时请确认系统提示更新已有应用。'}
            </p>
            <p className="digest">SHA-256 · {update.sha256}</p>
            <a
              className="primary"
              target="_blank"
              rel="noreferrer noopener"
              href={
                defaultServer +
                '/api/updates/' +
                native +
                '/' +
                update.version +
                (native === 'android' ? '.apk' : '.exe')
              }
            >
              <Download size={15} /> 下载更新
            </a>
          </>
        )}
        {update && !app && native !== 'ios' && (
          <button className="primary" onClick={() => location.reload()}>
            刷新至 {update.version}
          </button>
        )}
        {native === 'ios' ? (
          <p className="hint">请通过原安装渠道获取更新。</p>
        ) : (
          <button className="secondary" disabled={status === 'busy'} onClick={() => void check()}>
            {status === 'busy' ? <Spinner /> : '检查更新'}
          </button>
        )}
      </div>
    </Dialog>
  )
}
