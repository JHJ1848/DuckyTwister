import { BirdSticker } from './Sticker'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChevronDown, Clock3, Search, SlidersHorizontal, X } from 'lucide-react'
import { cache, day, errorText, excerpt, time, type Member, type Message, type Query, type User } from './model'
import type { Rooms } from './useRooms'
import { Avatar, Dialog, Empty, PhotoView, SearchField, Spinner } from './ui'
import { VoicePlayer } from './Voice'
import './search.css'

const kinds = { text: '文字', image: '图片', voice: '语音', link: '链接', reply: '引用', mention: '@ 消息' }
const relations = { mentionsMe: '@ 我的', iMentioned: '我 @ 的', repliesToMe: '回复我的', iReplied: '我回复的' }
const orders = { newest: '最新优先', oldest: '最早优先', relevance: '相关度优先' }
const presets = { today: '今天', yesterday: '昨天', week: '最近 7 天', month: '最近 30 天' }
type Kind = keyof typeof kinds
type Relation = keyof typeof relations
type Order = keyof typeof orders
type Preset = keyof typeof presets
type Range = [number, number]
type Dates = { id: string; label: string; range: Range }
type Criteria = {
  q: string
  dates: Dates[]
  types: Kind[]
  senders: User[]
  relations: Relation[]
  saved: boolean
  order: Order
}
type Results = { key: string; messages: Message[]; before?: number; beforeScore?: number }
type Remembered = { criteria: Criteria; results?: Results; top: number; editing: boolean }
type SearchProps = {
  chat: Rooms
  close: () => void
  jump: (m: Message) => void
  showPhoto: (m: Message) => void
}
type SearchQuery = { key: string; params: Query; chronological?: boolean; record?: boolean; empty?: boolean }
const initial: Criteria = {
  q: '',
  dates: [],
  types: [],
  senders: [],
  relations: [],
  saved: false,
  order: 'newest',
}
const remembered = new WeakMap<Rooms['client'], Map<string, Remembered>>()
const memberPageSize = 40

function flip<T>(values: T[], value: T) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

function deadline(date: Date, days: number) {
  const copy = new Date(date)
  copy.setDate(date.getDate() + days)
  return copy.getTime()
}

function datePreset(id: Preset): Dates {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const days = { today: 0, yesterday: -1, week: -6, month: -29 }[id]
  return { id, label: presets[id], range: [deadline(today, days), deadline(today, id === 'yesterday' ? 0 : 1)] }
}

function localDate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function mergeRanges(dates: Dates[]) {
  const ranges: Range[] = []
  const sorted = dates
    .map((date) => (date.id in presets ? datePreset(date.id as Preset).range : date.range))
    .sort((a, b) => a[0] - b[0])
  for (const [start, end] of sorted) {
    const last = ranges.at(-1)
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else ranges.push([start, end])
  }
  return ranges
}

function searchTokens(value: string) {
  return Array.from(
    new Set(
      value
        .trim()
        .split(/[\s,，]+/u)
        .filter(Boolean),
    ),
  ).sort((a, b) => b.length - a.length)
}

