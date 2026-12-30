import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
  CalendarDays,
  Check,
  File,
  FolderOpen,
  Images,
  Link2,
  LocateFixed,
  Mic,
  SlidersHorizontal,
} from 'lucide-react'
import { getLocale, number, t } from './i18n'
import { errorText, type Client, type Incoming, type Member, type Message, type Query } from './model'
import type { Rooms } from './useRooms'
import { Avatar, Dialog, Empty, IconButton, SearchField, Spinner } from './ui'
import { LinkText } from './links'
import { VoicePlayer } from './Voice'
import { FileCard, cancelFileDownloads, downloadFile, photoDownload } from './FileCard'
import { ResourceTimeline, type ResourceKind } from './ResourceTimeline'
import { ResourcesViewer } from './ResourcesViewer'
import { AlbumTile } from './albumTile'
import './resources.css'

const tabs = [
  { id: 'image', label: '相册', icon: Images },
  { id: 'file', label: '文件', icon: File },
  { id: 'link', label: '链接', icon: Link2 },
  { id: 'voice', label: '语音', icon: Mic },
] as const
const fileGroups = [
  { label: '文档', extensions: ['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'odt', 'ppt', 'pptx'] },
  { label: '表格', extensions: ['xlsx', 'xls', 'ods', 'csv', 'tsv'] },
  { label: '压缩包', extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'] },
  { label: '音视频文件', extensions: ['mp3', 'wav', 'm4a', 'ogg', 'mp4', 'mov', 'avi', 'mkv'] },
] as const
type Filters = { month: string; days?: number; senders: number[]; formats: number[]; extension: string }
type Range = [number, number]
type Feed = { micro?: boolean; messages: Message[]; before?: number; latest: number }
const initial: Filters = { month: '', senders: [], formats: [], extension: '' }
const empty: Feed = { messages: [], latest: 0 }
const sessionFeeds = new WeakMap<Client, Map<string, Feed>>()

function dateRange(filters: Filters): Range | undefined {
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) {
    const [year, month] = filters.month.split('-').map(Number)
    return [new Date(year, month - 1, 1).getTime(), new Date(year, month, 1).getTime()]
  }
  if (filters.days) {
    const end = new Date()
    const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - filters.days + 1)
    return [start.getTime(), new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1).getTime()]
  }
}

function kindIs(message: Message, kind: ResourceKind) {
  if (message.recalled) return false
  if (kind === 'image') return !!message.image && !message.officialSticker && !message.stickerId
  if (kind === 'file') return !!message.document
  if (kind === 'voice') return !!message.voice
  return /(?:https?:\/\/|www\.)/i.test(message.text)
}

function fileExtensions(filters: Filters) {
  const typed = filters.extension.trim().replace(/^\./, '').toLowerCase()
  return [
    ...new Set([
      ...filters.formats.flatMap((i) => fileGroups[i].extensions),
      ...(/^[a-z0-9]{1,12}$/.test(typed) ? [typed] : []),
    ]),
  ]
}

function historyOptions(kind: ResourceKind, filters: Filters, advanced: boolean): Query {
  if (!advanced) return { images: 1, limit: 48 }
  const range = dateRange(filters)
  const extensions = kind === 'file' ? fileExtensions(filters) : []
  return {
    limit: 48,
    filters: JSON.stringify({
      order: 'newest',
      types: [kind],
      senders: filters.senders,
      ranges: range ? [range] : undefined,
      extensions: extensions.length ? extensions : undefined,
    }),
  }
}

