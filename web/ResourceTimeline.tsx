import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
  widths?: number[]
}

export type ResourceTimelineContext = {
  settled: boolean
  imageSize: (id: number, width: number, height: number) => void
}

const scrollPositions = new Map<string, number>()

function rememberScroll(key: string, value: number) {
  scrollPositions.delete(key)
  scrollPositions.set(key, value)
  if (scrollPositions.size > 32) scrollPositions.delete(scrollPositions.keys().next().value!)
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

function compose(
  items: Message[],
  width: number,
  kind: ResourceKind,
  more: boolean,
  locale: string,
  imageSizes: Map<number, [number, number]>,
) {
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

  const columns = 1
  const imageHeight = Math.max(86, Math.min(145, Math.round(width / 5.3)))
  const rowHeight = kind === 'file' ? 111 : kind === 'voice' ? 97 : 87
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
    if (kind === 'image') {
      let page: Message[] = []
      let widths: number[] = []
      let occupied = 0
      const flush = () => {
        if (!page.length) return
        rows.push({ key: `resource:${page[0].id}`, top, height: imageHeight + gap, items: page, widths })
        top += imageHeight + gap
        page = []
        widths = []
        occupied = 0
      }
      for (const item of group.items) {
        const cached = imageSizes.get(item.id)
        const imageWidth = item.image?.width || cached?.[0] || 1
        const imageHeightValue = item.image?.height || cached?.[1] || 1
        const ratio = Math.max(0.28, Math.min(3, imageWidth / imageHeightValue))
        const tileWidth = Math.min(width, ratio * imageHeight)
        const needed = tileWidth + (page.length ? gap : 0)
        if (page.length && occupied + needed > width) flush()
        page.push(item)
        widths.push(tileWidth)
        occupied += tileWidth + (page.length > 1 ? gap : 0)
      }
      flush()
    } else {
      for (let offset = 0; offset < group.items.length; offset += columns) {
        const page = group.items.slice(offset, offset + columns)
        rows.push({ key: `resource:${page[0].id}`, top, height: rowHeight, items: page })
        top += rowHeight
      }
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
  scrollKey,
  jumpTo,
}: {
  items: Message[]
  kind: ResourceKind
  more: boolean
  footer: ReactNode
  renderItem: (item: Message, context: ResourceTimelineContext) => ReactNode
  scrollKey?: string
  jumpTo?: { id: number }
}) {
  const area = useRef<HTMLDivElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const frame = useRef(0)
  const settleTimer = useRef<number | undefined>(undefined)
  const lastScrollKey = useRef<string | undefined>(undefined)
  const lastJump = useRef<number | undefined>(undefined)
  const imageSizes = useRef(new Map<number, [number, number]>())
  const [dimensions, setDimensions] = useState({ width: 342, height: 600 })
  const [top, setTop] = useState(0)
  const [settled, setSettled] = useState(true)
  const [imageSizeVersion, setImageSizeVersion] = useState(0)
  const locale = getLocale()

  const imageSize = useCallback((id: number, width: number, height: number) => {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return
    if (imageSizes.current.has(id)) return
    imageSizes.current.set(id, [width, height])
    setImageSizeVersion((version) => version + 1)
  }, [])
  const renderContext = useMemo(() => ({ settled, imageSize }), [settled, imageSize])

  useLayoutEffect(() => {
    const size = () =>
      setDimensions({ width: measure.current?.clientWidth || 342, height: area.current?.clientHeight || 600 })
    size()
    const observer = new ResizeObserver(size)
    if (area.current) observer.observe(area.current)
    if (measure.current) observer.observe(measure.current)
    return () => observer.disconnect()
  }, [])
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      clearTimeout(settleTimer.current)
    },
    [],
  )

  const layout = useMemo(
    () => compose(items, dimensions.width, kind, more, locale, imageSizes.current),
    [items, dimensions.width, kind, more, locale, imageSizeVersion],
  )
  useEffect(() => {
    const el = area.current
    if (!el) return
    let frameId = 0
    let attempts = 0
    const restore = () => {
      if (el.clientHeight === 0 && attempts++ < 24) {
        frameId = requestAnimationFrame(restore)
        return
      }
      if (
        jumpTo?.id !== undefined &&
        (jumpTo.id !== lastJump.current || scrollKey !== lastScrollKey.current)
      ) {
        const row = layout.rows.find((candidate) => candidate.items?.some((item) => item.id === jumpTo.id))
        if (row) {
          lastJump.current = jumpTo.id
          lastScrollKey.current = scrollKey
          el.scrollTop = row.top
          setTop(row.top)
          if (scrollKey) rememberScroll(scrollKey, row.top)
        }
        return
      }
      if (scrollKey !== lastScrollKey.current) {
        const restored = scrollKey ? (scrollPositions.get(scrollKey) ?? 0) : 0
        if (items.length === 0 && restored > 0) return
        lastScrollKey.current = scrollKey
        el.scrollTop = restored
        setTop(restored)
      }
    }
    frameId = requestAnimationFrame(restore)
    return () => cancelAnimationFrame(frameId)
  }, [items.length, jumpTo?.id, layout.rows, scrollKey])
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
        if (scrollKey) rememberScroll(scrollKey, value)
        setSettled(false)
        clearTimeout(settleTimer.current)
        settleTimer.current = window.setTimeout(() => setSettled(true), 190)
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
                  style={{
                    gridTemplateColumns: row.widths
                      ? row.widths.map((value) => `${value}px`).join(' ')
                      : `repeat(${layout.columns}, minmax(0, 1fr))`,
                  }}
                >
                  {row.items.map((item) => renderItem(item, renderContext))}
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
