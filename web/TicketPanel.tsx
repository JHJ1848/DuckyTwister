import { useCallback, useEffect, useRef, useState } from 'react'
import { ImagePlus, LockKeyhole, MessageCircle, RefreshCw, Send, X } from 'lucide-react'
import { Dialog, IconButton, useObjectURL } from './ui'
import { bytes, day, errorText, time, type FeedbackItem, type Incoming } from './model'
import { number } from './i18n'
import type { Rooms } from './useRooms'
import './ticket-panel.css'

export function TicketPanel({ chat, close }: { chat: Rooms; close: () => void }) {
  const { client, listeners } = chat
  const [text, write] = useState('')
  const [file, attach] = useState<File>()
  const [items, setItems] = useState<FeedbackItem[]>()
  const [enabled, enable] = useState(!!client.botEnabled)
  const [error, fail] = useState('')
  const [refreshError, report] = useState('')
  const [sent, confirm] = useState<number>()
  const [busy, working] = useState(false)
  const image = useObjectURL(file)
  const upload = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const live = useRef(false)
  const length = Array.from(text).length
  const refresh = useCallback(async () => {
    const request = ++sequence.current
    enable(!!client.botEnabled)
    // Older servers do not expose this route. A paused bot on a current
    // server still allows users to review previous submissions.
    if (!client.imV4 && !client.botEnabled) {
      setItems([])
      return
    }
    try {
      const rows = await client.feedback()
      if (request !== sequence.current) return
      setItems(rows)
      report('')
    } catch (e) {
      if (request === sequence.current) report(errorText(e))
    }
  }, [client])
  useEffect(() => {
    live.current = true
    let timer = 0
    const updates = (event: Incoming) => {
      if (event.type !== 'feedback' && event.type !== 'ready') return
      clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), 100)
    }
    listeners.current.add(updates)
    void refresh()
    return () => {
      live.current = false
      clearTimeout(timer)
      ++sequence.current
      listeners.current.delete(updates)
    }
  }, [listeners, refresh])
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy || !text.trim() || length > 4000 || !client.botEnabled) return
    working(true)
    fail('')
    confirm(undefined)
    try {
      const { id } = await client.submitFeedback(text.trim(), file)
      if (!live.current) return
      confirm(id)
      write('')
      attach(undefined)
      void refresh()
    } catch (e) {
      if (live.current) fail(errorText(e))
    } finally {
      if (live.current) working(false)
    }
  }
  return (
    <Dialog title="反馈问题" close={close} className="ticket-panel">
      <div className="panel-body">
        {enabled ? (
          <form onSubmit={submit}>
            <div className="ticket-private">
              <LockKeyhole size={15} />
              私密反馈，不会发布到广场
            </div>
            <label className="ticket-description">
              <textarea
                aria-label="问题描述"
                disabled={busy}
                rows={4}
                placeholder="发生了什么？可以写下操作步骤和期望结果。"
                value={text}
                onChange={(e) => {
                  write(e.target.value)
                  confirm(undefined)
                }}
              />
              <small className={length > 4000 ? 'danger' : ''}>
                {number(length)} / {number(4000)}
              </small>
            </label>
            <input
              hidden
              type="file"
              disabled={busy}
              ref={upload}
              accept="image/jpeg,image/png,image/webp"
              aria-label="选择截图"
              onChange={(e) => {
                const next = e.target.files?.[0]
                e.target.value = ''
                if (!next) return
                confirm(undefined)
                attach(undefined)
                if (!/^image\/(png|jpeg|webp)$/i.test(next.type) || !next.size || next.size > 4 * 1024 ** 2)
                  return fail('请选择不超过 4 MiB 的 PNG、JPG 或 WebP 截图')
                fail('')
                attach(next)
              }}
            />
            {file && (
              <div className="ticket-image">
                {image && <img src={image} alt="待上传截图" />}
                <small>{bytes(file.size)}</small>
                <IconButton disabled={busy} label="移除截图" onClick={() => attach(undefined)}>
                  <X size={17} />
                </IconButton>
              </div>
            )}
            <p className="ticket-privacy">
              仅提交你填写的内容、所选截图、平台、版本和联网状态。请先遮挡隐私，勿提交密码或验证码。
            </p>
            <div className="ticket-actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => upload.current?.click()}
              >
                <ImagePlus size={17} />
                {file ? '更换截图' : '添加截图'}
              </button>
              <button className="primary" disabled={busy || !text.trim() || length > 4000}>
                <Send size={16} />
                {busy ? '提交中…' : '提交反馈'}
              </button>
            </div>
            {error && (
              <p className="danger" role="alert">
                {error}
              </p>
            )}
            {sent !== undefined && <p role="status">已收到反馈 #{sent}</p>}
          </form>
        ) : (
          <p className="ticket-disabled" role="status">
            当前服务尚未开放反馈，请稍后再试。
          </p>
        )}
        <div className="ticket-history">
          <h3>我的反馈</h3>
          <IconButton label="刷新反馈" onClick={() => void refresh()}>
            <RefreshCw size={16} />
          </IconButton>
        </div>
        {refreshError && (
          <p role="alert" className="danger">
            {refreshError}
          </p>
        )}
        {!refreshError && !items?.length && <p className="ticket-empty">{items ? '暂无反馈' : '加载中…'}</p>}
        {items?.map((item) => (
          <article key={item.id}>
            <header>
              {item.private ? (
                <LockKeyhole size={14} aria-label="私密反馈" />
              ) : (
                <MessageCircle size={14} aria-label="广场消息" />
              )}
              <span>#{item.id}</span>
              <time dateTime={new Date(item.createdAt).toISOString()}>
                {day(item.createdAt)} {time(item.createdAt)}
              </time>
              <strong>{item.status === 'done' ? '已响应' : '待响应'}</strong>
            </header>
            <p>{item.text}</p>
            {item.hasScreenshot && (
              <small>
                <ImagePlus size={14} />
                已附截图
              </small>
            )}
            {item.reply && <p className="ticket-reply">{item.reply}</p>}
            {item.updates.length > 0 && (
              <ol>
                {item.updates.map((update, i) => (
                  <li key={i}>{update}</li>
                ))}
              </ol>
            )}
          </article>
        ))}
      </div>
    </Dialog>
  )
}