function useResources(chat: Rooms, kind: ResourceKind, filters: Filters) {
  const { client, active, revision, listeners } = chat
  const room = active?.id
  const advanced = client.imV2 || client.imV4 || false
  const params = useMemo(() => historyOptions(kind, filters, advanced), [kind, filters, advanced])
  const unavailable = kind === 'file' && !client.imV4
  const key = JSON.stringify([client.key, room, active?.floor, revision, chat.localCutoff, params, unavailable])
  const [feed, setFeed] = useState<{ key: string; value: Feed }>()
  const [error, fail] = useState<{ key: string; text: string }>()
  const [busy, wait] = useState('')
  const [retry, refresh] = useState(0)
  const pending = useRef<AbortController | undefined>(undefined)
  const current = useRef<Feed>(empty)
  const latest = useRef(active?.lastMessage?.id || 0)
  latest.current = active?.lastMessage?.id || 0
  const remembered = useMemo(() => {
    const stored = sessionFeeds.get(client) ?? new Map<string, Feed>()
    sessionFeeds.set(client, stored)
    return stored
  }, [client])

  function store(value: Feed) {
    current.current = value
    setFeed({ key, value })
    remembered.delete(key)
    remembered.set(key, value)
    if (remembered.size > 12) remembered.delete(remembered.keys().next().value!)
  }

  async function load(controller: AbortController, before?: number) {
    if (!room) return
    const requestLatest = latest.current
    pending.current = controller
    wait(key)
    fail(undefined)
    try {
      const page = await client.history(room, { ...params, before }, controller.signal)
      if (controller.signal.aborted) return
      const ordered = advanced ? page.messages : page.messages.slice().reverse()
      const loaded = before
        ? current.current.messages
        : current.current.messages.filter((message) => message.id > requestLatest)
      const seen = new Set(loaded.map((message) => message.id))
      const appended = ordered.filter((message) => kindIs(message, kind) && !seen.has(message.id))
      const value = {
        micro: page.micro === true,
        messages: [...loaded, ...appended],
        before: page.more ? ordered.at(-1)?.id : undefined,
        latest: latest.current,
      }
      store(value)
      return appended
    } catch (reason) {
      if (!controller.signal.aborted) {
        if ([401, 403, 404, 410].includes((reason as { status?: number })?.status ?? 0)) {
          remembered.clear()
          current.current = empty
          setFeed(undefined)
        }
        fail({ key, text: errorText(reason) })
      }
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        wait('')
      }
    }
  }

  useEffect(() => {
    if (unavailable) {
      wait('')
      return
    }
    const cached = remembered.get(key)
    current.current = cached ?? empty
    setFeed(cached ? { key, value: cached } : undefined)
    fail(undefined)
    const onChange = (event: Incoming) => {
      if (event.type === 'recall' && current.current.messages.some((m) => m.id === event.message.id)) {
        remembered.clear()
        store({
          ...current.current,
          messages: current.current.messages.filter((m) => m.id !== event.message.id),
        })
        cancelFileDownloads(client, [event.message.id])
      }
      if (event.type !== 'message' || event.message.roomId !== room || !kindIs(event.message, kind)) return
      const message = event.message
      const range = dateRange(filters)
      if (range && (message.createdAt < range[0] || message.createdAt >= range[1])) return
      if (filters.senders.length && !filters.senders.includes(message.user.id)) return
      const extensions = kind === 'file' ? fileExtensions(filters) : []
      if (
        extensions.length &&
        !extensions.includes(message.document?.name.split('.').at(-1)?.toLowerCase() || '')
      )
        return
      if (current.current.messages.some((entry) => entry.id === message.id)) return
      store({
        ...current.current,
        messages: [message, ...current.current.messages],
        latest: Math.max(latest.current, message.id),
      })
    }
    listeners.current.add(onChange)
    let timer: number | undefined
    if (!cached || cached.latest !== latest.current || retry) {
      const controller = new AbortController()
      wait(key)
      timer = window.setTimeout(() => void load(controller), filters.extension ? 250 : 0)
    } else wait('')
    return () => {
      clearTimeout(timer)
      pending.current?.abort()
      pending.current = undefined
      listeners.current.delete(onChange)
    }
  }, [key, client, listeners, remembered, retry])

  const currentFeed = feed?.key === key ? feed.value : empty
  const errorTextValue = error?.key === key ? error.text : ''
  const messages = useMemo(
    () => currentFeed.messages.filter((item) => item.id > chat.localCutoff && !chat.recalled.has(item.id)),
    [currentFeed.messages, chat.recalled, chat.localCutoff],
  )
  function next() {
    if (pending.current || !currentFeed.before) return
    return load(new AbortController(), currentFeed.before)
  }
  return {
    key,
    messages,
    micro: currentFeed.micro === true,
    unavailable,
    more: Boolean(currentFeed.before),
    loading: busy === key,
    error: errorTextValue,
    next,
    retry: () => (currentFeed.before ? void next() : refresh((n) => n + 1)),
  }
}

