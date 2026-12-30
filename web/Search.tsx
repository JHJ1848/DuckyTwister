import { BirdSticker } from './Sticker'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Clock3, Search } from 'lucide-react'
import { cache, day, errorText, excerpt, time, type Message, type Query } from './model'
import type { Rooms } from './useRooms'
import { Avatar, Dialog, Empty, PhotoView, SearchField, Spinner } from './ui'
import { VoicePlayer } from './Voice'
import {
  FilterBar,
  FilterSummary,
  initial,
  mergeRanges,
  useMonthNavigation,
  type Criteria,
  type WindowData,
} from './Filters'

type Results = WindowData & { key: string }
type Remembered = { criteria: Criteria; results?: Results; top: number; browse: boolean }
type SearchProps = {
  chat: Rooms
  close: () => void
  jump: (m: Message) => void
  showPhoto: (m: Message) => void
}
type SearchQuery = { key: string; params: Query; chronological?: boolean; record?: boolean; empty?: boolean }
const remembered = new WeakMap<Rooms['client'], Map<string, Remembered>>()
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
            total: page.total,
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
        ...data,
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
    replace: (value: Results) => {
      current.current = value
      setResults(value)
      setFault(undefined)
    },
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
              <article className="search-result" data-message={message.id} key={message.id}>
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

export function SearchPanel({ chat, close, jump, showPhoto }: SearchProps) {
  const { client, active, revision } = chat
  const advanced = client.imV2 === true
  const scope = [active?.id, active?.floor, revision, chat.localCutoff].join(':')
  const savedSearch = useRef(remembered.get(client)?.get(scope))
  const [criteria, change] = useState(() => savedSearch.current?.criteria ?? initial)
  const [browse, setBrowse] = useState(() => savedSearch.current?.browse ?? false)
  const recentKey = client.key + 'recent-searches:' + active?.id
  const [recents, setRecents] = useState(() => cache.get<string[]>(recentKey, []))
  const viewport = useRef<HTMLDivElement>(null)
  const top = useRef(savedSearch.current?.top ?? 0)
  const favoriteIds = criteria.saved ? chat.saved : undefined

  const request = useMemo<(SearchQuery & { inactive?: boolean }) | undefined>(() => {
    const q = criteria.q.trim()
    const changed =
      criteria.types.length ||
      criteria.relations.length ||
      criteria.senders.length ||
      criteria.dates.length ||
      criteria.saved ||
      criteria.order !== 'newest'
    if (!q && !advanced) return
    if (!advanced) {
      return {
        key: JSON.stringify([active?.id, revision, q]),
        params: { q, limit: 30 },
        record: true,
        chronological: true,
      }
    }
    const filters = JSON.stringify({
      count: true,
      cutoff: chat.localCutoff,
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
      inactive: !q && !changed,
      empty: favoriteIds?.length === 0,
    }
  }, [criteria, favoriteIds, active?.id, revision, advanced, chat.localCutoff])
  const query = request?.inactive && !browse ? undefined : request

  function saveRecent(q: string) {
    setRecents((previous) => {
      const next = [q, ...previous.filter((text) => text !== q)].slice(0, 8)
      cache.set(recentKey, next)
      return next
    })
  }

  const listing = usePages(chat, query, savedSearch.current?.results, saveRecent)
  const navigation = useMonthNavigation(
    chat,
    request?.key ?? scope,
    request?.params,
    listing.data,
    (_, value) => {
      if (!request) return
      setBrowse(true)
      listing.replace({ ...value, key: request.key })
    },
  )
  useLayoutEffect(() => {
    const target = navigation.jumpTo
    if (target)
      viewport.current?.querySelector('[data-message="' + target.id + '"]')?.scrollIntoView({ block: 'start' })
  }, [navigation.jumpTo])
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = top.current
  }, [])
  useLayoutEffect(() => {
    savedSearch.current = { criteria, results: listing.results, top: top.current, browse }
    return () => {
      if (savedSearch.current) {
        const map = remembered.get(client) ?? new Map<string, Remembered>()
        map.set(scope, { ...savedSearch.current, top: top.current })
        if (map.size > 5) map.delete(map.keys().next().value!)
        remembered.set(client, map)
      }
    }
  }, [client, scope, criteria, browse, listing.results])

  function apply(value: Criteria) {
    if (viewport.current) viewport.current.scrollTop = 0
    top.current = 0
    setBrowse(false)
    change(value)
  }
  const controls = { chat, value: criteria, apply }
  const removed =
    listing.data?.messages.filter((item) => item.recalled || chat.recalled.has(item.id)).length ?? 0
  const shown = listing.data && {
    ...listing.data,
    total:
      listing.data.total === undefined && listing.data.before
        ? undefined
        : Math.max(0, (listing.data.total ?? listing.data.messages.length) - removed),
  }
  return (
    <Dialog className="search-panel" title="搜索消息" close={close}>
      <div className="search-controls">
        <div className="search-toolbar">
          {advanced ? (
            <FilterBar
              {...controls}
              disabled={listing.searching || listing.paging || navigation.busy}
              locate={navigation.locate}
            />
          ) : (
            <SearchField
              auto
              value={criteria.q}
              placeholder="搜索当前会话"
              change={(q) => apply({ ...criteria, q })}
            />
          )}
        </div>
        {advanced && (
          <FilterSummary
            {...controls}
            data={shown}
            navigation={navigation}
            loading={listing.searching || listing.paging}
          />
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
        {query ? (
          <ResultList
            chat={chat}
            listing={{ ...listing, paging: listing.paging || navigation.busy }}
            text={criteria.q}
            jump={jump}
            showPhoto={showPhoto}
            empty={advanced && criteria.saved && !favoriteIds?.length ? '还没有收藏' : '没有找到相关消息'}
          />
        ) : recents.length ? (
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
