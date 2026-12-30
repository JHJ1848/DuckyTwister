import { useEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Check, File, FolderOpen, Images, Link2, LocateFixed, Mic } from 'lucide-react'
import { getLocale, number, t } from './i18n'
import { errorText, type Client, type Incoming, type Message, type Query } from './model'
import type { Rooms } from './useRooms'
import { Avatar, Dialog, Empty, IconButton, PhotoView, Spinner } from './ui'
import { LinkText } from './links'
import { VoicePlayer } from './Voice'
import { FileCard, cancelFileDownloads, downloadFile, photoDownload } from './FileCard'
import { ResourceTimeline, type ResourceKind } from './ResourceTimeline'
import { ResourcesViewer } from './ResourcesViewer'
import { AlbumTile } from './albumTile'
import './resources.css'
import {
  FilterBar,
  FilterSummary,
  initial,
  mergeRanges,
  fileExtensions,
  useMonthNavigation,
  type Criteria as Filters,
  type WindowData,
} from './Filters'

const tabs = [
  { id: 'image', label: '相册', icon: Images },
  { id: 'file', label: '文件', icon: File },
  { id: 'link', label: '链接', icon: Link2 },
  { id: 'voice', label: '语音', icon: Mic },
] as const
type Feed = WindowData & { micro?: boolean; latest: number }
const sessionFilters = new WeakMap<Client, Map<string, { kind: ResourceKind; filters: Filters }>>()
const empty: Feed = { messages: [], latest: 0 }
const sessionFeeds = new WeakMap<Client, Map<string, Feed>>()

function kindIs(message: Message, kind: ResourceKind) {
  if (message.recalled) return false
  if (kind === 'image') return !!message.image && !message.officialSticker && !message.stickerId
  if (kind === 'file') return !!message.document
  if (kind === 'voice') return !!message.voice
  return /(?:https?:\/\/|www\.)/i.test(message.text)
}

function resourceTypes(kind: ResourceKind, filters: Filters): ResourceKind[] {
  return filters.types.length ? (filters.types as ResourceKind[]) : [kind]
}

function historyOptions(kind: ResourceKind, filters: Filters, advanced: boolean, cutoff: number): Query {
  if (!advanced) return { images: 1, limit: 48 }
  const types = resourceTypes(kind, filters)
  const extensions = types.includes('file') ? fileExtensions(filters) : []
  return {
    limit: 48,
    q: filters.q.trim(),
    filters: JSON.stringify({
      count: true,
      cutoff,
      order: 'newest',
      types,
      senders: filters.senders.map((sender) => sender.id),
      ranges: mergeRanges(filters.dates),
      extensions: extensions.length ? extensions : undefined,
    }),
  }
}