function SenderFilter({
  chat,
  ids,
  change,
}: {
  chat: Rooms
  ids: number[]
  change: (value: number[]) => void
}) {
  const [open, toggle] = useState(false)
  const [q, search] = useState('')
  const [list, setList] = useState<Member[]>([])
  const [cursor, after] = useState<number>()
  const [more, setMore] = useState(false)
  const [loading, wait] = useState(false)
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const room = chat.active?.id
  useEffect(() => {
    if (!open || !room) return
    const controller = new AbortController()
    wait(true)
    fail('')
    const timer = setTimeout(
      async () => {
        try {
          const people = await chat.client.members(room, q.trim(), cursor, controller.signal)
          if (controller.signal.aborted) return
          setMore(people.length === 40)
          setList((existing) =>
            cursor
              ? [...new Map([...existing, ...people].map((person) => [person.id, person])).values()]
              : people,
          )
        } catch (reason) {
          if (!controller.signal.aborted) fail(errorText(reason))
        } finally {
          if (!controller.signal.aborted) wait(false)
        }
      },
      q ? 220 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [open, room, q, cursor, attempt, chat.client])
  return (
    <details className="resource-sender" onToggle={(event) => toggle(event.currentTarget.open)}>
      <summary>
        {t('发送用户')}
        {ids.length > 0 && ` (${number(ids.length)})`}
      </summary>
      <SearchField
        placeholder={t('搜索昵称（含离线成员）')}
        value={q}
        change={(value) => {
          search(value)
          after(undefined)
          setList([])
        }}
      />
      <div className="resource-sender-authors">
        {[chat.me, ...list.filter((person) => person.id !== chat.me.id)].map((person) => {
          const selected = ids.includes(person.id)
          return (
            <button
              type="button"
              key={person.id}
              aria-pressed={selected}
              onClick={() => change(selected ? ids.filter((id) => id !== person.id) : [...ids, person.id])}
            >
              <Avatar user={person} size={23} />
              <span>{person.id === chat.me.id ? t('自己') : person.name}</span>
            </button>
          )
        })}
      </div>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" className="text-btn" onClick={() => retry((n) => n + 1)}>
            {t('重试')}
          </button>
        </p>
      ) : loading ? (
        <Spinner />
      ) : (
        more && (
          <button type="button" className="text-btn" onClick={() => after(list.at(-1)?.id)}>
            {t('更多成员')}
          </button>
        )
      )}
    </details>
  )
}

function FiltersView({
  chat,
  kind,
  value,
  change,
}: {
  chat: Rooms
  kind: ResourceKind
  value: Filters
  change: (value: Filters) => void
}) {
  return (
    <div className="resource-filters" id="resource-filters">
      <div className="resource-time-filters">
        <label>
          {t('时间')}
          <select
            value={value.days || ''}
            onChange={(event) => change({ ...value, days: +event.target.value || undefined, month: '' })}
          >
            <option value="">{t('全部时间')}</option>
            <option value="7">{t('最近 7 天')}</option>
            <option value="30">{t('最近 30 天')}</option>
          </select>
        </label>
        <label>
          {t('跳转月份')}
          <input
            type="month"
            placeholder="YYYY-MM"
            value={value.month}
            onChange={(event) => change({ ...value, month: event.target.value, days: undefined })}
          />
        </label>
      </div>
      {kind === 'file' && (
        <fieldset className="resource-format">
          <legend>{t('文件类型')}</legend>
          <div>
            {fileGroups.map((item, index) => (
              <button
                type="button"
                key={item.label}
                aria-pressed={value.formats.includes(index)}
                onClick={() =>
                  change({
                    ...value,
                    formats: value.formats.includes(index)
                      ? value.formats.filter((id) => id !== index)
                      : [...value.formats, index],
                  })
                }
              >
                {t(item.label)}
              </button>
            ))}
          </div>
          <label>
            {t('文件扩展名')}
            <input
              value={value.extension}
              maxLength={13}
              placeholder=".ext"
              onChange={(event) => change({ ...value, extension: event.target.value })}
            />
          </label>
        </fieldset>
      )}
      <SenderFilter chat={chat} ids={value.senders} change={(senders) => change({ ...value, senders })} />
      <button type="button" className="text-btn" onClick={() => change(initial)}>
        {t('重置筛选')}
      </button>
    </div>
  )
}

function stamp(message: Message) {
  return new Date(message.createdAt).toLocaleTimeString(getLocale(), { hour: 'numeric', minute: '2-digit' })
}

