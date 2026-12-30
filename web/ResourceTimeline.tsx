import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getLocale, number, t } from './i18n'
import type { Message } from './model'

export type ResourceKind = 'image' | 'file' | 'link' | 'voice'
const dateHeight = 41
const gap = 8
const overscan = 470
type Row = {
  key: string
  top: number
  height: number
  title?: string
  count?: number
  partial?: boolean
  items?: Message[]
}

function dateTitle(time: number, locale: string, now: Date) {
  const date = new Date(time)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)
  const month = date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear()
  if (date.toDateString() === now.toDateString()) return { id: 'today', label: t('今天') }
  if (date.toDateString() === yesterday.toDateString()) return { id: 'yesterday', label: t('昨天') }
  if (date >= week || month) {
    const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric'
    return {
      id: date.toDateString(),
      label: date.toLocaleDateString(locale, { year, month: 'long', day: 'numeric', weekday: 'short' }),
    }
  }
  return {
    id: `${date.getFullYear()}-${date.getMonth()}`,
    label: date.toLocaleDateString(locale, { year: 'numeric', month: 'long' }),
  }
}

function compose(items: Message[], width: number, kind: ResourceKind, more: boolean, locale: string) {
  const now = new Date()
  const groups: { id: string; label: string; items: Message[] }[] = []
  const dates = new Map<string, ReturnType<typeof dateTitle>>()
  for (const item of items) {
    const stamp = new Date(item.createdAt).toDateString()
    let group = dates.get(stamp)
    if (!group) {
      group = dateTitle(item.createdAt, locale, now)
      dates.set(stamp, group)
    }
    const latest = groups[groups.length - 1]
    if (latest?.id === group.id) latest.items.push(item)
    else groups.push({ ...group, items: [item] })
  }

  const columns = kind === 'image' ? Math.max(2, Math.min(7, Math.floor((width + gap) / 85))) : 1
  const rowHeight =
    kind === 'image'
      ? Math.round((width - gap * (columns - 1)) / columns) + gap
      : kind === 'file'
        ? 111
        : kind === 'voice'
          ? 97
          : 87
  const rows: Row[] = [],
    sections: Row[] = []
  let top = 0
  for (const [index, group] of groups.entries()) {
    const header = {
      key: group.id,
      title: group.label,
      count: group.items.length,
      partial: more && index === groups.length - 1,
      top,
      height: dateHeight,
    }
    rows.push(header)
    sections.push(header)
    top += dateHeight
    for (let offset = 0; offset < group.items.length; offset += columns) {
      const page = group.items.slice(offset, offset + columns)
      rows.push({ key: `resource:${page[0].id}`, top, height: rowHeight, items: page })
      top += rowHeight
    }
  }
  return { rows, sections, columns, height: top }
}

function firstRow(rows: Row[], top: number) {
  let low = 0,
    high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (rows[mid].top + rows[mid].height < top) low = mid + 1
    else high = mid
  }
  return low
}

function Header({ row, sticky = false }: { row: Row; sticky?: boolean }) {
  return (
    <div className={`resource-date${sticky ? ' stuck' : ''}`} aria-hidden={sticky || undefined}>
      <h3>{row.title}</h3>
      <span>
        {number(row.count ?? 0)}
        {row.partial && '+'}
      </span>
    </div>
  )
}

export function ResourceTimeline({
  items,
  kind,
  more,
  footer,
  renderItem,
}: {
  items: Message[]
  kind: ResourceKind
  more: boolean
  footer: ReactNode
  renderItem: (item: Message) => ReactNode
}) {
  const area = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const frame = useRef(0)
  const [dimensions, setDimensions] = useState({ width: 342, height: 600 })
  const [top, setTop] = useState(0)
  const locale = getLocale()

  useLayoutEffect(() => {
    const size = () =>
      setDimensions({ width: measure.current?.clientWidth || 342, height: area.current?.clientHeight || 600 })
    size()
    const observer = new ResizeObserver(size)
    if (area.current) observer.observe(area.current)
    if (measure.current) observer.observe(measure.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  const layout = useMemo(
    () => compose(items, dimensions.width, kind, more, locale),
    [items, dimensions.width, kind, more, locale],
  )
  const start = firstRow(layout.rows, Math.max(0, top - overscan))
  const end = firstRow(layout.rows, top + dimensions.height + overscan) + 1
  let sticky: Row | undefined
  for (const row of layout.sections) {
    if (row.top + 3 >= top) break
    sticky = row
  }
  return (
    <div
      ref={area}
      className="resource-scroll"
      onScroll={(event) => {
        const value = event.currentTarget.scrollTop
        cancelAnimationFrame(frame.current)
        frame.current = requestAnimationFrame(() => setTop(value))
      }}
    >
      {sticky && (
        <div className="resource-sticky">
          <Header row={sticky} sticky />
        </div>
      )}
      <div className="resource-scroll-inset">
        <div ref={measure} className="resource-timeline" style={{ height: layout.height }}>
          {layout.rows.slice(start, end).map((row) => (
            <div className="resource-virtual-row" key={row.key} style={{ top: row.top, height: row.height }}>
              {row.items ? (
                <div
                  className={'resource-item-row ' + kind}
                  style={{ gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))` }}
                >
                  {row.items.map(renderItem)}
                </div>
              ) : (
                <Header row={row} />
              )}
            </div>
          ))}
        </div>
        {footer}
      </div>
    </div>
  )
}