function useResources(chat: Rooms, kind: ResourceKind, filters: Filters) {
  const { client, active, revision, listeners } = chat
  const room = active?.id
  const advanced = client.imV2 || client.imV4 || false
  const params = useMemo(
    () => historyOptions(kind, filters, advanced, chat.localCutoff),
    [kind, filters, advanced, chat.localCutoff],
  )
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
      const appended = ordered.filter(
        (message) =>
          resourceTypes(kind, filters).some((type) => kindIs(message, type)) && !seen.has(message.id),
      )
      const value = {
        ...(before ? current.current : {}),
        total: before ? current.current.total : page.total,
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
          total: current.current.total === undefined ? undefined : Math.max(0, current.current.total - 1),
          messages: current.current.messages.filter((m) => m.id !== event.message.id),
        })
        cancelFileDownloads(client, [event.message.id])
      }
      if (event.type !== 'message' || event.message.roomId !== room || event.message.id <= chat.localCutoff)
        return
      const message = event.message
      const ranges = mergeRanges(filters.dates)
      if (
        ranges.length &&
        !ranges.some(([start, end]) => message.createdAt >= start && message.createdAt < end)
      )
        return
      if (filters.senders.length && !filters.senders.some((sender) => sender.id === message.user.id)) return
      const extensions = fileExtensions(filters)
      if (
        !resourceTypes(kind, filters).some(
          (type) =>
            kindIs(message, type) &&
            (type !== 'file' ||
              !extensions.length ||
              extensions.includes(message.document?.name.split('.').at(-1)?.toLowerCase() || '')),
        )
      )
        return
      const text = (message.text + '\n' + (message.document?.name ?? '')).toLowerCase()
      if (
        filters.q.trim() &&
        !filters.q
          .trim()
          .toLowerCase()
          .split(/\s+/u)
          .some((term) => text.includes(term))
      )
        return
      if (current.current.messages.some((entry) => entry.id === message.id)) return
      store({
        ...current.current,
        total: current.current.total === undefined ? undefined : current.current.total + 1,
        messages: current.current.after ? current.current.messages : [message, ...current.current.messages],
        latest: Math.max(latest.current, message.id),
      })
    }
    listeners.current.add(onChange)
    let timer: number | undefined
    if (!cached || cached.latest !== latest.current || retry) {
      const controller = new AbortController()
      wait(key)
      timer = window.setTimeout(() => void load(controller), filters.q ? 250 : 0)
    } else wait('')
    return () => {
      clearTimeout(timer)
      pending.current?.abort()
      pending.current = undefined
      listeners.current.delete(onChange)
    }
  }, [key, client, listeners, remembered, retry])

  const cachedFeed = feed?.key === key ? feed.value : remembered.get(key)
  const currentFeed = cachedFeed ?? empty
  const errorTextValue = error?.key === key ? error.text : ''
  const messages = useMemo(
    () => currentFeed.messages.filter((item) => item.id > chat.localCutoff && !chat.recalled.has(item.id)),
    [currentFeed.messages, chat.recalled, chat.localCutoff],
  )
  const navigation = useMonthNavigation(chat, key, params, currentFeed, (page, data) => {
    store({ ...data, micro: page.micro === true, latest: latest.current })
  })
  function next() {
    if (navigation.busy || pending.current || !currentFeed.before) return
    return load(new AbortController(), currentFeed.before)
  }
  return {
    key,
    navigation,
    data: cachedFeed && {
      ...cachedFeed,
      messages,
      total:
        cachedFeed.total === undefined
          ? undefined
          : Math.max(0, cachedFeed.total - (cachedFeed.messages.length - messages.length)),
    },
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
  const scope = [chat.active?.id, chat.active?.floor, chat.revision, chat.localCutoff].join(':')
  const saved = sessionFilters.get(chat.client)?.get(scope)
  const [kind, setKind] = useState<ResourceKind>(saved?.kind ?? 'image')
  const [filters, setFilters] = useState<Filters>(saved?.filters ?? initial)
  const types = resourceTypes(kind, filters)
  const mixed = types.length > 1
  const album = !mixed && types[0] === 'image'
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
    const map = sessionFilters.get(chat.client) ?? new Map()
    map.set(scope, { kind, filters })
    if (map.size > 12) map.delete(map.keys().next().value!)
    sessionFilters.set(chat.client, map)
  }, [chat.client, scope, kind, filters])
  function apply(value: Filters) {
    resetSelection()
    if (value.types.length === 1) setKind(value.types[0] as ResourceKind)
    setFilters({ ...value, ...(value.types.length === 1 && { types: [] }) })
  }
  const controls = { chat, value: filters, apply, resource: kind }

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
    setFilters({ ...filters, types: [], formats: [], extension: '' })
  }

  const tr = (key: string) => t(key)
  return (
    <>
      <Dialog className="resources-dialog" title={tr('聊天资源')} close={close}>
        <div className="resource-tools">
          <div className="resource-tabs" role="group" aria-label={tr('资源分类')}>
            {available.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" aria-pressed={types.includes(id)} onClick={() => pickTab(id)}>
                <Icon size={16} />
                <span>{tr(label)}</span>
              </button>
            ))}
          </div>
          <div className="resource-tools-row">
            {advanced && !feed.unavailable && (
              <FilterBar
                {...controls}
                disabled={feed.loading || feed.navigation.busy}
                locate={(range) => {
                  resetSelection()
                  void feed.navigation.locate(range)
                }}
              />
            )}
            {album && (
              <button
                type="button"
                className="text-btn resource-tool"
                onClick={() => (selecting ? resetSelection() : select(true))}
              >
                {selecting ? tr('取消选择') : tr('选择图片')}
              </button>
            )}
          </div>
        </div>
        {advanced && !feed.unavailable && (
          <FilterSummary {...controls} data={feed.data} navigation={feed.navigation} loading={feed.loading} />
        )}
        <ResourceTimeline
          key={feed.key}
          scrollKey={feed.key}
          jumpTo={feed.navigation.jumpTo}
          kind={mixed ? 'file' : kind}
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
          renderItem={(message, timeline) => {
            const user = chat.profiles.get(message.user.id) || message.user
            if (album)
              return (
                <div className="resource-cell" key={message.id}>
                  <div inert={selecting || undefined}>
                    <AlbumTile
                      client={chat.client}
                      micro={feed.micro}
                      message={message}
                      settled={timeline.settled}
                      imageSize={message.image?.width && message.image?.height ? undefined : timeline.imageSize}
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
            const itemKind = mixed ? types.find((type) => kindIs(message, type)) : kind
            return (
              <article className={'resource-list-item ' + itemKind} key={message.id}>
                <div className="resource-item-sender">
                  <Avatar user={user} size={21} />
                  <b>{user.name}</b>
                  <time dateTime={new Date(message.createdAt).toISOString()}>{stamp(message)}</time>
                  <IconButton label={tr('定位消息')} onClick={() => jump(message)}>
                    <LocateFixed />
                  </IconButton>
                </div>
                {itemKind === 'image' ? (
                  <div className="filter-mixed-photo">
                    <PhotoView message={message} client={chat.client} open={() => showViewer(message.id)} />
                  </div>
                ) : itemKind === 'file' ? (
                  <FileCard client={chat.client} message={message} />
                ) : itemKind === 'voice' ? (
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
      {image?.image && (
        <ResourcesViewer
          chat={chat}
          message={image}
          close={() => showViewer(undefined)}
          jump={jump}
          previous={album && index > 0 ? () => showViewer(feed.messages[index - 1]?.id) : undefined}
          next={
            !album
              ? undefined
              : index < feed.messages.length - 1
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