export function Resources({
  chat,
  close,
  jump,
}: {
  chat: Rooms
  close: () => void
  jump: (message: Message) => void
}) {
  const [kind, setKind] = useState<ResourceKind>('image')
  const [filters, setFilters] = useState<Filters>(initial)
  const [expanded, expand] = useState(false)
  const [selecting, select] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set())
  const [viewer, showViewer] = useState<number>()
  const [batchProgress, setProgress] = useState<number>()
  const batch = useRef<{ cancelled: boolean; ids: number[] } | undefined>(undefined)
  const feed = useResources(chat, kind, filters)
  const advanced = chat.client.imV2 || chat.client.imV4
  const available = tabs.filter((tab) => tab.id === 'image' || tab.id === 'file' || advanced)
  const active = tabs.find((tab) => tab.id === kind)!
  const index = feed.messages.findIndex((message) => message.id === viewer)
  const image = feed.messages[index]
  const picked = feed.messages.filter((message) => selected.has(message.id))

  useEffect(
    () => () => {
      stopBatch()
    },
    [chat.client, chat.revision, chat.active?.id],
  )

  useEffect(() => {
    resetSelection()
    setKind('image')
    setFilters(initial)
  }, [chat.client, chat.active?.id, chat.active?.floor])

  function stopBatch() {
    if (!batch.current) return
    batch.current.cancelled = true
    cancelFileDownloads(chat.client, batch.current.ids)
    batch.current = undefined
  }

  function resetSelection() {
    stopBatch()
    select(false)
    setProgress(undefined)
    setSelected(new Set())
    showViewer(undefined)
  }

  function toggle(message: Message) {
    if (batch.current) return
    setSelected((old) => {
      const next = new Set(old)
      if (next.has(message.id)) next.delete(message.id)
      else next.add(message.id)
      return next
    })
  }

  async function savePicked() {
    if (!picked.length || batch.current) return
    const work = { cancelled: false, ids: picked.map((message) => message.id) }
    batch.current = work
    setProgress(0)
    let done = 0
    try {
      for (const message of picked) {
        if (work.cancelled || chat.recalled.has(message.id)) break
        const file = photoDownload(message)
        if (!(await downloadFile(chat.client, message, file.kind, file.name)) || work.cancelled) break
        setProgress(++done)
      }
      if (!work.cancelled) {
        if (done === picked.length) {
          chat.notice(t('已提交所选图片下载'))
          setSelected(new Set())
          select(false)
        } else chat.notice(t('部分图片未保存，请重试'))
      }
    } finally {
      if (batch.current === work) {
        batch.current = undefined
        setProgress(undefined)
      }
    }
  }

  function pickTab(value: ResourceKind) {
    resetSelection()
    setKind(value)
  }

  const tr = (key: string) => t(key)
  return (
    <>
      <Dialog className="resources-dialog" title={tr('聊天资源')} close={close}>
        <div className="resource-tools">
          <div className="resource-tabs" role="group" aria-label={tr('资源分类')}>
            {available.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => pickTab(id)}>
                <Icon size={16} />
                <span>{tr(label)}</span>
              </button>
            ))}
          </div>
          <div className="resource-tools-row">
            {advanced && !feed.unavailable && (
              <button
                type="button"
                className="secondary resource-tool"
                aria-controls={expanded ? 'resource-filters' : undefined}
                aria-expanded={expanded}
                onClick={() => expand(!expanded)}
              >
                <SlidersHorizontal size={16} />
                {tr('筛选')}
                {(filters.senders.length > 0 ||
                  filters.days ||
                  filters.month ||
                  filters.formats.length > 0 ||
                  filters.extension) && <span className="resource-filter-dot" />}
              </button>
            )}
            {filters.month && (
              <button
                type="button"
                className="resource-month"
                onClick={() => {
                  resetSelection()
                  setFilters({ ...filters, month: '' })
                }}
                title={tr('清除月份')}
              >
                <CalendarDays size={15} />
                {filters.month}
              </button>
            )}
            {kind === 'image' && (
              <button
                type="button"
                className="text-btn resource-tool"
                onClick={() => (selecting ? resetSelection() : select(true))}
              >
                {selecting ? tr('取消选择') : tr('选择图片')}
              </button>
            )}
          </div>
          {expanded && advanced && !feed.unavailable && (
            <FiltersView
              chat={chat}
              kind={kind}
              value={filters}
              change={(value) => {
                resetSelection()
                setFilters(value)
              }}
            />
          )}
        </div>
        <ResourceTimeline
          key={feed.key}
          kind={kind}
          items={feed.messages}
          more={feed.more}
          footer={
            feed.unavailable ? (
              <div className="resource-status" role="status">
                {tr('文件页暂不可用。请重新连接，若仍不可用请联系管理员升级服务。')}
              </div>
            ) : feed.error ? (
              <div className="resource-status" role="alert">
                <span>{feed.error}</span>
                <button type="button" className="text-btn" onClick={feed.retry}>
                  {tr('重试')}
                </button>
              </div>
            ) : feed.loading ? (
              <div className="resource-status" role="status">
                <Spinner />
                {tr('正在加载资源')}
              </div>
            ) : feed.more ? (
              <button type="button" className="secondary resource-more" onClick={() => void feed.next()}>
                {tr('加载更多')}
              </button>
            ) : !feed.messages.length ? (
              <Empty icon={<active.icon />} title={tr('没有找到资源')} />
            ) : null
          }
          renderItem={(message) => {
            const user = chat.profiles.get(message.user.id) || message.user
            if (kind === 'image')
              return (
                <div className="resource-cell" key={message.id}>
                  <div inert={selecting || undefined}>
                    <AlbumTile
                      client={chat.client}
                      micro={feed.micro}
                      message={message}
                      open={() => showViewer(message.id)}
                    />
                  </div>
                  {selecting && (
                    <button
                      type="button"
                      className="resource-choose"
                      aria-pressed={selected.has(message.id)}
                      aria-label={`${tr('选择图片')} · ${user.name} ${stamp(message)}`}
                      onClick={() => toggle(message)}
                    >
                      <span>{selected.has(message.id) && <Check size={16} />}</span>
                    </button>
                  )}
                </div>
              )
            return (
              <article className={'resource-list-item ' + kind} key={message.id}>
                <div className="resource-item-sender">
                  <Avatar user={user} size={21} />
                  <b>{user.name}</b>
                  <time dateTime={new Date(message.createdAt).toISOString()}>{stamp(message)}</time>
                  <IconButton label={tr('定位消息')} onClick={() => jump(message)}>
                    <LocateFixed />
                  </IconButton>
                </div>
                {kind === 'file' ? (
                  <FileCard client={chat.client} message={message} />
                ) : kind === 'voice' ? (
                  <VoicePlayer client={chat.client} message={message} />
                ) : (
                  <div className="resource-link">
                    <LinkText text={message.text} />
                  </div>
                )}
              </article>
            )
          }}
        />
        {selecting && (
          <div className="resource-batch">
            <span role="status">
              {batchProgress === undefined
                ? `${tr('选择图片')} · ${number(picked.length)}`
                : `${tr('正在保存')} ${number(batchProgress)} / ${number(picked.length)}`}
            </span>
            <button
              className="secondary resource-tool"
              type="button"
              disabled={!picked.length || batchProgress !== undefined}
              onClick={() => {
                for (const message of picked) if (!chat.saved.includes(message.id)) chat.bookmark(message)
                resetSelection()
              }}
            >
              <Bookmark size={15} />
              {tr('收藏')}
            </button>
            <button
              className="primary resource-tool"
              type="button"
              disabled={!picked.length}
              onClick={() => {
                if (batch.current) {
                  stopBatch()
                  setProgress(undefined)
                } else void savePicked()
              }}
            >
              <DownloadIcon active={batchProgress !== undefined} />
              {tr(batchProgress === undefined ? '保存图片' : '取消下载')}
            </button>
          </div>
        )}
      </Dialog>
      {image && kind === 'image' && (
        <ResourcesViewer
          chat={chat}
          message={image}
          close={() => showViewer(undefined)}
          jump={jump}
          previous={index > 0 ? () => showViewer(feed.messages[index - 1]?.id) : undefined}
          next={
            index < feed.messages.length - 1
              ? () => showViewer(feed.messages[index + 1]?.id)
              : feed.more && !feed.loading
                ? () => {
                    void feed.next()?.then((appended) => {
                      if (appended?.[0]) showViewer((old) => (old === image.id ? appended[0].id : old))
                    })
                  }
                : undefined
          }
        />
      )}
    </>
  )
}

function DownloadIcon({ active }: { active: boolean }) {
  return active ? <Spinner /> : <FolderOpen size={15} />
}
