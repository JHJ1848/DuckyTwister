import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronDown, SlidersHorizontal, X } from 'lucide-react'
import { errorText, type User, type Member, type Page, type Query, type Message } from './model'
import type { Rooms } from './useRooms'
import { Avatar, Dialog, SearchField, Spinner } from './ui'
import { number, t } from './i18n'
import type { ResourceKind } from './ResourceTimeline'
import './search.css'
import './filters.css'

const fileGroups = [
  { label: '文档', extensions: ['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'odt', 'ppt', 'pptx'] },
  { label: '表格', extensions: ['xlsx', 'xls', 'ods', 'csv', 'tsv'] },
  { label: '压缩包', extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'] },
  { label: '音视频文件', extensions: ['mp3', 'wav', 'm4a', 'ogg', 'mp4', 'mov', 'avi', 'mkv'] },
] as const
const kinds = {
  text: '文字',
  image: '图片',
  file: '文件',
  voice: '语音',
  link: '链接',
  reply: '引用',
  mention: '@ 消息',
}
const relations = { mentionsMe: '@ 我的', iMentioned: '我 @ 的', repliesToMe: '回复我的', iReplied: '我回复的' }
const orders = { newest: '最新优先', oldest: '最早优先', relevance: '相关度优先' }
const presets = { today: '今天', yesterday: '昨天', week: '最近 7 天', month: '最近 30 天' }
type Kind = keyof typeof kinds
type Relation = keyof typeof relations
type Order = keyof typeof orders
type Preset = keyof typeof presets
export type Range = [number, number]
type Dates = { id: string; label: string; range: Range }
export type Criteria = {
  formats: number[]
  extension: string
  q: string
  dates: Dates[]
  types: Kind[]
  senders: User[]
  relations: Relation[]
  saved: boolean
  order: Order
}
export const initial: Criteria = {
  formats: [],
  extension: '',
  q: '',
  dates: [],
  types: [],
  senders: [],
  relations: [],
  saved: false,
  order: 'newest',
}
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

export function mergeRanges(dates: Dates[]) {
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

export function fileExtensions(filters: Criteria) {
  const typed = filters.extension.trim().replace(/^\./, '').toLowerCase()
  return [
    ...new Set([
      ...filters.formats.flatMap((i) => fileGroups[i].extensions),
      ...(/^[a-z0-9]{1,12}$/.test(typed) ? [typed] : []),
    ]),
  ]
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
          {t(options[value])}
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
  const [open, setOpen] = useState(true)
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
    <details open onToggle={(e) => setOpen(e.currentTarget.open)}>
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
            <span>{person.id === chat.me.id ? t('自己') : person.name + ' #' + person.id}</span>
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

export type WindowData = {
  messages: Message[]
  total?: number
  after?: number
  afterScore?: number
  before?: number
  beforeScore?: number
}

// Both views use the same seek/previous cursor protocol. Seeking does not mutate the applied filters.
export function useMonthNavigation(
  chat: Rooms,
  key: string,
  params: Query | undefined,
  data: WindowData | undefined,
  set: (page: Page, window: WindowData) => void,
) {
  const request = useRef<AbortController | undefined>(undefined)
  const [busy, wait] = useState(false)
  const [jumpTo, jump] = useState<{ id: number }>()
  const [failure, fail] = useState<{ text: string; seek?: Range }>()
  useLayoutEffect(() => {
    wait(false)
    fail(undefined)
    jump(undefined)
    return () => request.current?.abort()
  }, [key, chat.client])
  async function load(seek?: Range) {
    if (!params?.filters || !chat.active || (!seek && !data?.after)) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    wait(true)
    fail(undefined)
    try {
      const page = await chat.client.history(
        chat.active.id,
        {
          ...params,
          filters: JSON.stringify({ ...JSON.parse(params.filters), seek }),
          ...(!seek && { after: data!.after, beforeScore: data!.afterScore }),
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      const first = page.messages[0]
      if (seek && (!first || first.createdAt < seek[0] || first.createdAt >= seek[1])) {
        fail({ text: t('该月没有匹配结果'), seek })
        return
      }
      const current = seek
        ? {
            messages: page.messages,
            total: page.total,
            before: page.more ? page.messages.at(-1)?.id : undefined,
            beforeScore: page.nextScore,
          }
        : { ...data!, messages: [...page.messages, ...data!.messages] }
      set(page, { ...current, after: page.moreAfter ? first?.id : undefined, afterScore: page.previousScore })
      if (first) jump({ id: first.id })
    } catch (e) {
      if (!controller.signal.aborted) fail({ text: errorText(e), seek })
    } finally {
      if (!controller.signal.aborted) wait(false)
    }
  }
  return { jumpTo, locate: load, busy, failure }
}

type FilterProps = { chat: Rooms; value: Criteria; apply: (value: Criteria) => void; resource?: ResourceKind }
function chips({ chat, value, apply }: FilterProps) {
  const items: { label: string; remove: () => void }[] = []
  for (const date of value.dates)
    items.push({ label: t(date.label), remove: () => apply({ ...value, dates: flip(value.dates, date) }) })
  for (const kind of value.types)
    items.push({
      label: t(kinds[kind]),
      remove: () =>
        apply({
          ...value,
          types: flip(value.types, kind),
          ...(kind === 'file' && { formats: [], extension: '' }),
        }),
    })
  for (const user of value.senders)
    items.push({
      label:
        user.id === chat.me.id ? t('自己') : (chat.profiles.get(user.id)?.name ?? user.name) + ' #' + user.id,
      remove: () => apply({ ...value, senders: flip(value.senders, user) }),
    })
  for (const rel of value.relations)
    items.push({
      label: t(relations[rel]),
      remove: () => apply({ ...value, relations: flip(value.relations, rel) }),
    })
  if (value.saved) items.push({ label: t('已收藏消息'), remove: () => apply({ ...value, saved: false }) })
  if (value.order !== 'newest')
    items.push({ label: t(orders[value.order]), remove: () => apply({ ...value, order: 'newest' }) })
  for (const id of value.formats)
    items.push({
      label: t(fileGroups[id].label),
      remove: () => apply({ ...value, formats: flip(value.formats, id) }),
    })
  if (value.extension) items.push({ label: value.extension, remove: () => apply({ ...value, extension: '' }) })
  return items
}
function Tags({ items }: { items: ReturnType<typeof chips> }) {
  if (!items.length) return null
  return (
    <div className="search-chips" role="group" aria-label="已选筛选条件">
      {items.map(({ label, remove }, i) => (
        <button key={label + i} type="button" aria-label={t('移除 ') + label} onClick={remove}>
          {label}
          <X size={13} />
        </button>
      ))}
    </div>
  )
}
export function FilterSummary(
  props: FilterProps & {
    navigation: ReturnType<typeof useMonthNavigation>
    data?: WindowData
    loading?: boolean
  },
) {
  const { navigation: nav, data, loading } = props
  const items = chips(props)
  if (!items.length && !data && !nav.failure && !nav.busy) return null
  const total = data?.total ?? (data && !data.before && !data.after ? data.messages.length : undefined)
  return (
    <div className="filter-summary">
      <Tags items={items} />
      {items.length > 0 && (
        <button
          type="button"
          className="text-btn"
          onClick={() => props.apply({ ...initial, q: props.value.q })}
        >
          清空
        </button>
      )}
      {nav.busy ? (
        <Spinner />
      ) : nav.failure ? (
        <span role="alert">
          {nav.failure.text}{' '}
          <button type="button" className="text-btn" onClick={() => void nav.locate(nav.failure!.seek)}>
            重试
          </button>
        </span>
      ) : data?.after ? (
        <button type="button" className="text-btn" disabled={loading} onClick={() => void nav.locate()}>
          上一页
        </button>
      ) : null}
      {total !== undefined && (
        <output>
          {t('结果')} · {number(total)}
        </output>
      )}
    </div>
  )
}
export function FilterBar(props: FilterProps & { disabled?: boolean; locate: (range: Range) => void }) {
  const { chat, value, apply, resource, locate, disabled } = props
  const [draft, edit] = useState<Criteria>()
  const [reset, resetInputs] = useState(0)
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const clearDates = () => {
    setFrom('')
    setThrough('')
  }
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const count = chips(props).length
  const opened = !!draft
  useLayoutEffect(() => {
    if (!opened) return
    const dialog = panel.current?.closest('dialog')
    if (!dialog) return
    function position() {
      const rect = trigger.current?.getBoundingClientRect()
      if (!rect || !dialog) return
      dialog.style.setProperty('--filter-top', Math.min(rect.bottom + 6, window.innerHeight * 0.35) + 'px')
      dialog.style.setProperty('--filter-right', Math.max(10, window.innerWidth - rect.right) + 'px')
    }
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [opened])
  const incomplete = (from || through) && (!from || !through || from > through)
  const invalid = draft?.extension && !/^\.?[a-z0-9]{1,12}$/i.test(draft.extension.trim())
  return (
    <>
      <SearchField
        auto={!resource}
        value={value.q}
        placeholder={resource ? t('搜索资源') : t('搜索当前会话')}
        change={(q) => apply({ ...value, q })}
      />
      <button
        ref={trigger}
        className="secondary search-filter-button"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={opened}
        onClick={() => {
          clearDates()
          edit(value)
        }}
      >
        <SlidersHorizontal size={16} />
        <span>
          {t('筛选')}
          {count ? ' · ' + number(count) : ''}
        </span>
      </button>
      {draft && (
        <Dialog title={t('筛选')} className="filter-dialog" close={() => edit(undefined)}>
          <div className="search-filters" ref={panel}>
            <Tags items={chips({ ...props, value: draft, apply: edit })} />
            <FilterEditor
              key={reset}
              dates={{ from, through, setFrom, setThrough }}
              resource={resource}
              chat={chat}
              criteria={draft}
              change={edit}
              locate={(range) => {
                edit(undefined)
                locate(range)
              }}
              disabled={disabled}
            />
          </div>
          <footer>
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                edit({ ...initial, q: value.q })
                clearDates()
                resetInputs((n) => n + 1)
              }}
            >
              重置
            </button>
            <button type="button" className="secondary" onClick={() => edit(undefined)}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={!!invalid || !!incomplete}
              onClick={() => {
                apply({
                  ...draft,
                  dates: withRange(draft.dates, from, through),
                  extension: draft.extension.trim(),
                })
                edit(undefined)
              }}
            >
              应用筛选
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}

function withRange(dates: Dates[], from: string, through: string): Dates[] {
  const id = from + '/' + through
  if (!from || !through || from > through || dates.some((date) => date.id === id)) return dates
  return [
    ...dates,
    {
      id,
      label: from === through ? from : from + ' – ' + through,
      range: [localDate(from).getTime(), deadline(localDate(through), 1)],
    },
  ]
}

function FilterEditor({
  dates: { from, through, setFrom, setThrough },
  chat,
  criteria,
  change,
  resource,
  locate,
  disabled,
}: {
  chat: Rooms
  dates: {
    from: string
    through: string
    setFrom: (value: string) => void
    setThrough: (value: string) => void
  }
  criteria: Criteria
  change: (value: Criteria) => void
  resource?: ResourceKind
  locate: (range: Range) => void
  disabled?: boolean
}) {
  const today = new Date()
  const [year, setYear] = useState(today.getFullYear())
  const [month, setMonth] = useState(today.getMonth())
  const monthId = year + '-' + String(month + 1).padStart(2, '0')
  const monthRange: Range = [new Date(year, month, 1).getTime(), new Date(year, month + 1, 1).getTime()]
  const toggleDate = (date: Dates) => {
    const dates = criteria.dates.some((item) => item.id === date.id)
      ? criteria.dates.filter((item) => item.id !== date.id)
      : [...criteria.dates, date]
    change({ ...criteria, dates })
  }
  function addRange() {
    change({ ...criteria, dates: withRange(criteria.dates, from, through) })
    setFrom('')
    setThrough('')
  }
  const options = Object.fromEntries(
    Object.entries(kinds).filter(
      ([key]) =>
        (!resource || ['image', 'file', 'voice', 'link'].includes(key)) && (key !== 'file' || chat.client.imV4),
    ),
  )
  const selected = criteria.types.length ? criteria.types : resource ? [resource] : []
  return (
    <>
      <details open>
        <summary>
          时间
          <ChevronDown size={15} />
        </summary>
        <Choices
          options={presets}
          selected={criteria.dates.flatMap((date) => (date.id in presets ? [date.id as Preset] : []))}
          toggle={(id) => toggleDate(datePreset(id))}
        />
        <div className="filter-month">
          <select aria-label={t('年份')} value={year} onChange={(e) => setYear(+e.target.value)}>
            {Array.from({ length: today.getFullYear() - 1969 }, (_, i) => today.getFullYear() - i).map((y) => (
              <option value={y} key={y}>
                {y}
              </option>
            ))}
          </select>
          <select aria-label={t('月份')} value={month} onChange={(e) => setMonth(+e.target.value)}>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i} value={i}>
                {String(i + 1).padStart(2, '0')}
              </option>
            ))}
          </select>
          <button type="button" className="text-btn" disabled={disabled} onClick={() => locate(monthRange)}>
            跳到该月
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={() => {
              setFrom('')
              setThrough('')
              change({ ...criteria, dates: [{ id: monthId, label: monthId, range: monthRange }] })
            }}
          >
            仅看该月
          </button>
        </div>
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
      <details open>
        <summary>
          消息类型
          <ChevronDown size={15} />
        </summary>
        <Choices<string>
          options={options}
          selected={selected}
          toggle={(id) => {
            const types = flip(selected, id as Kind)
            change({ ...criteria, types, ...(!types.includes('file') && { formats: [], extension: '' }) })
          }}
        />
        {resource && selected.includes('file') && (
          <div className="resource-format">
            <div>
              {fileGroups.map((item, i) => (
                <button
                  type="button"
                  key={i}
                  aria-pressed={criteria.formats.includes(i)}
                  onClick={() => change({ ...criteria, formats: flip(criteria.formats, i) })}
                >
                  {t(item.label)}
                </button>
              ))}
            </div>
            <label>
              文件扩展名
              <input
                maxLength={13}
                placeholder=".ext"
                pattern="\.?[a-zA-Z0-9]{1,12}"
                value={criteria.extension}
                onChange={(e) => change({ ...criteria, extension: e.target.value })}
              />
            </label>
          </div>
        )}
      </details>
      <SenderPicker
        chat={chat}
        selected={criteria.senders}
        toggle={(person) =>
          change({
            ...criteria,
            senders: criteria.senders.some((u) => u.id === person.id)
              ? criteria.senders.filter((u) => u.id !== person.id)
              : [...criteria.senders, person],
          })
        }
      />
      {!resource && (
        <>
          <details>
            <summary>
              关联关系
              <ChevronDown size={15} />
            </summary>
            <Choices
              options={relations}
              selected={criteria.relations}
              toggle={(id) => change({ ...criteria, relations: flip(criteria.relations, id) })}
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
              toggle={(id) => change({ ...criteria, saved: id === 'saved' })}
            />
          </details>
          <div className="search-actions">
            <label>
              排序
              <select
                value={criteria.order}
                onChange={(e) => change({ ...criteria, order: e.target.value as Order })}
              >
                {(Object.keys(orders) as Order[]).map((id) => (
                  <option value={id} key={id}>
                    {t(orders[id])}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}
    </>
  )
}
