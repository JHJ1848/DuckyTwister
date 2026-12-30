import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { History, RefreshCw, ShieldCheck, UserRoundX, VolumeX } from 'lucide-react'
import {
  day,
  errorText,
  time,
  type Action,
  type Client,
  type Decision,
  type Incoming,
  type Message,
  type Report,
} from './model'
import { RequestError } from './remote'
import type { Rooms } from './useRooms'
import { Avatar, Dialog, Empty, IconButton, PhotoView, Spinner } from './ui'
import './governance.css'

type Props = { chat: Rooms; close: () => void; back: () => void }
type ShowPhoto = (message: Message) => void
const tabs = { reports: '待审核', mutes: '禁言中', actions: '处理记录' }
type Tab = keyof typeof tabs
type View = Tab | 'blocks'
const labels: Record<Action['action'], string> = {
  dismiss: '驳回举报',
  remove: '移除消息',
  mute: '禁言',
  remove_mute: '移除并禁言',
  unmute: '解除禁言',
}
const decisions: Decision[] = ['dismiss', 'remove', 'mute', 'remove_mute']
const durations = [
  [10, '10 分钟'],
  [60, '1 小时'],
  [1440, '1 天'],
  [10080, '7 天'],
] as const
const stamp = (value: number) => day(value) + ' ' + time(value)

async function query(client: Client, view: View) {
  switch (view) {
    case 'blocks':
      return { view, rows: await client.blocks() } as const
    case 'reports':
      return { view, rows: await client.reports() } as const
    case 'mutes':
      return { view, rows: await client.mutes() } as const
    case 'actions':
      return { view, rows: await client.actions() } as const
  }
}