function summary(text: string, tokens: string[]) {
  if (!text) return null
  const matcher = tokens.length
    ? new RegExp(tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu')
    : undefined
  const offset = matcher ? text.search(matcher) : -1
  const start = Math.max(0, offset - 28)
  const end = Math.min(text.length, start + 154 + (tokens[0]?.length ?? 0))
  const segment = text.slice(start, end)
  if (!matcher) return segment + (end < text.length ? '…' : '')
  let index = 0
  const parts = []
  for (const match of segment.matchAll(matcher)) {
    parts.push(segment.slice(index, match.index), <mark key={match.index}>{match[0]}</mark>)
    index = match.index + match[0].length
  }
  return (
    <>
      {start > 0 && '…'}
      {parts}
      {segment.slice(index)}
      {end < text.length && '…'}
    </>
  )
}

function usePages(
  chat: Rooms,
  query: SearchQuery | undefined,
  start?: Results,
  addRecent?: (q: string) => void,
) {
  const { active, client } = chat
  const room = active?.id
  const [results, setResults] = useState(start)
  const current = useRef(results)
  const [fault, setFault] = useState<{ key: string; text: string; paging: boolean }>()
  const [retry, retrySearch] = useState(0)
  const [paging, setPaging] = useState(false)
  const moreRequest = useRef<AbortController | undefined>(undefined)
  const recent = useRef(addRecent)
  useLayoutEffect(() => {
    recent.current = addRecent
  }, [addRecent])

  useEffect(() => {
    setPaging(false)
    if (!room || !query || current.current?.key === query.key) return
    const controller = new AbortController()
    setFault(undefined)
    if (query.empty) {
      current.current = { key: query.key, messages: [] }
      setResults(current.current)
      return
    }
    const timer = setTimeout(
      async () => {
        try {
          const page = await client.history(room, query.params, controller.signal)
          if (controller.signal.aborted) return
          const messages = query.chronological ? page.messages.slice().reverse() : page.messages
          current.current = {
            key: query.key,
            messages,
            before: page.more ? messages.at(-1)?.id : undefined,
            beforeScore: page.nextScore,
          }
          setResults(current.current)
          if (query.record && query.params.q) recent.current?.(query.params.q)
        } catch (error) {
          if (!controller.signal.aborted) setFault({ key: query.key, text: errorText(error), paging: false })
        }
      },
      query.params.q ? 275 : 45,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [client, room, query, retry])

  useEffect(
    () => () => {
      moreRequest.current?.abort()
      moreRequest.current = undefined
    },
    [query],
  )

  const data = results?.key === query?.key ? results : undefined
  const problem = fault?.key === query?.key ? fault : undefined

  async function loadMore() {
    if (!room || !query || !data?.before || moreRequest.current) return
    const controller = new AbortController()
    moreRequest.current = controller
    setPaging(true)
    setFault(undefined)
    try {
      const page = await client.history(
        room,
        { ...query.params, before: data.before, beforeScore: data.beforeScore },
        controller.signal,
      )
      if (controller.signal.aborted) return
      const sorted = query.chronological ? page.messages.slice().reverse() : page.messages
      const seen = new Set(data.messages.map((m) => m.id))
      const messages = [...data.messages, ...sorted.filter((m) => !seen.has(m.id))]
      current.current = {
        key: query.key,
        messages,
        before: page.more ? sorted.at(-1)?.id : undefined,
        beforeScore: page.nextScore,
      }
      setResults(current.current)
    } catch (error) {
      if (!controller.signal.aborted) setFault({ key: query.key, text: errorText(error), paging: true })
    } finally {
      if (moreRequest.current === controller) {
        moreRequest.current = undefined
        setPaging(false)
      }
    }
  }

  return {
    data,
    results,
    problem,
    paging,
    searching: Boolean(query && !data && !problem),
    loadMore,
    retry: () => (problem?.paging ? void loadMore() : retrySearch((n) => n + 1)),
  }
}

type Listing = ReturnType<typeof usePages>

function ResultList({
  chat,
  listing,
  text,
  jump,
  showPhoto,
  empty,
}: Pick<SearchProps, 'chat' | 'jump' | 'showPhoto'> & {
  listing: Listing
  text: string
  empty: string
}) {
  const tokens = useMemo(() => searchTokens(text), [text])
  const groups: { date: string; messages: Message[] }[] = []
  const { client, profiles, recalled } = chat
  for (const message of listing.data?.messages ?? []) {
    if (message.recalled || recalled.has(message.id)) continue
    const date = new Date(message.createdAt).toDateString()
    const last = groups.at(-1)
    if (last?.date === date) last.messages.push(message)
    else groups.push({ date, messages: [message] })
  }
  return (
    <>
      {groups.map(({ messages }, index) => (
        <section className="search-group" key={messages[0].id} aria-labelledby={'search-day-' + index}>
          <h3 id={'search-day-' + index}>{day(messages[0].createdAt)}</h3>
          {messages.map((message) => {
            const user = profiles.get(message.user.id) || message.user
            return (
              <article className="search-result" key={message.id}>
                <button className="search-jump" onClick={() => jump(message)} title="定位到原消息">
                  <Avatar user={user} size={34} />
                  <span>
                    <b>{user.name}</b>
                    <time dateTime={new Date(message.createdAt).toISOString()}>{time(message.createdAt)}</time>
                    <span className="search-snippet" dir="auto">
                      {summary(excerpt(message) || message.replyTo?.text || '', tokens) || '回复'}
                    </span>
                  </span>
                </button>
                {(message.image || message.voice || message.officialSticker) && (
                  <div className="search-media">
                    {message.officialSticker && <BirdSticker id={message.officialSticker} />}
                    {message.image && (
                      <PhotoView message={message} client={client} open={() => showPhoto(message)} />
                    )}
                    {message.voice && <VoicePlayer message={message} client={client} />}
                  </div>
                )}
              </article>
            )
          })}
        </section>
      ))}
      {listing.problem ? (
        <div className="search-status" role="alert">
          <p>{listing.problem.text}</p>
          <button className="text-btn" onClick={listing.retry}>
            重试
          </button>
        </div>
      ) : listing.searching || listing.paging ? (
        <div className="search-status" role="status">
          <Spinner />
          <span>{listing.paging ? '正在加载更多' : '正在搜索'}</span>
        </div>
      ) : listing.data?.before ? (
        <button className="secondary search-more" onClick={() => void listing.loadMore()}>
          加载更多
        </button>
      ) : !groups.length ? (
        <Empty icon={<Search />} title={empty} />
      ) : null}
    </>
  )
}

function Choices<T extends string>({
  options,
  selected,
  toggle,
}: {
  options: Record<T, string>
  selected: T[]
  toggle: (value: T) => void
}) {
  return (
    <div className="search-choices">
      {(Object.keys(options) as T[]).map((value) => (
        <button key={value} type="button" aria-pressed={selected.includes(value)} onClick={() => toggle(value)}>
          {options[value]}
        </button>
      ))}
    </div>
  )
}

function SenderPicker({
  chat,
  selected,
  toggle,
}: {
  chat: Rooms
  selected: User[]
  toggle: (person: User) => void
}) {
  const [open, setOpen] = useState(false)
  const [q, find] = useState('')
  const [directory, setDirectory] = useState<Member[]>([])
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [fault, setFault] = useState('')
  const [retry, setRetry] = useState(0)
  const [after, setAfter] = useState<number>()
  const room = chat.active?.id
  useEffect(() => {
    if (!open || !room) return
    const controller = new AbortController()
    setBusy(true)
    setFault('')
    const timer = setTimeout(
      async () => {
        try {
          const page = await chat.client.members(room, q.trim(), after, controller.signal)
          if (controller.signal.aborted) return
          setDirectory((previous) =>
            after
              ? [...previous, ...page.filter((person) => !previous.some((shown) => shown.id === person.id))]
              : page,
          )
          setMore(page.length === memberPageSize)
        } catch (e) {
          if (!controller.signal.aborted) setFault(errorText(e))
        } finally {
          if (!controller.signal.aborted) setBusy(false)
        }
      },
      q ? 230 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [open, room, q, after, retry, chat.client, chat.revision])

  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        发送用户
        <ChevronDown size={15} />
      </summary>
      <SearchField
        placeholder="搜索昵称（含离线成员）"
        value={q}
        change={(value) => {
          find(value)
          setAfter(undefined)
          setMore(false)
          setDirectory([])
        }}
      />
      <div className="search-sender-list" aria-busy={busy}>
        {[chat.me, ...directory.filter((person) => person.id !== chat.me.id)].map((person) => (
          <button
            type="button"
            key={person.id}
            aria-pressed={selected.some((item) => item.id === person.id)}
            onClick={() => toggle(person)}
          >
            <Avatar user={person} size={25} />
            <span>{person.id === chat.me.id ? '自己' : person.name}</span>
            {'online' in person && person.online ? <small>在线</small> : null}
          </button>
        ))}
      </div>
      {fault ? (
        <div className="search-status" role="alert">
          <span>{fault}</span>
          <button className="text-btn" type="button" onClick={() => setRetry((n) => n + 1)}>
            重试
          </button>
        </div>
      ) : busy ? (
        <div className="search-status" role="status">
          <Spinner />
        </div>
      ) : more ? (
        <button className="text-btn" type="button" onClick={() => setAfter(directory.at(-1)?.id)}>
          更多成员
        </button>
      ) : q && !directory.length ? (
        <p className="hint">未找到匹配的成员</p>
      ) : null}
    </details>
  )
}

function FilterEditor({
  chat,
  criteria,
  change,
}: {
  chat: Rooms
  criteria: Criteria
  change: (value: Criteria) => void
}) {
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const toggleDate = (id: Preset) => {
    const dates = criteria.dates.some((date) => date.id === id)
      ? criteria.dates.filter((date) => date.id !== id)
      : [...criteria.dates, datePreset(id)]
    change({ ...criteria, dates })
  }
  function addRange() {
    const id = `${from}/${through}`
    if (criteria.dates.some((range) => range.id === id)) return
    const start = localDate(from)
    const range: Range = [start.getTime(), deadline(localDate(through), 1)]
    change({
      ...criteria,
      dates: [...criteria.dates, { id, label: from === through ? from : `${from} – ${through}`, range }],
    })
    setFrom('')
    setThrough('')
  }
  return (
    <div className="search-filters" id="search-filters">
      <details open>
        <summary>
          时间
          <ChevronDown size={15} />
        </summary>
        <Choices
          options={presets}
          selected={criteria.dates.flatMap((date) => (date.id in presets ? [date.id as Preset] : []))}
          toggle={toggleDate}
        />
        <div className="search-date-range">
          <label>
            开始日期
            <input
              type="date"
              max={through || undefined}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            结束日期
            <input
              type="date"
              min={from || undefined}
              value={through}
              onChange={(e) => setThrough(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="secondary"
            disabled={!from || !through || from > through}
            onClick={addRange}
          >
            <CalendarDays size={16} />
            添加区间
          </button>
        </div>
      </details>
      <details>
        <summary>
          消息类型
          <ChevronDown size={15} />
        </summary>
        <Choices
          options={kinds}
          selected={criteria.types}
          toggle={(kind) => change({ ...criteria, types: flip(criteria.types, kind) })}
        />
      </details>
      <SenderPicker
        chat={chat}
        selected={criteria.senders}
        toggle={(person) =>
          change({
            ...criteria,
            senders: criteria.senders.some((item) => item.id === person.id)
              ? criteria.senders.filter((item) => item.id !== person.id)
              : [...criteria.senders, person],
          })
        }
      />
      <details>
        <summary>
          关联关系
          <ChevronDown size={15} />
        </summary>
        <Choices
          options={relations}
          selected={criteria.relations}
          toggle={(relation) => change({ ...criteria, relations: flip(criteria.relations, relation) })}
        />
      </details>
      <details>
        <summary>
          收藏状态
          <ChevronDown size={15} />
        </summary>
        <Choices
          options={{ all: '全部消息', saved: '已收藏消息' }}
          selected={[criteria.saved ? 'saved' : 'all']}
          toggle={(value) => change({ ...criteria, saved: value === 'saved' })}
        />
      </details>
    </div>
  )
}

export function SearchPanel({ chat, close, jump, showPhoto }: SearchProps) {
  const { client, active, revision, profiles } = chat
  const advanced = client.imV2 === true
  const scope = [active?.id, active?.floor, revision, chat.localCutoff].join(':')
  const savedSearch = useRef(remembered.get(client)?.get(scope))
  const [criteria, change] = useState(() => savedSearch.current?.criteria ?? initial)
  const [editing, edit] = useState(() => savedSearch.current?.editing ?? false)
  const recentKey = client.key + 'recent-searches:' + active?.id
  const [recents, setRecents] = useState(() => cache.get<string[]>(recentKey, []))
  const viewport = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const top = useRef(savedSearch.current?.top ?? 0)
  const favoriteIds = criteria.saved ? chat.saved : undefined

  const query = useMemo<SearchQuery | undefined>(() => {
    const q = criteria.q.trim()
    const changed =
      criteria.types.length ||
      criteria.relations.length ||
      criteria.senders.length ||
      criteria.dates.length ||
      criteria.saved ||
      criteria.order !== 'newest'
    if (!q && (!advanced || !changed)) return
    if (!advanced) {
      return {
        key: JSON.stringify([active?.id, revision, q]),
        params: { q, limit: 30 },
        record: true,
        chronological: true,
      }
    }
    const filters = JSON.stringify({
      order: criteria.order,
      ranges: criteria.dates.length ? mergeRanges(criteria.dates) : undefined,
      types: criteria.types.length ? criteria.types : undefined,
      relations: criteria.relations.length ? criteria.relations : undefined,
      senders: criteria.senders.length ? criteria.senders.map((user) => user.id) : undefined,
      saved: favoriteIds,
    })
    return {
      key: JSON.stringify([active?.id, revision, q, filters]),
      params: { q, filters, limit: 30 },
      record: true,
      empty: favoriteIds?.length === 0,
    }
  }, [criteria, favoriteIds, active?.id, revision, advanced])

  function saveRecent(q: string) {
    setRecents((previous) => {
      const next = [q, ...previous.filter((text) => text !== q)].slice(0, 8)
      cache.set(recentKey, next)
      return next
    })
  }

  const listing = usePages(chat, query, savedSearch.current?.results, saveRecent)
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = top.current
  }, [])
  useLayoutEffect(() => {
    savedSearch.current = { criteria, results: listing.results, top: top.current, editing }
    return () => {
      if (savedSearch.current) {
        const map = remembered.get(client) ?? new Map<string, Remembered>()
        map.set(scope, { ...savedSearch.current, top: top.current })
        if (map.size > 5) map.delete(map.keys().next().value!)
        remembered.set(client, map)
      }
    }
  }, [client, criteria, editing, listing.results])

  function apply(value: Criteria) {
    if (!editing) {
      if (viewport.current) viewport.current.scrollTop = 0
      top.current = 0
    }
    change(value)
  }

  const chips = [
    ...criteria.dates.map((date) => ({
      key: date.id,
      label: date.label,
      remove: () => apply({ ...criteria, dates: criteria.dates.filter((item) => item.id !== date.id) }),
    })),
    ...criteria.types.map((kind) => ({
      key: kind,
      label: kinds[kind],
      remove: () => apply({ ...criteria, types: flip(criteria.types, kind) }),
    })),
    ...criteria.senders.map((user) => ({
      key: user.id,
      label: user.id === chat.me.id ? '自己' : (profiles.get(user.id)?.name ?? user.name),
      remove: () => apply({ ...criteria, senders: criteria.senders.filter((sender) => sender.id !== user.id) }),
    })),
    ...criteria.relations.map((relation) => ({
      key: relation,
      label: relations[relation],
      remove: () => apply({ ...criteria, relations: flip(criteria.relations, relation) }),
    })),
    ...(criteria.saved
      ? [{ key: 'saved', label: '已收藏消息', remove: () => apply({ ...criteria, saved: false }) }]
      : []),
  ]

  return (
    <Dialog className="search-panel" title="搜索消息" close={close}>
      <div className="search-controls">
        <div className="search-toolbar">
          <SearchField
            inputRef={input}
            auto
            value={criteria.q}
            placeholder="搜索当前会话"
            change={(q) => apply({ ...criteria, q })}
          />
          {advanced && (
            <button
              className="secondary search-filter-button"
              type="button"
              aria-expanded={editing}
              aria-controls={editing ? 'search-filters' : undefined}
              onClick={() => {
                edit(!editing)
                if (viewport.current && !editing) viewport.current.scrollTop = 0
              }}
            >
              <SlidersHorizontal size={17} />
              <span>筛选{chips.length ? ` ${chips.length}` : ''}</span>
            </button>
          )}
        </div>
        {advanced && chips.length > 0 && (
          <div className="search-chips" role="group" aria-label="已选筛选条件">
            {chips.map((chip) => (
              <button key={chip.key} type="button" aria-label={'移除 ' + chip.label} onClick={chip.remove}>
                {chip.label}
                <X size={13} />
              </button>
            ))}
          </div>
        )}
        {advanced && (query || editing) && (
          <div className="search-actions">
            <label>
              排序{' '}
              <select
                value={criteria.order}
                onChange={(e) => apply({ ...criteria, order: e.target.value as Order })}
              >
                {(Object.keys(orders) as Order[]).map((order) => (
                  <option key={order} value={order}>
                    {orders[order]}
                  </option>
                ))}
              </select>
            </label>
            {query && (
              <button
                className="text-btn"
                type="button"
                onClick={() => {
                  apply(initial)
                  input.current?.focus()
                }}
              >
                重置
              </button>
            )}
          </div>
        )}
      </div>
      <div
        className="panel-body search-content"
        ref={viewport}
        onScroll={(e) => {
          top.current = e.currentTarget.scrollTop
        }}
        aria-busy={listing.searching || listing.paging}
      >
        {advanced && editing && <FilterEditor chat={chat} criteria={criteria} change={apply} />}
        {query ? (
          <ResultList
            chat={chat}
            listing={listing}
            text={criteria.q}
            jump={jump}
            showPhoto={showPhoto}
            empty={advanced && criteria.saved && !favoriteIds?.length ? '还没有收藏' : '没有找到相关消息'}
          />
        ) : (
          (!advanced || !editing) &&
          (recents.length ? (
            <section className="search-recent" aria-label="最近搜索">
              <header>
                <h3>最近搜索</h3>
                <button
                  className="text-btn"
                  type="button"
                  onClick={() => {
                    cache.remove(recentKey)
                    setRecents([])
                  }}
                >
                  清除记录
                </button>
              </header>
              {recents.map((term) => (
                <button key={term} type="button" onClick={() => apply({ ...initial, q: term })}>
                  <Clock3 size={17} />
                  <span>{term}</span>
                </button>
              ))}
            </section>
          ) : (
            <Empty icon={<Search />} title="搜索当前会话">
              {advanced ? '输入关键词，或使用筛选查找消息。' : '输入关键词查找消息。'}
            </Empty>
          ))
        )}
      </div>
    </Dialog>
  )
}

export function RepliesPanel({ chat, target, close, jump, showPhoto }: SearchProps & { target: Message }) {
  const query = useMemo<SearchQuery>(
    () => ({
      key: JSON.stringify([target.roomId, target.id, chat.revision]),
      params: { repliesTo: target.id, limit: 30 },
      chronological: true,
    }),
    [target.id, target.roomId, chat.revision],
  )
  const listing = usePages(chat, query)
  return (
    <Dialog className="search-panel" title="消息回复" close={close}>
      <div className="panel-body search-content" aria-busy={listing.searching || listing.paging}>
        <ResultList
          chat={chat}
          listing={listing}
          text=""
          jump={jump}
          showPhoto={showPhoto}
          empty="还没有回复"
        />
      </div>
    </Dialog>
  )
}
