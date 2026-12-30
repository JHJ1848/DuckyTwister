import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Apple,
  ArrowLeft,
  ArrowRight,
  Bird,
  Check,
  Clock3,
  Dumbbell,
  Heart,
  Hand,
  GripHorizontal,
  Undo2,
  Lightbulb,
  PartyPopper,
  PawPrint,
  Pencil,
  Pin,
  PinOff,
  Plane,
  Plus,
  Search,
  Settings2,
  Smile,
  Sticker as StickerIcon,
  Trash2,
  X,
} from 'lucide-react'
import { egg, useSortHandle } from './MediaReorder'
import type { Rooms } from './useRooms'
import { cache, errorText, type Sticker, type StickerChange, type Incoming } from './model'
import { BirdArt, birdIds, birdName, StickerThumb } from './Sticker'
import { useBackground } from './visibility'
import { useLocale } from './i18n'
import { IconButton } from './ui'

type Entry = [string, string, number, string]
type Section = 'recent' | 'emoji' | 'bird' | 'mine'
const words = import.meta.glob<Entry[]>(['./emoji/*.json', '!./emoji/birds.json'], { import: 'default' })
const categories = [Smile, Hand, PawPrint, Apple, Dumbbell, Plane, Lightbulb, Heart, PartyPopper]
const sections = ['recent', 'emoji', 'bird', 'mine'] as const
type Props = {
  initialMine?: boolean
  chat: Rooms
  insert: (emoji: string) => void
  send: (item: Sticker | string) => boolean
}

function normalize(text: string) {
  return text.normalize('NFKC').trim().toLowerCase()
}