// Keep only the active view. Old requests cannot restore content after a
// recall, reconnect, block, account deletion, or loss of access.
function useList({ client, listeners, status, revision, notice }: Rooms, view: View) {
  const [list, setList] = useState<Awaited<ReturnType<typeof query>>>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const mounted = useRef(false)
  const sequence = useRef(0)
  const timer = useRef(0)
  const clear = useCallback(() => {
    ++sequence.current
    clearTimeout(timer.current)
    setList(undefined)
    fail('')
  }, [])
  const refresh = useCallback(() => {
    clear()
    const request = sequence.current
    timer.current = window.setTimeout(async () => {
      try {
        const result = await query(client, view)
        if (request === sequence.current) setList(result)
      } catch (e) {
        if (request === sequence.current) fail(errorText(e))
      }
    }, 50)
  }, [clear, client, view])
  useLayoutEffect(() => {
    mounted.current = true
    const events = listeners.current
    const receive = (event: Incoming) => {
      if (event.type === 'down' || event.type === 'expired') clear()
      else if (
        event.type === 'ready' ||
        event.type === 'blocks' ||
        event.type === 'accountDeleted' ||
        (view !== 'blocks' && event.type === 'reports') ||
        (view === 'reports' && event.type === 'recall')
      )
        refresh()
    }
    events.add(receive)
    if (status === 'down') clear()
    else refresh()
    return () => {
      mounted.current = false
      ++sequence.current
      clearTimeout(timer.current)
      events.delete(receive)
    }
  }, [listeners, clear, refresh, view, revision, status])
  useEffect(() => {
    if (list?.view !== 'mutes' || !list.rows.length) return
    const next = list.rows.reduce((min, row) => Math.min(min, row.mutedUntil), Infinity)
    // A device clock ahead of the server must not create a tight retry loop.
    const delay = next - Date.now()
    const expiry = window.setTimeout(refresh, delay > 0 ? delay : 15_000)
    return () => clearTimeout(expiry)
  }, [list, refresh])
  async function run(task: () => Promise<void>, success?: string) {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    try {
      await task()
      if (!mounted.current) return
      if (success) notice(success)
      refresh()
    } catch (e) {
      if (!mounted.current) return
      if (e instanceof RequestError && (e.status === 401 || e.status === 403)) {
        clear()
        fail(errorText(e))
      } else {
        notice(errorText(e))
        refresh()
      }
    } finally {
      writing.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return { list, error, busy, refresh, run }
}

export function BlockPanel({ chat, close, back }: Props) {
  return (
    <Dialog title="屏蔽名单" close={close} back={back} className="governance">
      <List chat={chat} view="blocks" />
    </Dialog>
  )
}

export function ModerationPanel({ chat, close, back, showPhoto }: Props & { showPhoto: ShowPhoto }) {
  const [view, switchTo] = useState<Tab>('reports')
  return (
    <Dialog title="广场管理" close={close} back={back} className="governance">
      {chat.me.moderator ? (
        <List key={view} view={view} chat={chat} switchTo={switchTo} showPhoto={showPhoto} />
      ) : (
        <div className="panel-body">
          <p className="error" role="alert">
            仅管理员可访问广场管理
          </p>
        </div>
      )}
    </Dialog>
  )
}

const empty = {
  blocks: [UserRoundX, '还没有屏蔽任何人'],
  reports: [ShieldCheck, '暂无待审核的举报'],
  mutes: [VolumeX, '当前没有被禁言的成员'],
  actions: [History, '暂无处理记录'],
} as const

function List({
  chat,
  view,
  switchTo,
  showPhoto,
}: {
  chat: Rooms
  view: View
  switchTo?: (tab: Tab) => void
  showPhoto?: ShowPhoto
}) {
  const { list, error, busy, refresh, run } = useList(chat, view)
  const [Icon, title] = empty[view]
  const [selection, select] = useState<{ id: number; action: Action['action'] }>()
  const offline = chat.status === 'down'
  useLayoutEffect(() => {
    if (!list) select(undefined)
  }, [list])
  return (
    <>
      <div className="governance-tools">
        {switchTo ? (
          <div className="governance-tabs" role="group" aria-label="管理内容">
            {(Object.keys(tabs) as Tab[]).map((tab) => (
              <button key={tab} aria-pressed={view === tab} onClick={() => switchTo(tab)} disabled={busy}>
                {tabs[tab]}
              </button>
            ))}
          </div>
        ) : (
          <p className="hint">解除后，你将重新看到对方的广场消息。</p>
        )}
        <IconButton label="刷新" onClick={offline ? () => chat.link.current?.retry() : refresh} disabled={busy}>
          <RefreshCw size={17} />
        </IconButton>
      </div>
      <div className="panel-body governance-list" aria-busy={busy}>
        {offline ? (
          <p className="hint" role="status">
            连接已断开，正在重连…
          </p>
        ) : error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : !list ? (
          <div className="loading">
            <Spinner />
          </div>
        ) : !list.rows.length ? (
          <Empty icon={<Icon />} title={title} />
        ) : list.view === 'blocks' ? (
          list.rows.map((user) => (
            <div className="governance-person" key={user.id}>
              <Avatar user={{ ...user, avatarVersion: null }} />
              <b>{user.name}</b>
              <button
                className="text-btn"
                disabled={busy}
                onClick={() => void run(() => chat.block(user.id, false))}
              >
                解除屏蔽
              </button>
            </div>
          ))
        ) : list.view === 'reports' ? (
          list.rows.map((report) => (
            <Review
              key={report.id}
              chat={chat}
              report={report}
              showPhoto={showPhoto}
              busy={busy}
              selected={selection?.id === report.id ? selection.action : undefined}
              choose={(action) => select(action && { id: report.id, action })}
              run={run}
            />
          ))
        ) : list.view === 'mutes' ? (
          list.rows.map(({ user, mutedUntil }) => (
            <article key={user.id}>
              <div className="governance-person">
                <Avatar user={chat.profiles.get(user.id) || user} />
                <div>
                  <b>{(chat.profiles.get(user.id) || user).name}</b>
                  <small>至 {stamp(mutedUntil)}</small>
                </div>
                <button
                  className="text-btn"
                  disabled={busy || selection?.id === user.id}
                  onClick={() => select({ id: user.id, action: 'unmute' })}
                >
                  解除禁言
                </button>
              </div>
              {selection?.id === user.id && (
                <Confirm
                  action="unmute"
                  busy={busy}
                  cancel={() => select(undefined)}
                  confirm={() => void run(() => chat.client.unmute(user.id), '已解除禁言')}
                />
              )}
            </article>
          ))
        ) : (
          list.rows.map((row) => (
            <article key={row.id} className="governance-action">
              <div>
                <b>{labels[row.action]}</b>
                <time>{stamp(row.createdAt)}</time>
              </div>
              <p>
                管理员 {row.moderatorId ? '#' + row.moderatorId : '已匿名'} · 成员{' '}
                {row.userId ? '#' + row.userId : '已匿名'}
                {row.messageId && ' · 消息 #' + row.messageId}
              </p>
            </article>
          ))
        )}
      </div>
    </>
  )
}

function Review({
  chat,
  report,
  showPhoto,
  selected,
  choose,
  busy,
  run,
}: {
  chat: Rooms
  report: Report
  showPhoto?: ShowPhoto
  selected?: Action['action']
  choose: (action?: Decision) => void
  busy: boolean
  run: ReturnType<typeof useList>['run']
}) {
  const { message, reason, createdAt } = report
  const author = chat.profiles.get(message.user.id) || message.user
  if (message.recalled || chat.recalled.has(message.id)) return null
  return (
    <article className="governance-review">
      <div className="governance-person">
        <Avatar user={author} size={32} />
        <b>{author.name}</b>
        <time>{stamp(message.createdAt)}</time>
      </div>
      {message.image && showPhoto && (
        <PhotoView client={chat.client} message={message} open={() => showPhoto(message)} />
      )}
      {message.text && <p dir="auto">{message.text}</p>}
      <div className="governance-reason">
        <small>举报原因 · {stamp(createdAt)}</small>
        <p dir="auto">{reason}</p>
      </div>
      <div className="governance-options">
        {decisions.map((action) => (
          <button
            key={action}
            aria-pressed={selected === action}
            disabled={busy}
            onClick={() => choose(action)}
          >
            {labels[action]}
          </button>
        ))}
      </div>
      {selected && selected !== 'unmute' && (
        <Confirm
          key={selected}
          action={selected}
          busy={busy}
          cancel={() => choose()}
          confirm={(minutes) => void run(() => chat.client.decide(report.id, selected, minutes), '已处理举报')}
        />
      )}
    </article>
  )
}

const descriptions = {
  dismiss: '驳回后将保留这条消息，发言者不受影响。',
  remove: '将从广场移除这条消息，无法恢复。',
  mute: '将保留这条消息，禁言期间该成员不能发言。',
  remove_mute: '将移除这条消息并禁言该成员，消息无法恢复。',
  unmute: '解除后，该成员可以立即发言。',
}
function Confirm({
  action,
  busy,
  cancel,
  confirm,
}: {
  action: Action['action']
  busy: boolean
  cancel: () => void
  confirm: (minutes?: number) => void
}) {
  const [duration, change] = useState(10)
  const [ready, setReady] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const mute = action === 'mute' || action === 'remove_mute'
  useLayoutEffect(() => {
    // Scrolling the inline prompt into view can move a button under a double tap.
    const timer = window.setTimeout(() => setReady(true), 320)
    ref.current?.scrollIntoView({ block: 'nearest' })
    ref.current?.querySelector<HTMLElement>('select,button')?.focus({ preventScroll: true })
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="governance-confirm" ref={ref}>
      <p>{descriptions[action]}</p>
      {mute && (
        <label>
          禁言时长
          <select value={duration} disabled={busy} onChange={(e) => change(Number(e.target.value))}>
            {durations.map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div>
        <button className="secondary" disabled={busy} onClick={cancel}>
          取消
        </button>
        <button
          className={'primary' + (mute || action === 'remove' ? ' destructive' : '')}
          disabled={busy || !ready}
          onClick={() => confirm(mute ? duration : undefined)}
        >
          {busy ? <Spinner /> : '确认' + labels[action]}
        </button>
      </div>
    </div>
  )
}