export function StickerPanel({ chat, insert, send, initialMine }: Props) {
  const { client, notice, listeners } = chat
  const locale = useLocale()
  const hidden = useBackground()
  const key = client.key + 'recentEmoji'
  const [recent, updateRecent] = useState<string[]>(() => {
    const entries = cache.get<unknown>(key, [])
    return Array.isArray(entries) ? entries.filter((x) => typeof x === 'string').slice(0, 36) : []
  })
  // Freeze the visible MRU grid. Commit ordering on the next open.
  const latest = useRef(recent)
  const [section, setSection] = useState<Section>(() => {
    if (initialMine) return 'mine'
    const choice = cache.get<Section>(client.key + 'emojiTab', 'emoji')
    return sections.includes(choice) ? choice : 'emoji'
  })
  const [category, group] = useState(0)
  const [data, setData] = useState<Entry[]>([])
  const [library, store] = useState<Sticker[]>([])
  const [query, search] = useState('')
  const [limit, extend] = useState(64)
  const [error, fail] = useState('')
  const [busy, working] = useState(false)
  const [selected, select] = useState<number[]>([])
  const [managing, manage] = useState(false)
  const [editing, edit] = useState<Sticker>()
  const [removing, remove] = useState(false)
  const [orderUndo, setOrderUndo] = useState<{ before: number[]; after: number[] }>()
  useEffect(() => {
    if (!orderUndo) return
    const timer = setTimeout(() => setOrderUndo(undefined), 5000)
    return () => clearTimeout(timer)
  }, [orderUndo])
  const [reload, retry] = useState(0)
  const [dragOver, highlight] = useState(false)
  const [pending, loading] = useState(false)
  const uploading = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const sequence = useRef(0)
  const q = normalize(query)
  const canUse = !!client.imV3
  const needsMine = section === 'mine' || (section === 'recent' && recent.some((v) => v.startsWith('s:')))
  const needsEmoji = section === 'emoji' || section === 'recent'
  const names = [
    '笑脸与情绪',
    '人物与手势',
    '动物与自然',
    '食物与饮料',
    '活动与运动',
    '旅行与交通',
    '物品与工具',
    '爱心与符号',
    '节日与庆祝',
  ]
  const tabs = [
    { id: 'recent', icon: Clock3, name: '最近使用' },
    { id: 'emoji', icon: Smile, name: '系统表情' },
    { id: 'bird', icon: Bird, name: '官方贴纸' },
    { id: 'mine', icon: StickerIcon, name: '我的表情' },
  ] as const
  useEffect(() => {
    if (!needsEmoji) return
    let live = true
    void words['./emoji/' + locale + '.json']()
      .then((list) => {
        if (live) setData(list)
      })
      .catch(() => {
        if (live) fail('表情加载失败')
      })
    return () => {
      live = false
    }
  }, [locale, needsEmoji, reload])
  useEffect(() => {
    if (hidden || !needsMine || !canUse) return
    let timer = 0
    const refresh = () => {
      const seq = ++sequence.current
      loading(true)
      client
        .stickers()
        .then((rows) => {
          if (seq !== sequence.current) return
          store(rows)
          select((old) => old.filter((id) => rows.some((item) => item.id === id)))
          edit((old) => (old && rows.some((item) => item.id === old.id) ? old : undefined))
        })
        .catch((e) => {
          if (seq === sequence.current) fail(errorText(e))
        })
        .finally(() => {
          if (seq === sequence.current) loading(false)
        })
    }
    const event = (e: Incoming) => {
      if (e.type !== 'stickers' && e.type !== 'ready') return
      clearTimeout(timer)
      timer = window.setTimeout(refresh, 120)
    }
    listeners.current.add(event)
    refresh()
    return () => {
      listeners.current.delete(event)
      clearTimeout(timer)
      ++sequence.current
    }
  }, [canUse, needsMine, client, listeners, reload, hidden])
  useEffect(() => {
    extend(64)
    grid.current?.scrollTo({ top: 0 })
  }, [section, category, query, editing])
  function switchTo(tab: Section) {
    if (tab === 'recent' && section !== tab) updateRecent(latest.current)
    setSection(tab)
    cache.set(client.key + 'emojiTab', tab)
    search('')
    select([])
    manage(false)
    edit(undefined)
    remove(false)
    fail('')
  }
  function remember(token: string) {
    latest.current = [token, ...latest.current.filter((x) => x !== token)].slice(0, 36)
    cache.set(key, latest.current)
  }
  async function upload(files: File[], dropped = false) {
    if (!canUse) return notice('当前服务暂不支持贴纸')
    if (uploading.current || busy) return
    switchTo('mine')
    uploading.current = true
    working(true)
    try {
      let duplicates = 0
      for (const file of files) {
        if (file.size > 4194304) throw new Error('表情不能超过 4 MiB')
        const name = Array.from(file.name.replace(/\.[^.]*$/, '').trim())
          .slice(0, 32)
          .join('')
        const result = await client.addSticker(file, name || undefined)
        if (result.duplicate) duplicates++
        store((old) =>
          [result.sticker, ...old.filter((item) => item.id !== result.sticker.id)].sort(
            (a, b) => Number(b.pinned) - Number(a.pinned),
          ),
        )
      }
      if (dropped && duplicates < files.length) egg('feather')
      notice(duplicates === files.length ? '已在我的表情中' : '已添加到我的表情')
    } catch (e) {
      fail(errorText(e))
    } finally {
      uploading.current = false
      working(false)
      retry((v) => v + 1)
    }
  }
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      const files = Array.from(e.clipboardData?.files || []).filter((file) => file.type.startsWith('image/'))
      if (!files.length) return
      e.preventDefault()
      void upload(files)
    }
    document.addEventListener('paste', paste, true)
    return () => document.removeEventListener('paste', paste, true)
  })
  async function collect(id: number) {
    if (!Number.isSafeInteger(id) || id <= 0 || busy || !canUse || !chat.active) return
    working(true)
    try {
      const page = await client.history(chat.active.id, { ids: String(id) })
      const item = page.messages.find((x) => x.id === id && x.roomId === chat.active?.id)
      if (!item?.image || item.recalled) return notice('只能添加仍可查看的图片')
      const { duplicate } = await client.addSticker(id)
      if (!duplicate) egg('feather')
      notice(duplicate ? '已在我的表情中' : '已添加到我的表情')
      switchTo('mine')
      retry((v) => v + 1)
    } catch (e) {
      fail(errorText(e))
    } finally {
      working(false)
    }
  }
  async function save(changes: StickerChange, undoing = false) {
    if (busy) return
    working(true)
    fail('')
    try {
      const before = library.map((row) => row.id)
      const expected = undoing ? orderUndo?.after : before
      if (changes.order) {
        if (!expected || before.join() !== expected.join()) throw new Error('表情顺序已变化，请刷新后重试')
        if (client.imV5) changes.expectedOrder = expected
        else if ((await client.stickers()).map((row) => row.id).join() !== expected.join())
          throw new Error('表情顺序已变化，请刷新后重试')
      }
      const rows = await client.editStickers(changes)
      setOrderUndo(changes.order && !undoing ? { before, after: rows.map((row) => row.id) } : undefined)
      ++sequence.current
      loading(false)
      store(rows)
      if (changes.remove) {
        const entries = latest.current.filter((x) => !changes.remove!.some((id) => x === 's:' + id))
        latest.current = entries
        cache.set(key, entries)
        updateRecent(entries)
      }
      edit(undefined)
      remove(false)
      select([])
    } catch (e) {
      if (changes.order) {
        setOrderUndo(undefined)
        retry((v) => v + 1)
      }
      fail(errorText(e))
    } finally {
      working(false)
    }
  }
  function reorder(from: number, to: number) {
    if (from === to || busy) return
    const ids = library.map((item) => item.id)
    const a = ids.indexOf(from),
      b = ids.indexOf(to)
    if (a < 0 || b < 0) return
    if (library[a].pinned !== library[b].pinned) return notice('请在同一置顶分组内排序')
    ids.splice(a, 1)
    ids.splice(b, 0, from)
    void save({ order: ids })
  }
  const matches = useMemo(
    () =>
      data.filter(([icon, label, idx, tags]) =>
        q ? normalize(icon + label + ' ' + tags).includes(q) : idx === category,
      ),
    [data, q, category],
  )
  const personal = library.filter(
    (item) => !q || normalize(item.name + ' ' + item.keywords.join(' ')).includes(q),
  )
  const sortable = section === 'mine' && managing && !q && !busy && !editing && !removing
  const dragHandle = useSortHandle(
    sortable ? library.map((row) => row.id + ':' + Number(row.pinned)).join() : '',
    true,
    (from, to) => {
      if (sortable && typeof to === 'number' && library[from] && library[to])
        reorder(library[from].id, library[to].id)
    },
    (from, to) => !!library[from] && !!library[to] && library[from].pinned === library[to].pinned,
  )
  const one = selected.length === 1 ? library.find((row) => row.id === selected[0]) : undefined
  const pos = one ? library.indexOf(one) : -1
  function emoji([icon, label]: Entry) {
    return (
      <button
        key={icon}
        type="button"
        className="emoji-choice"
        title={label}
        aria-label={label}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          remember('e:' + icon)
          insert(icon)
        }}
      >
        {icon}
      </button>
    )
  }
  function official(id: string) {
    const title = birdName(id, locale)
    return (
      <button
        key={id}
        type="button"
        className="sticker-choice"
        title={title}
        aria-label={title}
        onClick={() => {
          if (send(id)) remember('b:' + id)
        }}
      >
        <BirdArt id={id} />
        <span>{title}</span>
      </button>
    )
  }
  function custom(item: Sticker) {
    const active = selected.includes(item.id)
    const index = library.indexOf(item)
    return (
      <div key={item.id} className="sticker-cell" data-sort-item={index}>
        <button
          type="button"
          className="sticker-choice"
          title={item.name}
          aria-label={item.name}
          aria-pressed={managing ? active : undefined}
          onClick={() => {
            if (managing) {
              select(active ? selected.filter((id) => id !== item.id) : [...selected, item.id])
              remove(false)
            } else if (send(item)) remember('s:' + item.id)
          }}
        >
          <StickerThumb client={client} id={item.id} />
          <span>{item.name}</span>
          {item.pinned && <Pin className="sticker-pin" size={13} />}
          {active && <Check className="sticker-check" size={16} />}
        </button>
        {sortable && (
          <button
            type="button"
            aria-label={'拖动排序' + ' ' + item.name}
            title="拖动或按左右方向键排序"
            className="sort-handle"
            aria-keyshortcuts="ArrowLeft ArrowRight"
            onClick={(event) => {
              if (!event.detail || !event.currentTarget.dataset.suppressClick) select([item.id])
            }}
            onPointerDown={(e) => dragHandle(e, index)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
              e.preventDefault()
              const next = library[index + (e.key === 'ArrowLeft' ? -1 : 1)]
              if (next) reorder(item.id, next.id)
            }}
          >
            <GripHorizontal size={16} />
          </button>
        )}
      </div>
    )
  }
  function entries() {
    if (section === 'emoji') return matches.slice(0, limit).map(emoji)
    if (section === 'bird')
      return birdIds.filter((id) => normalize(birdName(id, locale)).includes(q)).map(official)
    if (section === 'mine') return personal.slice(0, limit).map(custom)
    return recent
      .map((token) => {
        const value = token.slice(2)
        if (token.startsWith('e:')) {
          const item = data.find(
            ([icon, label, , tags]) => icon === value && normalize(icon + label + tags).includes(q),
          )
          return item && emoji(item)
        }
        if (token.startsWith('b:') && birdIds.includes(value) && normalize(birdName(value, locale)).includes(q))
          return official(value)
        const item = personal.find((s) => s.id === Number(value))
        return item && custom(item)
      })
      .filter(Boolean)
  }
  const cards = entries()
  const unavailable = !canUse && ['mine', 'bird'].includes(section)
  return (
    <div
      className={'sticker-panel' + (dragOver ? ' over' : '')}
      role="group"
      data-sort-root
      aria-label="选择表情"
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('Files') ||
          e.dataTransfer.types.includes('application/x-ducky-message')
        ) {
          e.preventDefault()
          e.stopPropagation()
          highlight(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) highlight(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        highlight(false)
        if (e.dataTransfer.types.includes('application/x-ducky-message')) {
          void collect(Number(e.dataTransfer.getData('application/x-ducky-message')))
        } else if (e.dataTransfer.files.length) void upload(Array.from(e.dataTransfer.files), true)
      }}
    >
      {dragOver && <div className="sticker-transfer">松开添加到我的表情</div>}
      <div className="sticker-tabs">
        {tabs.map(({ id, icon: Icon, name }) => (
          <button
            type="button"
            key={id}
            aria-pressed={section === id}
            aria-label={name}
            title={name}
            onClick={() => switchTo(id)}
          >
            <Icon size={17} />
            <span>{name}</span>
          </button>
        ))}
      </div>
      {error && (
        <button
          type="button"
          className="sticker-error"
          onClick={() => {
            fail('')
            retry((x) => x + 1)
          }}
        >
          {error}
          <X size={14} />
        </button>
      )}
      {editing ? (
        <form
          className="sticker-edit"
          onSubmit={(e) => {
            e.preventDefault()
            const fields = new FormData(e.currentTarget)
            const name = String(fields.get('name')).trim()
            const keywords = Array.from(
              new Set(
                String(fields.get('keywords'))
                  .trim()
                  .split(/[，,、\s]+/)
                  .filter(Boolean),
              ),
            )
            if (!name || Array.from(name).length > 32) return fail('请输入 1 至 32 字的表情名称')
            if (keywords.length > 12 || keywords.some((x) => Array.from(x).length > 16))
              return fail('最多 12 个关键词，每个不超过 16 字')
            void save({ id: editing.id, name, keywords })
          }}
        >
          <StickerThumb client={client} id={editing.id} full={editing.animated} />
          <label>
            表情名称
            <input name="name" required defaultValue={editing.name} />
          </label>
          <label>
            搜索关键词
            <input name="keywords" placeholder="用空格或逗号分隔" defaultValue={editing.keywords.join(' ')} />
          </label>
          <div>
            <button type="button" onClick={() => edit(undefined)}>
              取消
            </button>
            <button className="solid" disabled={busy}>
              保存
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="sticker-tools">
            <label>
              <Search size={16} />
              <input
                type="search"
                placeholder="搜索表情"
                aria-label="搜索表情"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            {section === 'mine' && canUse && (
              <>
                <input
                  type="file"
                  hidden
                  ref={input}
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  aria-label="选择表情图片"
                  onChange={(e) => {
                    const files = Array.from(e.target.files || [])
                    e.target.value = ''
                    if (files.length) void upload(files)
                  }}
                />
                <IconButton label="上传表情" disabled={busy} onClick={() => input.current?.click()}>
                  <Plus size={19} />
                </IconButton>
                <IconButton
                  label={managing ? '完成管理' : '管理表情'}
                  aria-pressed={managing}
                  onClick={() => {
                    manage(!managing)
                    remove(false)
                    select([])
                  }}
                >
                  {managing ? <Check size={18} /> : <Settings2 size={18} />}
                </IconButton>
              </>
            )}
          </div>
          {section === 'emoji' && !q && (
            <div className="sticker-groups">
              {categories.map((Icon, i) => (
                <IconButton key={i} label={names[i]} aria-pressed={i === category} onClick={() => group(i)}>
                  <Icon size={17} />
                </IconButton>
              ))}
            </div>
          )}
          {busy && <small role="status">正在同步表情…</small>}
          {unavailable && <small>当前服务暂不支持贴纸</small>}
          <div
            ref={grid}
            data-sort-list
            className={'sticker-grid ' + section}
            onScroll={(e) => {
              const el = e.currentTarget
              if (el.scrollHeight - el.scrollTop - el.clientHeight < 95) extend((v) => Math.min(v + 64, 2000))
            }}
          >
            {cards.length ? (
              cards
            ) : (
              <div className="sticker-empty">
                {pending || (!data.length && needsEmoji && !error)
                  ? '加载中…'
                  : q
                    ? '未找到相关表情'
                    : section === 'mine' && canUse
                      ? '点击 + 上传，也可以拖入或粘贴图片'
                      : section === 'recent'
                        ? '还没有使用过的表情'
                        : null}
              </div>
            )}
          </div>
          {orderUndo && section === 'mine' && (
            <button
              className="sticker-undo"
              type="button"
              disabled={busy}
              onClick={() => void save({ order: orderUndo.before }, true)}
            >
              <Undo2 size={15} />
              撤销排序
            </button>
          )}
          {managing && (
            <div className="sticker-manage">
              {removing ? (
                <>
                  <span>确认删除所选表情？</span>
                  <button type="button" onClick={() => remove(false)}>
                    取消
                  </button>
                  <button className="solid" disabled={busy} onClick={() => void save({ remove: selected })}>
                    删除
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => select(selected.length === personal.length ? [] : personal.map((x) => x.id))}
                  >
                    {selected.length === personal.length ? '取消全选' : '全选'}
                  </button>
                  <span>
                    {selected.length}/{library.length}
                  </span>
                  <IconButton
                    label="前移"
                    disabled={!one || pos <= 0 || busy || library[pos - 1].pinned !== one.pinned}
                    onClick={() => reorder(one!.id, library[pos - 1].id)}
                  >
                    <ArrowLeft size={16} />
                  </IconButton>
                  <IconButton
                    label="后移"
                    disabled={
                      !one || pos >= library.length - 1 || busy || library[pos + 1].pinned !== one.pinned
                    }
                    onClick={() => reorder(one!.id, library[pos + 1].id)}
                  >
                    <ArrowRight size={16} />
                  </IconButton>
                  <IconButton label="编辑表情" disabled={!one || busy} onClick={() => edit(one)}>
                    <Pencil size={16} />
                  </IconButton>
                  <IconButton
                    label={one?.pinned ? '取消置顶' : '置顶'}
                    disabled={!one || busy}
                    onClick={() => void save({ id: one!.id, pinned: !one!.pinned })}
                  >
                    {one?.pinned ? <PinOff size={16} /> : <Pin size={16} />}
                  </IconButton>
                  <IconButton label="删除所选" disabled={!selected.length || busy} onClick={() => remove(true)}>
                    <Trash2 size={16} />
                  </IconButton>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
