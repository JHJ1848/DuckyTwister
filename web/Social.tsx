import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type DragEvent,
} from 'react'
import {
  Eraser,
  ArrowDown,
  ArrowUp,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  ContactRound,
  Ellipsis,
  EyeOff,
  Heart,
  Inbox,
  ListFilter,
  MessageCircle,
  MessagesSquare,
  Pin,
  Plus,
  Settings2,
  Shield,
  UserRoundPlus,
  UsersRound,
  X,
  Egg,
} from 'lucide-react'
import { Avatar, Dialog, IconButton, Logo, Row, SearchField, Spinner } from './ui'
import type { Rooms } from './useRooms'
import {
  cache,
  day,
  errorText,
  excerpt,
  portrait,
  uuid,
  type Member,
  type User,
  type Room,
  type Incoming,
} from './model'
import { number, t } from './i18n'
import { play } from './sounds'
import './Social.css'
import './GroupCreation.css'
import { useGroupCreation } from './useGroupCreation'

type Friend = Member & { note: string; folderId: number | null; version: number; roomId: number | null }
type Folder = { id: number; name: string; version: number }
type Application = {
  id: number
  user: Member
  incoming: boolean
  text: string
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired'
  createdAt: number
  expiresAt: number
}
type Invite = Application & {
  roomId: number
  name: string
  cover: number
  memberCount: number
  inviter: Member
}
type Role = 'owner' | 'admin' | 'member'
type Settings = {
  guideDone?: boolean
  signature: string
  version: number
  discoverable: boolean
  allowRequests: boolean
  showFriends: boolean
  showLikes: boolean
  showEggs: boolean
  allowLikes: boolean
  allowEggs: boolean
  animations: boolean
  sounds: boolean
}
type Interaction = { id: number; user: User; incoming: boolean; kind: 'like' | 'egg'; createdAt: number }
type Snapshot = {
  cursor: number
  friends: Friend[]
  folders: Folder[]
  requests: Application[]
  invites: Invite[]
  settings: Settings
  recent: Interaction[]
  saved: { roomId: number; messageId: number }[]
}
type Quota = { remaining: number; totalRemaining: number; retryAt: number }
type Profile = {
  user: Member
  signature: string
  relation: 'self' | 'friend' | 'incoming' | 'outgoing' | 'none'
  allowRequests: boolean
  allowLikes: boolean
  allowEggs: boolean
  stats: Partial<
    Record<'friends' | 'likes' | 'eggs' | 'todayLikes' | 'todayEggs' | 'sentLikes' | 'sentEggs', number>
  >
  quota: { like: Quota; egg: Quota }
}
type Group = {
  faces?: Room['faces']
  roomId: number
  name: string
  cover: number
  intro: string
  announcement: string
  history: 'all' | 'since'
  role: Role
  version: number
  members: (Member & { role: Role; mutedUntil: number | null })[]
  invites: Invite[]
  reports: { id: number; messageId: number; reason: string; createdAt: number }[]
  audit: { id: number; action: string; userId: number; targetId?: number; createdAt: number }[]
}
type Result = { ok: true; cursor: number; roomId?: number; version?: number; id?: number; replay?: boolean }
type Tab = 'rooms' | 'contacts' | 'groups' | 'requests'
type View =
  | { kind: 'list'; tab: Tab }
  | { kind: 'profile'; id: number }
  | { kind: 'group'; id: number; invite?: number }
  | { kind: 'create'; friendId?: number }
  | { kind: 'privacy' | 'search' | 'folders' }
  | { kind: 'room'; id: number }
type Undo = { title: string; run: () => void }
type Command = (
  action: string,
  params: Record<string, unknown>,
  done?: (result: Result, fresh: Snapshot | undefined) => void,
) => Promise<void>
type SS = {
  chat: Rooms
  data?: Snapshot
  invalid: boolean
  pending: number
  open: (tab: Tab) => void
  show: (view: View) => void
  group: (id?: number) => void
  profile: (user: User) => void
  privacy: () => void
  direct: (id: number) => void
  go: (id: number) => void
  chatDrop: { onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void }
  run: Command
  act: (action: () => Promise<void>) => Promise<void>
  close: () => void
  reload: () => void
  busy: boolean
  undo?: (undo: Undo) => void
  ask: (reason: string, confirm: () => void) => void
  egg?: Interaction
}
const Context = createContext<SS | null>(null)
export const useSocial = () => useContext(Context)!
const contactType = 'application/x-ducky-friend',
  messageType = 'application/x-ducky-message',
  roomType = 'application/x-ducky-room'
function dragStart(e: DragEvent, type: string, id: number) {
  if (type === roomType || type === contactType) document.documentElement.dataset.pinDrag = 'true'
  e.dataTransfer.setData(type, String(id))
  if (type === contactType) e.dataTransfer.setData('application/x-ducky-user', String(id))
  e.dataTransfer.effectAllowed = type === contactType ? 'copyMove' : 'move'
  const ghost = document.createElement('span')
  ghost.className = 'social-ghost'
  ghost.textContent = type === roomType ? t('会话') : t('好友')
  document.body.append(ghost)
  e.dataTransfer.setDragImage(ghost, 16, 20)
  setTimeout(() => ghost.remove(), 0)
}
function hover(e: DragEvent, type: string) {
  if (!e.dataTransfer.types.includes(type)) return false
  e.preventDefault()
  e.stopPropagation()
  const target = e.currentTarget as HTMLElement
  if (!target.hasAttribute('data-drop')) {
    target.dataset.drop = type
    if (!target.closest('[data-social-dnd=true]')) play('hover')
  }
  const list = target.closest('.social-scroll')
  if (list) {
    const r = list.getBoundingClientRect(),
      d = e.clientY - r.top,
      b = r.bottom - e.clientY
    if (d < 50 || b < 50) list.scrollBy(0, d < 50 ? -Math.ceil((50 - d) / 2) : Math.ceil((50 - b) / 2))
  }
  return true
}
function cleanup() {
  delete document.documentElement.dataset.pinDrag
  document.querySelectorAll<HTMLElement>('[data-drop].social-target').forEach((n) => delete n.dataset.drop)
}
function leave(e: DragEvent) {
  if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
    delete (e.currentTarget as HTMLElement).dataset.drop
}
function readDrag(e: DragEvent, type: string) {
  const id = Number(e.dataTransfer.getData(type))
  cleanup()
  if (!Number.isSafeInteger(id) || id <= 0) return
  e.preventDefault()
  e.stopPropagation()
  return id
}
function share(e: DragEvent, target: { roomId?: number; userId?: number; name: string }) {
  const id = readDrag(e, messageType)
  if (id) window.dispatchEvent(new CustomEvent('ducky-share', { detail: { ...target, messageId: id } }))
}
function requestBadge(s?: Snapshot) {
  return s ? [...s.requests, ...s.invites].filter((a) => a.status === 'pending' && a.incoming).length : 0
}
export function SocialProvider({ chat, children }: { chat: Rooms; children: ReactNode }) {
  const { client, listeners, notice } = chat
  const [data, setData] = useState<Snapshot>(),
    known = useRef<Snapshot | undefined>(undefined)
  const [views, setViews] = useState<View[]>([]),
    [busy, setBusy] = useState(false),
    [invalid, setInvalid] = useState(false)
  const [fault, setFault] = useState(''),
    [egg, showEgg] = useState<Interaction>(),
    [undo, setUndo] = useState<Undo>()
  const [confirm, setConfirm] = useState<{ reason: string; yes: () => void }>()
  const current = views.at(-1),
    seq = useRef(0),
    mounted = useRef(true),
    lock = useRef(false)
  const enabled = chat.status === 'up' && !!client.imV5
  useEffect(() => {
    if (chat.status === 'up' && !client.imV5) {
      known.current = undefined
      setData(undefined)
      setViews([])
      setConfirm(undefined)
      setUndo(undefined)
    }
  }, [chat.status, chat.handshake, client])
  const refresh = useCallback(
    async (force = false) => {
      if (!enabled || !client.imV5) return
      const token = ++seq.current,
        prior = known.current
      try {
        const patch = await client.social<Snapshot & { unchanged?: boolean }>(
          '/social' + (!force && prior ? '?since=' + prior.cursor + '&delta=1' : ''),
        )
        if (!mounted.current || token !== seq.current) return
        setInvalid(false)
        if (patch.unchanged) return prior
        const next = prior && !force ? { ...prior, ...patch } : patch
        if (prior && next.cursor < prior.cursor && !force) return
        setData(next)
        known.current = next
        window.dispatchEvent(new CustomEvent('ducky-saved', { detail: { client, saved: next.saved } }))
        if (prior) {
          const last = prior.recent[0]?.id || 0
          const latest = next.recent.find((x) => x.incoming && x.id > last)
          const silent = cache.get(client.key + 'dnd', false) || document.hidden
          if (latest && !silent) {
            if (next.settings.animations && cache.get(client.key + 'eggs', true)) showEgg(latest)
            if (next.settings.sounds) play('tap')
            notice(
              latest.user.name + ' · ' + (latest.kind === 'egg' ? t('送来了一颗趣味鸡蛋') : t('给你点了赞')),
            )
          }
          if (requestBadge(next) > requestBadge(prior) && !silent) notice(t('有新的好友申请或群邀请'))
        }
        return next
      } catch {
        if (mounted.current && token === seq.current) setInvalid(true)
      }
    },
    [client, notice, enabled],
  )
  useEffect(() => {
    mounted.current = true
    let timer = 0
    const queue = (e: Incoming) => {
      if (['social', 'ready', 'blocks', 'accountDeleted'].includes(e.type)) {
        clearTimeout(timer)
        timer = window.setTimeout(() => void refresh(e.type === 'blocks'), 130)
      }
    }
    if (enabled) void refresh()
    const events = listeners.current
    events.add(queue)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cleanup()
    }
    const cancel = () => {
      cleanup()
      setConfirm(undefined)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('blur', cancel)
    window.addEventListener('dragend', cleanup)
    window.addEventListener('drop', cleanup)
    return () => {
      mounted.current = false
      ++seq.current
      events.delete(queue)
      clearTimeout(timer)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('dragend', cleanup)
      window.removeEventListener('drop', cleanup)
    }
  }, [enabled, refresh, listeners])
  useEffect(() => {
    if (egg) {
      const i = setTimeout(() => showEgg(undefined), 1200)
      return () => clearTimeout(i)
    }
  }, [egg])
  useEffect(() => {
    if (undo) {
      const i = setTimeout(() => setUndo(undefined), 5000)
      return () => clearTimeout(i)
    }
  }, [undo])
  const close = () => {
    setViews([])
    setConfirm(undefined)
    setFault('')
  }
  const creation = useGroupCreation(chat, current, close)
  const creationCard = creation.pending && !creation.busy && current?.kind !== 'create' && (
    <div className="social-undo group-result" role="status">
      <span>{creation.message}</span>
      <button onClick={() => void creation.submit()}>{creation.action}</button>
      {creation.pending.receipt && (
        <IconButton label="关闭" onClick={creation.dismiss}><X size={16} /></IconButton>
      )}
    </div>
  )
  const back = () => {
    setViews((v) => v.slice(0, -1))
    setFault('')
  }
  const show = (view: View) => {
    if (!enabled) return notice(chat.status === 'up' ? '服务未启用好友和群聊，请联系管理员升级' : '正在重连…')
    setFault('')
    setViews((v) => [...v, view])
  }
  const act = async (job: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setFault('')
    try {
      await job()
    } catch (e) {
      if (mounted.current) {
        const msg = errorText(e)
        setFault(msg)
        notice(msg)
        void refresh(true)
        void chat.refresh()
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const run: Command = (action, params, done) =>
    act(async () => {
      const payload = { action, clientId: uuid(), ...params }
      const submit = () => client.social<Result>('/social', payload)
      const result = await submit().catch((e) => {
        if (!mounted.current || e?.code !== 'CONNECTION' || !navigator.onLine) throw e
        return submit()
      })
      const [fresh] = await Promise.all([refresh(), chat.refresh()])
      if (mounted.current) done?.(result, fresh || known.current)
    })
  const go = (id: number) => {
    close()
    void chat.switchRoom(id)
  }
  const direct = (userId: number) =>
    void run('direct', { userId }, (r) => {
      if (r.roomId) go(r.roomId)
    })
  const chatDrop = {
    onDragOver(e: DragEvent) {
      if (enabled && e.dataTransfer.types.includes(contactType)) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }
    },
    onDrop(e: DragEvent) {
      if (!enabled) return
      const id = readDrag(e, contactType)
      if (id && known.current?.friends.some((f) => f.id === id)) direct(id)
    },
  }
  const ctx: SS = {
    chat,
    data,
    invalid,
    open: (tab) => show({ kind: 'list', tab }),
    show,
    profile: (u) => {
      if (u.bot) {
        close()
        window.dispatchEvent(new Event('ducky-feedback'))
        return
      }
      show({ kind: 'profile', id: u.id })
    },
    group: (id = chat.active?.id) => id && show({ kind: 'group', id }),
    privacy: () => show({ kind: 'privacy' }),
    direct,
    go,
    chatDrop,
    run,
    act,
    close,
    reload: () => void refresh(true),
    busy,
    pending: requestBadge(data),
    undo: setUndo,
    ask: (reason, yes) => setConfirm({ reason, yes }),
    egg,
  }
  const historyTitle =
    current?.kind === 'list'
      ? t('会话')
      : current?.kind === 'profile'
        ? t('个人资料')
        : current?.kind === 'group'
          ? t('群聊资料')
          : current?.kind === 'create'
            ? t('创建群聊')
            : current?.kind === 'privacy'
              ? t('社交与隐私')
              : current?.kind === 'search'
                ? t('添加好友')
                : current?.kind === 'folders'
                  ? t('管理分组')
                  : t('会话设置')
  const undoCard = undo && (
    <div role="status" className="social-undo">
      <span>{undo.title}</span>
      <button
        disabled={busy}
        onClick={() => {
          setUndo(undefined)
          undo.run()
        }}
      >
        撤销
      </button>
    </div>
  )
  return (
    <Context.Provider value={ctx}>
      {children}
      {(enabled || current?.kind === 'create') && current ? (
        <Dialog
          className={'social-dialog ' + (current.kind === 'list' ? 'social-list-dialog' : '')}
          title={historyTitle}
          close={close}
          back={views.length > 1 || current.kind === 'create' ? back : undefined}
        >
          {fault && (
            <p role="alert" className="social-error">
              {fault}
            </p>
          )}
          {current.kind === 'list' ? (
            <SocialRail initial={current.tab} />
          ) : (
            <div className="panel-body social-body" key={current.kind + ('id' in current ? current.id : '')}>
              {current.kind === 'profile' ? (
                <ProfileCard id={current.id} />
              ) : current.kind === 'privacy' ? (
                <Privacy />
              ) : current.kind === 'create' ? (
                <GroupCreator creation={creation} friendId={current.friendId} />
              ) : current.kind === 'group' ? (
                <GroupCard id={current.id} invite={current.invite} />
              ) : current.kind === 'folders' ? (
                <Folders />
              ) : current.kind === 'search' ? (
                <FindUsers />
              ) : current.kind === 'room' ? (
                <RoomSettings id={current.id} />
              ) : null}
            </div>
          )}
          {creationCard || undoCard}
        </Dialog>
      ) : (
        creationCard || undoCard
      )}
      {confirm && (
        <Dialog title="请确认" className="small-dialog" close={() => setConfirm(undefined)}>
          <div className="panel-body">
            <p>{confirm.reason}</p>
            <button
              className="primary"
              onClick={() => {
                setConfirm(undefined)
                confirm.yes()
              }}
            >
              确认
            </button>
            <button className="secondary" onClick={() => setConfirm(undefined)}>
              取消
            </button>
          </div>
        </Dialog>
      )}
    </Context.Provider>
  )
}

const tabs = {
  rooms: [MessagesSquare, '会话'],
  contacts: [ContactRound, '联系人'],
  groups: [UsersRound, '我的群聊'],
  requests: [Inbox, '好友申请'],
} as const
function groupFace(id: number, size = 36) {
  return <img className="avatar" alt="" src={portrait(id || 0)} width={size} height={size} draggable={false} />
}
function GroupFace({ group, size = 36 }: { group: Pick<Room, 'faces' | 'cover'>; size?: number }) {
  const { chat } = useSocial()
  const faces = group.faces
  if (!faces?.length) return groupFace(group.cover, size)
  const cols = faces.length === 1 ? 1 : faces.length <= 4 ? 2 : 3
  const cell = (size - 4 - (cols - 1) * 2) / cols
  return (
    <span className="group-grid" style={{ width: size, height: size, '--cell': cell + 'px' } as React.CSSProperties} aria-hidden="true">
      {faces.map((face) => (
        <Avatar key={face.id} user={chat.profiles.get(face.id) || { ...face, name: '' }} size={cell} />
      ))}
    </span>
  )
}
function roomName(r: Room, s?: Snapshot) {
  return (r.peer && s?.friends.find((f) => f.id === r.peer?.id)?.note) || r.name
}
function sortRooms(a: Room, b: Room) {
  return (
    Number(!!b.pinned) - Number(!!a.pinned) ||
    (a.pinned && b.pinned ? (a.pinOrder || 0) - (b.pinOrder || 0) : 0) ||
    (b.lastMessage?.createdAt || b.createdAt) - (a.lastMessage?.createdAt || a.createdAt) ||
    b.id - a.id
  )
}
export function SocialActions({ close }: { close?: () => void }) {
  const { chat, show } = useSocial()
  const available = chat.status === 'up' && !!chat.client.imV5
  const enter = (kind: 'search' | 'create') => {
    if (!available) return
    close?.()
    show({ kind })
  }
  return (
    <div className="social-shortcuts">
      <button disabled={!available} onClick={() => enter('search')}>
        <UserRoundPlus size={16} />
        添加好友
      </button>
      <button disabled={!available} onClick={() => enter('create')}>
        <UsersRound size={16} />
        创建群聊
      </button>
      {!available && (
        <div role="status">
          {chat.status === 'connecting'
            ? '正在连接…'
            : chat.status === 'down'
              ? '正在重连…'
              : '服务未启用好友和群聊，请联系管理员升级'}
          {chat.status !== 'connecting' && (
            <button className="text-btn" onClick={() => chat.link.current?.retry()}>
              重新连接
            </button>
          )}
        </div>
      )}
    </div>
  )
}
export function SocialEntry() {
  const [expanded, expand] = useState(false)
  const { chat, open, pending } = useSocial()
  const unread = chat.rooms?.some((r) => r.unread > 0 && r.id !== chat.active?.id && !r.dnd)
  return (
    <>
      {chat.client.imV5 && (
        <IconButton label="会话" className="social-open mobile-only" onClick={() => open('rooms')}>
          <MessagesSquare size={21} />
          {!!(pending || unread) && <span className="social-dot" />}
        </IconButton>
      )}
      <button
        className="social-new mobile-only"
        aria-haspopup="dialog"
        aria-expanded={expanded}
        onClick={() => expand(true)}
      >
        <Plus size={15} />
        新建
      </button>
      {expanded && (
        <Dialog title="新建" className="social-new-sheet" close={() => expand(false)}>
          <SocialActions close={() => expand(false)} />
        </Dialog>
      )}
    </>
  )
}
export function SocialRail({ plazaRoster, initial = 'rooms' }: { plazaRoster?: ReactNode; initial?: Tab }) {
  const { chat, data, invalid, reload, pending, show } = useSocial(),
    [tab, setTab] = useState<Tab>(initial)
  const [q, find] = useState(''),
    [only, filter] = useState(false),
    [hidden, hide] = useState(false)
  const text = q.trim().toLowerCase()
  const switchTo = (k: Tab) => {
    setTab(k)
    find('')
    filter(false)
    hide(false)
  }
  const items = chat.rooms
    .filter((r) => (r.hidden ? hidden || text || r.id === chat.active?.id : !hidden))
    .filter((r) => tab !== 'groups' || r.kind === 'group')
    .filter((r) => !only || r.unread)
    .filter((r) => (roomName(r, data) + ' ' + r.name).toLowerCase().includes(text))
    .sort(sortRooms)
  const [, title] = tabs[tab]
  const count = chat.rooms.filter((r) => !r.dnd).reduce((a, r) => a + r.unread, 0)
  const manager = chat.active?.kind === 'group' && ['owner', 'admin'].includes(chat.active.role || '')
  return (
    <div className="social-rail" data-social-dnd={cache.get(chat.client.key + 'dnd', false)}>
      <nav aria-label="会话" className="social-nav">
        {(Object.keys(tabs) as Tab[]).map((k) => {
          const [Icon, label] = tabs[k],
            badge = k === 'rooms' ? count : k === 'requests' ? pending : 0
          return (
            <IconButton
              key={k}
              label={t(label)}
              data-social-tab={k}
              aria-pressed={tab === k}
              onClick={() => switchTo(k)}
            >
              <Icon size={19} />
              <span>{t(label)}</span>
              {badge > 0 && <small>{badge > 99 ? '99+' : number(badge)}</small>}
            </IconButton>
          )
        })}
      </nav>
      <div className="social-tools">
        <strong>{t(title)}</strong>
        {tab === 'contacts' ? (
          <>
            <IconButton label="管理分组" onClick={() => show({ kind: 'folders' })}>
              <Settings2 />
            </IconButton>
            <IconButton className="tab-create" label="添加好友" onClick={() => show({ kind: 'search' })}>
              <UserRoundPlus />
            </IconButton>
          </>
        ) : tab === 'groups' ? (
          <IconButton className="tab-create" label="创建群聊" onClick={() => show({ kind: 'create' })}>
            <Plus />
          </IconButton>
        ) : tab === 'rooms' ? (
          <>
            <IconButton label="已隐藏" aria-pressed={hidden} onClick={() => hide(!hidden)}>
              <EyeOff />
            </IconButton>
            <IconButton label="仅看未读" aria-pressed={only} onClick={() => filter(!only)}>
              <ListFilter />
            </IconButton>
          </>
        ) : null}
      </div>
      {invalid && (
        <button className="text-btn" onClick={reload}>
          重新加载
        </button>
      )}
      {tab !== 'requests' && (
        <SearchField value={q} change={find} placeholder={tab === 'contacts' ? '搜索好友' : '搜索会话'} />
      )}
      <div className="social-scroll">
        {tab === 'contacts' ? (
          <Contacts query={text} />
        ) : tab === 'requests' ? (
          <Requests />
        ) : (
          <RoomList items={items} />
        )}
        {tab === 'rooms' && !text && !hidden && !only && plazaRoster && chat.active?.isPlaza && (
          <div className="social-roster">{plazaRoster}</div>
        )}
        {tab === 'contacts' && manager && <InviteDrop roomId={chat.active!.id} />}
      </div>
    </div>
  )
}
function RoomList({ items }: { items: Room[] }) {
  const { chat, data, go, show, run, undo, direct } = useSocial()
  const pinned = chat.rooms.filter((r) => r.pinned).sort(sortRooms)
  function reorder(id: number, before?: number, after = false) {
    if (before === id) return
    const moved = chat.rooms.find((r) => r.id === id)
    if (!moved || moved.hidden) return
    const updated = pinned.filter((r) => r.id !== id)
    const at = before ? updated.findIndex((r) => r.id === before) : 0
    updated.splice(Math.max(0, at) + (after ? 1 : 0), 0, moved)
    if (updated.every((r, i) => r.id === pinned[i]?.id)) return
    const list = (rooms: Room[]) => rooms.map((r) => ({ roomId: r.id, version: r.version }))
    void run('pins', { rooms: list(updated) }, async () => {
      const fresh = await chat.client.rooms().catch(() => null)
      if (!fresh) return
      const next = fresh.filter((r) => r.pinned).sort(sortRooms)
      if (next.map((r) => r.id).join() !== updated.map((r) => r.id).join()) return
      const restore = pinned.map((p) => next.find((r) => r.id === p.id)!)
      undo?.({
        title: t('已置顶'),
        run: () =>
          moved.pinned
            ? void run('pins', { rooms: list(restore) })
            : void run('room', { roomId: id, version: next.find((r) => r.id === id)!.version, pinned: false }),
      })
    })
  }
  return (
    <>
      <div
        className="social-pin-zone social-target"
        data-has-pins={pinned.length > 0}
        onDragOver={(e) => hover(e, roomType) || hover(e, contactType)}
        onDragLeave={leave}
        onDrop={(e) => {
          const id = readDrag(e, roomType),
            friend = readDrag(e, contactType)
          if (id) reorder(id)
          else if (friend && data?.friends.some((f) => f.id === friend)) direct(friend)
        }}
      >
        <Pin size={12} />
        <span>置顶</span>
        <small>拖到这里</small>
      </div>
      {!items.length && <p className="social-empty">暂无会话</p>}
      {items.map((r) => {
        const title = roomName(r, data),
          last = r.lastMessage
        return (
          <div
            className="social-cell social-target"
            data-selected={chat.active?.id === r.id}
            key={r.id}
            data-room={r.id}
            draggable={!r.hidden}
            onDragStart={(e) => dragStart(e, roomType, r.id)}
            onDragOver={(e) => {
              if (hover(e, messageType) || hover(e, contactType)) return
              if (r.pinned && hover(e, roomType))
                e.currentTarget.dataset.after = String(
                  e.clientY > e.currentTarget.getBoundingClientRect().top + e.currentTarget.clientHeight / 2,
                )
            }}
            onDragLeave={leave}
            onDrop={(e) => {
              if (e.dataTransfer.types.includes(messageType)) return share(e, { roomId: r.id, name: title })
              const friend = readDrag(e, contactType)
              if (friend && data?.friends.some((f) => f.id === friend)) return direct(friend)
              const id = readDrag(e, roomType)
              if (id && r.pinned)
                reorder(
                  id,
                  r.id,
                  e.clientY > e.currentTarget.getBoundingClientRect().top + e.currentTarget.clientHeight / 2,
                )
            }}
          >
            <button
              className="social-card"
              aria-current={r.id === chat.active?.id ? 'page' : undefined}
              onClick={() => go(r.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                show({ kind: 'room', id: r.id })
              }}
            >
              {r.peer ? <Avatar user={r.peer} /> : r.isPlaza ? <Logo size={36} /> : <GroupFace group={r} />}
              <span className="social-copy">
                <b>{title}</b>
                <small>
                  {last
                    ? last.recalled
                      ? t('消息已撤回')
                      : excerpt(last)
                    : r.isPlaza
                      ? t('公共会话')
                      : r.kind === 'group'
                        ? t('群聊')
                        : t('私聊')}
                </small>
              </span>
              <span className="social-meta">
                {last && <time>{day(last.createdAt, true)}</time>}
                <span>
                  {r.pinned && <Pin size={11} />} {r.dnd && <BellOff size={11} />}{' '}
                  {r.unread > 0 && <strong>{number(r.unread)}</strong>}
                </span>
              </span>
            </button>
            <IconButton label="会话设置" onClick={() => show({ kind: 'room', id: r.id })}>
              <Ellipsis />
            </IconButton>
          </div>
        )
      })}
    </>
  )
}
function RoomSettings({ id }: { id: number }) {
  const { chat, data, run, group, profile, close, busy, act, ask } = useSocial()
  const room = chat.rooms.find((r) => r.id === id)
  if (!room) return <p>会话已不可用</p>
  const pinned = chat.rooms.filter((r) => r.pinned).sort(sortRooms),
    at = pinned.findIndex((r) => r.id === id)
  const move = (d: number) => {
    const list = [...pinned]
    list.splice(at, 1)
    list.splice(at + d, 0, room)
    void run('pins', { rooms: list.map((r) => ({ roomId: r.id, version: r.version })) })
  }
  const change = (values: Record<string, boolean>) =>
    void run('room', { roomId: id, version: room.version, ...values })
  return (
    <>
      <h3>{roomName(room, data)}</h3>
      <div className="rows">
        {room.peer && <Row label="个人资料" icon={<ContactRound />} onClick={() => profile(room.peer!)} />}
        {room.kind === 'group' && <Row label="群聊资料" icon={<UsersRound />} onClick={() => group(id)} />}
        <Row
          label="置顶"
          icon={<Pin />}
          checked={!!room.pinned}
          disabled={busy || room.hidden}
          onClick={() => change({ pinned: !room.pinned })}
        />
        {at >= 0 && pinned.length > 1 && (
          <div className="social-flex">
            <button className="secondary" disabled={at === 0 || busy} onClick={() => move(-1)}>
              <ArrowUp size={14} />
              上移
            </button>
            <button className="secondary" disabled={at === pinned.length - 1 || busy} onClick={() => move(1)}>
              <ArrowDown size={14} />
              下移
            </button>
          </div>
        )}
        <Row
          label="消息免打扰"
          icon={<BellOff />}
          checked={!!room.dnd}
          disabled={busy}
          onClick={() => change({ dnd: !room.dnd })}
        />
        <Row
          label="隐藏会话"
          icon={<EyeOff />}
          checked={!!room.hidden}
          disabled={busy || room.isPlaza}
          onClick={() => change({ hidden: !room.hidden })}
        />
        <Row
          label="标记已读"
          icon={<Check />}
          disabled={busy || !room.unread || !room.lastMessage}
          onClick={() =>
            void act(async () => {
              await chat.mark(id, room.lastMessage!.id)
              await chat.refresh()
              close()
            })
          }
        />
        <Row
          label="清除本机记录"
          icon={<Eraser />}
          disabled={busy}
          onClick={() =>
            ask(
              t('仅清除此设备的消息列表和媒体缓存，云端历史仍可搜索。不会删除草稿、收藏或已下载的文件。'),
              () => {
                window.dispatchEvent(new CustomEvent('ducky-clear-local', { detail: { id: room.id } }))
                close()
              },
            )
          }
        />
      </div>
    </>
  )
}
function Contacts({ query }: { query: string }) {
  const { data, show, chat, run, undo, direct, profile } = useSocial()
  const [collapsed, setCollapsed] = useState<number[]>([])
  const expand = useRef(0)
  useEffect(() => () => clearTimeout(expand.current), [])
  if (!data) return <Spinner />
  const friends = data.friends.filter((f) => (f.name + ' ' + f.note + ' ' + f.id).toLowerCase().includes(query))
  function move(userId: number, folderId: number | null) {
    const friend = data?.friends.find((f) => f.id === userId)
    if (!friend || friend.folderId === folderId) return
    void run('friend', { userId, version: friend.version, folderId }, (r, s) => {
      const version = r.version ?? s?.friends.find((f) => f.id === userId)?.version
      if (version !== undefined)
        undo?.({
          title: t('已移动'),
          run: () => void run('friend', { userId, version, folderId: friend.folderId }),
        })
    })
  }
  return (
    <>
      <button className="social-add" onClick={() => show({ kind: 'search' })}>
        <Plus size={16} />
        添加好友
      </button>
      {data.folders.concat({ id: 0, name: t('未分组'), version: 0 }).map((group) => {
        const list = friends.filter((f) => (f.folderId || 0) === group.id),
          isOpen = !!query || !collapsed.includes(group.id)
        return (
          <section
            className="social-folder social-target"
            key={group.id}
            onDragOver={(e) => {
              if (hover(e, contactType) && !isOpen && !expand.current)
                expand.current = window.setTimeout(() => {
                  setCollapsed((s) => s.filter((id) => id !== group.id))
                  expand.current = 0
                }, 480)
            }}
            onDragLeave={(e) => {
              leave(e)
              if (!e.currentTarget.hasAttribute('data-drop')) {
                clearTimeout(expand.current)
                expand.current = 0
              }
            }}
            onDrop={(e) => {
              const id = readDrag(e, contactType)
              if (id) move(id, group.id || null)
            }}
          >
            <button
              className="social-subtitle"
              aria-expanded={isOpen}
              onClick={() =>
                setCollapsed((s) => (isOpen ? [...s, group.id] : s.filter((id) => id !== group.id)))
              }
            >
              {isOpen ? <ChevronDown /> : <ChevronRight />}
              <span>{group.name}</span>
              <small>{number(list.length)}</small>
            </button>
            {isOpen &&
              list.map((f) => (
                <div
                  key={f.id}
                  className="social-cell social-target"
                  draggable
                  onDragStart={(e) => dragStart(e, contactType, f.id)}
                  onDragOver={(e) => hover(e, messageType)}
                  onDragLeave={leave}
                  onDrop={(e) => share(e, { userId: f.id, name: f.note || f.name })}
                >
                  <button className="social-card" onClick={() => profile(f)}>
                    <Avatar user={chat.profiles.get(f.id) || f} size={34} />
                    <span className="social-copy">
                      <b>{f.note || f.name}</b>
                      <small>{f.note ? f.name : '#' + f.id}</small>
                    </span>
                  </button>
                  <IconButton label="发消息" onClick={() => direct(f.id)}>
                    <MessageCircle />
                  </IconButton>
                </div>
              ))}
          </section>
        )
      })}
      <button className="social-add" onClick={() => show({ kind: 'folders' })}>
        <Settings2 size={15} />
        管理分组
      </button>
    </>
  )
}
function Folders() {
  const { data, run, busy, ask } = useSocial(),
    [name, edit] = useState('')
  return (
    <>
      <form
        className="social-flex"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) void run('createFolder', { name: name.trim() }, () => edit(''))
        }}
      >
        <input
          placeholder="新建分组"
          aria-label="新建分组"
          value={name}
          maxLength={24}
          onChange={(e) => edit(e.target.value)}
        />
        <button className="secondary" disabled={busy || !name.trim()}>
          创建
        </button>
      </form>
      {data?.folders.map((f) => (
        <form
          className="social-flex"
          key={f.id + ':' + f.version}
          onSubmit={(e) => {
            e.preventDefault()
            const name = new FormData(e.currentTarget).get('name')
            void run('renameFolder', { id: f.id, version: f.version, name })
          }}
        >
          <input name="name" aria-label="分组名称" defaultValue={f.name} maxLength={24} required />
          <button className="secondary" disabled={busy}>
            保存
          </button>
          <IconButton
            label="删除分组"
            disabled={busy}
            onClick={() =>
              ask(t('删除分组不会删除好友。'), () => void run('deleteFolder', { id: f.id, version: f.version }))
            }
          >
            <X />
          </IconButton>
        </form>
      ))}
    </>
  )
}

function Requests() {
  const { data, busy, run, profile } = useSocial()
  if (!data) return <Spinner />
  const entries: (Invite | Application)[] = [...data.invites, ...data.requests].sort(
    (a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt - a.createdAt,
  )
  const labels = {
    pending: '等待验证',
    accepted: '已同意',
    rejected: '已拒绝',
    expired: '已过期',
    cancelled: '已撤销',
  }
  return !entries.length ? (
    <p className="social-empty">暂无申请或邀请</p>
  ) : (
    entries.map((a) => {
      const invite = 'roomId' in a,
        person = invite && a.incoming ? a.inviter : a.user
      const reply = (accept: boolean) => void run(invite ? 'answerInvite' : 'answer', { id: a.id, accept })
      return (
        <section className="social-request" key={(invite ? 'g' : 'f') + a.id}>
          <button className="social-card" onClick={() => profile(person)}>
            <Avatar user={person} size={31} />
            <span className="social-copy">
              <b>{person.name}</b>
              <small>
                {a.incoming ? t('收到') : t('发出')} · {day(a.createdAt, true)}
              </small>
            </span>
          </button>
          <p>
            {invite
              ? t('群邀请') + ' · ' + a.name + ' (' + number(a.memberCount) + ')'
              : a.text || t('好友申请')}
          </p>
          {a.status === 'pending' ? (
            a.incoming ? (
              <div className="social-flex">
                <button className="primary" disabled={busy} onClick={() => reply(true)}>
                  同意
                </button>
                <button className="secondary" disabled={busy} onClick={() => reply(false)}>
                  拒绝
                </button>
              </div>
            ) : (
              <div className="social-flex">
                <small>等待验证</small>
                <button
                  className="text-btn"
                  disabled={busy}
                  onClick={() => void run(invite ? 'cancelInvite' : 'cancelRequest', { id: a.id })}
                >
                  撤销
                </button>
              </div>
            )
          ) : (
            <small>{t(labels[a.status])}</small>
          )}
        </section>
      )
    })
  )
}
function FindUsers() {
  const { chat, profile } = useSocial()
  const [q, find] = useState(''),
    [rows, save] = useState<Member[]>([]),
    [more, setMore] = useState(false),
    [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const seq = useRef(0)
  const search = useCallback(
    async (text: string, after: number) => {
      const token = ++seq.current
      setBusy(true)
      fail('')
      try {
        const page = await chat.client.social<{ users: Member[]; more: boolean }>(
          '/social/search?q=' + encodeURIComponent(text) + '&after=' + after + '&limit=40',
        )
        if (seq.current === token) {
          save((s) => (after ? [...s, ...page.users] : page.users))
          setMore(page.more)
        }
      } catch (e) {
        if (seq.current === token) fail(errorText(e))
      } finally {
        if (seq.current === token) setBusy(false)
      }
    },
    [chat.client],
  )
  useEffect(() => {
    save([])
    setMore(false)
    fail('')
    setBusy(!!q.trim())
    const timer = setTimeout(() => {
      if (q.trim()) void search(q.trim(), 0)
    }, 260)
    return () => {
      clearTimeout(timer)
      ++seq.current
    }
  }, [q, search])
  return (
    <>
      <SearchField auto value={q} change={find} placeholder="昵称或用户 ID" />
      {rows.map((u) => (
        <button key={u.id} className="social-card" onClick={() => profile(u)}>
          <Avatar user={u} />
          <span className="social-copy">
            <b>{u.name}</b>
            <small>#{u.id}</small>
          </span>
          <ChevronRight size={17} />
        </button>
      ))}
      {busy ? (
        <Spinner />
      ) : error ? (
        <p role="alert">{error}</p>
      ) : more ? (
        <button className="text-btn" onClick={() => void search(q.trim(), rows.at(-1)?.id || 0)}>
          加载更多
        </button>
      ) : q.trim() && !rows.length ? (
        <p className="social-empty">没有找到用户</p>
      ) : null}
    </>
  )
}
function useRecord<T>(path: string) {
  const { chat, data } = useSocial()
  const [value, update] = useState<T>(),
    [error, fail] = useState(''),
    [nonce, retry] = useState(0)
  useEffect(() => {
    let current = true
    fail('')
    void chat.client
      .social<T>(path)
      .then((r) => {
        if (current) update(r)
      })
      .catch((e) => {
        if (current) {
          update(undefined)
          fail(errorText(e))
        }
      })
    return () => {
      current = false
    }
  }, [path, data?.cursor, chat.client, nonce])
  return {
    value,
    loading: error ? (
      <button className="text-btn" onClick={() => retry((n) => n + 1)}>
        {error} · 重试
      </button>
    ) : (
      <Spinner />
    ),
  }
}
function ProfileCard({ id }: { id: number }) {
  const { chat, data, profile, privacy, run, direct, busy, act, close, ask, egg, show } = useSocial()
  const { value: p, loading } = useRecord<Profile>('/social/profile?userId=' + id)
  const [text, write] = useState(''),
    [adding, edit] = useState(false)
  const [burst, setBurst] = useState(''),
    [stamp, clock] = useState(Date.now())
  const request = data?.requests.find((a) => a.user.id === id && a.status === 'pending')
  const friend = data?.friends.find((f) => f.id === id)
  useEffect(() => {
    if (burst) {
      const i = setTimeout(() => setBurst(''), 1200)
      return () => clearTimeout(i)
    }
  }, [burst])
  useEffect(() => {
    if (!p?.quota) return
    const dates = [p.quota.like?.retryAt, p.quota.egg?.retryAt].filter((x) => x > stamp)
    if (!dates.length) return
    const i = setTimeout(() => clock(Date.now()), Math.min(...dates) - stamp + 30)
    return () => clearTimeout(i)
  }, [p, stamp])
  if (!p) return loading
  const interact = (kind: 'egg' | 'like') =>
    void run('interact', { kind, userId: id }, (r) => {
      clock(Date.now())
      const key = chat.client.key + 'social-burst:' + kind
      if (
        !r.replay &&
        data?.settings.animations &&
        cache.get(chat.client.key + 'eggs', true) &&
        Date.now() - cache.get<number>(key, 0) >= 60000
      ) {
        cache.set(key, Date.now())
        setBurst(kind)
      }
      if (!r.replay && data?.settings.sounds && !cache.get(chat.client.key + 'dnd', false)) play('tap')
    })
  const effect = burst || (egg?.user.id === id ? egg.kind : '')
  const names = {
    friends: '好友',
    likes: '收到的赞',
    eggs: '趣味鸡蛋',
    todayLikes: '今日获赞',
    todayEggs: '今日鸡蛋',
    sentLikes: '累计点赞',
    sentEggs: '送出鸡蛋',
  } as const
  return (
    <>
      <div className="social-person">
        <span className="social-face">
          <Avatar user={p.user} size={74} />
          {effect && <i aria-hidden="true">{effect === 'egg' ? '✿' : '✧ ✦'}</i>}
        </span>
        <h3>{p.user.name}</h3>
        <small>
          #{id} · {p.user.online ? t('在线') : t('离线')}
        </small>
        {p.signature && <p>{p.signature}</p>}
      </div>
      {!!Object.keys(p.stats).length && (
        <div className="social-stats">
          {(Object.keys(names) as (keyof typeof names)[]).map(
            (k) =>
              p.stats[k] !== undefined && (
                <div key={k}>
                  <b>{number(p.stats[k]!)}</b>
                  <small>{t(names[k])}</small>
                </div>
              ),
          )}
        </div>
      )}
      {p.relation === 'self' ? (
        <>
          <Row icon={<Shield />} label="社交与隐私" onClick={privacy} />
          {!!data?.recent.length && <strong>近期互动</strong>}
          {data?.recent.map((i) => (
            <button className="social-card" key={i.id} onClick={() => profile(i.user)}>
              <Avatar user={i.user} size={31} />
              <span className="social-copy">
                <b>{i.user.name}</b>
                <small>
                  {i.incoming ? t('收到') : t('发出')} · {i.kind === 'egg' ? t('趣味鸡蛋') : t('点赞')}
                </small>
              </span>
              <small>{day(i.createdAt, true)}</small>
            </button>
          ))}
        </>
      ) : p.relation === 'friend' ? (
        <>
          <div className="social-flex">
            <button className="primary" onClick={() => direct(id)} disabled={busy}>
              <MessageCircle size={18} />
              发消息
            </button>
            <button className="secondary" onClick={() => show({ kind: 'create', friendId: id })} disabled={busy || !friend}>
              <Plus size={18} />
              发起群聊
            </button>
          </div>
          <div className="social-flex">
            {(['like', 'egg'] as const).map((k) => {
              const q = p.quota?.[k],
                allowed = k === 'like' ? p.allowLikes : p.allowEggs
              const left = q && Math.min(q.remaining, q.totalRemaining)
              return (
                <button
                  className="secondary"
                  key={k}
                  disabled={!allowed || busy || !left || q.retryAt > Date.now()}
                  onClick={() => interact(k)}
                >
                  {k === 'like' ? <Heart size={16} /> : <Egg size={16} />}{' '}
                  {k === 'like' ? t('点赞') : t('丢鸡蛋')}
                  <small>
                    {!allowed
                      ? t('已关闭')
                      : q.retryAt > Date.now()
                        ? t('稍等')
                        : t('剩余') + ' ' + number(left)}
                  </small>
                </button>
              )
            })}
          </div>
          {friend && <FriendEditor friend={friend} />}
          <button
            className="text-btn"
            disabled={busy}
            onClick={() =>
              ask(
                t('删除后将停止私聊，重新添加也无法查看旧记录。'),
                () => void run('deleteFriend', { userId: id }, close),
              )
            }
          >
            删除好友
          </button>
        </>
      ) : request ? (
        <div className="social-flex">
          {request.incoming ? (
            <>
              <button
                className="primary"
                disabled={busy}
                onClick={() => void run('answer', { id: request.id, accept: true })}
              >
                同意
              </button>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void run('answer', { id: request.id, accept: false })}
              >
                拒绝
              </button>
            </>
          ) : (
            <>
              <small>等待验证</small>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void run('cancelRequest', { id: request.id })}
              >
                撤销申请
              </button>
            </>
          )}
        </div>
      ) : p.allowRequests ? (
        adding ? (
          <>
            <textarea
              data-focus
              placeholder="验证消息"
              aria-label="验证消息"
              maxLength={120}
              value={text}
              onChange={(e) => write(e.target.value)}
            />
            <button
              className="primary"
              disabled={busy}
              onClick={() => void run('request', { userId: id, text: text.trim() }, () => edit(false))}
            >
              发送申请
            </button>
          </>
        ) : (
          <button className="primary" onClick={() => edit(true)}>
            <UserRoundPlus size={17} />
            添加好友
          </button>
        )
      ) : (
        <small>对方已关闭好友申请</small>
      )}
      {p.relation !== 'self' && (
        <button
          className="text-btn"
          disabled={busy}
          onClick={() =>
            ask(
              t('屏蔽后会解除好友关系，无法继续私聊和互动。'),
              () =>
                void act(async () => {
                  await chat.block(id, true)
                  close()
                }),
            )
          }
        >
          屏蔽
        </button>
      )}
    </>
  )
}
function FriendEditor({ friend: f }: { friend: Friend }) {
  const { run, busy, data } = useSocial()
  const [edit, update] = useState<{ version: number; note: string; folderId: number | null }>()
  const state = edit || f
  const change = (patch: Partial<typeof f>) =>
    update({ version: state.version, note: state.note, folderId: state.folderId, ...patch })
  return (
    <div className="social-form">
      <label>
        好友备注
        <input
          placeholder={f.name}
          value={state.note}
          maxLength={40}
          onChange={(e) => change({ note: e.target.value })}
        />
      </label>
      <label>
        好友分组
        <select
          value={state.folderId || 0}
          onChange={(e) => change({ folderId: Number(e.target.value) || null })}
        >
          <option value={0}>未分组</option>
          {data?.folders.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </label>
      {edit && (
        <div className="social-flex">
          <button className="secondary" onClick={() => update(undefined)}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy || edit.version !== f.version}
            onClick={() => void run('friend', { ...edit, userId: f.id }, () => update(undefined))}
          >
            保存
          </button>
        </div>
      )}
      {edit && edit.version !== f.version && <small>其他设备已更新，请取消后重试</small>}
    </div>
  )
}
function Privacy() {
  const { data, run, busy, profile, chat } = useSocial()
  const [draft, edit] = useState<Settings>()
  const prefs = draft || data?.settings
  if (!prefs) return <Spinner />
  const labels = {
    discoverable: '允许通过昵称或 ID 查找我',
    allowRequests: '接收好友申请',
    showFriends: '显示好友数',
    showLikes: '显示获赞数',
    showEggs: '显示鸡蛋数',
    allowLikes: '接收点赞',
    allowEggs: '接收趣味鸡蛋',
    animations: '互动动画',
    sounds: '互动音效',
  }
  return (
    <>
      <Row label="我的互动" icon={<Heart />} onClick={() => profile(chat.me)} />
      <label>
        个性签名
        <input
          value={prefs.signature}
          maxLength={100}
          onChange={(e) => edit({ ...prefs, signature: e.target.value })}
        />
      </label>
      <div className="rows">
        {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
          <Row
            key={k}
            label={t(labels[k])}
            checked={prefs[k]}
            disabled={busy}
            icon={null}
            onClick={() => edit({ ...prefs, [k]: !prefs[k] })}
          />
        ))}
      </div>
      {draft && draft.version !== data?.settings.version && <small>其他设备已更新，请取消后重试</small>}
      {draft && (
        <div className="social-flex">
          <button className="secondary" onClick={() => edit(undefined)}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy || draft.version !== data?.settings.version}
            onClick={() => void run('settings', draft, () => edit(undefined))}
          >
            保存
          </button>
        </div>
      )}
    </>
  )
}

function InviteDrop({ roomId }: { roomId: number }) {
  const { show } = useSocial()
  return (
    <button
      className="social-invite social-target"
      onDragOver={(e) => hover(e, contactType)}
      onDragLeave={leave}
      onClick={() => show({ kind: 'group', id: roomId })}
      onDrop={(e) => {
        const id = readDrag(e, contactType)
        if (id) show({ kind: 'group', id: roomId, invite: id })
      }}
    >
      <UserRoundPlus size={16} />
      拖至此处邀请入群
    </button>
  )
}
function Picker({
  chosen,
  set,
  exclude = [],
}: {
  chosen: number[]
  set: (s: number[]) => void
  exclude?: number[]
}) {
  const { data, chat } = useSocial()
  const [query, find] = useState('')
  const blocked = new Set([...exclude, chat.me.id])
  const list = data?.friends.filter((f) => {
    if (f.id <= 0 || !f.name || f.bot || blocked.has(f.id)) return false
    blocked.add(f.id)
    return true
  }) || []
  const matches = list.filter((f) => (f.name + ' ' + f.note + ' ' + f.id).toLowerCase().includes(query.trim().toLowerCase()))
  const add = (id: number) => {
    if (chosen.length < 50 && list.some((f) => f.id === id) && !chosen.includes(id)) set([...chosen, id])
  }
  return (
    <section className="social-picker">
      <div className="social-flex">
        <strong>邀请好友</strong>
        <small>{number(chosen.length)} / 50</small>
      </div>
      <div
        className="social-chosen social-target"
        onDragOver={(e) => hover(e, contactType)}
        onDragLeave={leave}
        onDrop={(e) => {
          const id = readDrag(e, contactType)
          if (id && !e.currentTarget.closest('fieldset:disabled')) add(id)
        }}
      >
        {chosen.length ? (
          chosen.map((id) => {
            const f = list.find((u) => u.id === id)
            return (
              f && (
                <button
                  type="button"
                  key={id}
                  aria-label={t('移除') + ' ' + (f.note || f.name)}
                  onClick={() => set(chosen.filter((v) => v !== id))}
                >
                  <Avatar user={f} size={22} />
                  <span className="social-copy">{f.note || f.name}</span>
                  <X size={13} />
                </button>
              )
            )
          })
        ) : (
          <small>选择或拖入好友，确认后发出邀请</small>
        )}
      </div>
      <SearchField value={query} change={find} placeholder="搜索好友" />
      <div className="social-options social-scroll">
        {matches.map((f) => (
            <button
              type="button"
              className="social-card"
              key={f.id}
              draggable
              onDragStart={(e) => dragStart(e, contactType, f.id)}
              disabled={chosen.length >= 50 && !chosen.includes(f.id)}
              aria-pressed={chosen.includes(f.id)}
              onClick={() => (chosen.includes(f.id) ? set(chosen.filter((n) => n !== f.id)) : add(f.id))}
            >
              <Avatar user={f} size={28} />
              <span className="social-copy">{f.note || f.name}</span>
              {chosen.includes(f.id) && <Check size={16} />}
            </button>
          ))}
        {!matches.length && <small>{list.length ? t('没有找到好友') : t('暂无可邀请的好友')}</small>}
      </div>
    </section>
  )
}
function GroupCreator({ creation, friendId }: { creation: ReturnType<typeof useGroupCreation>; friendId?: number }) {
  const { data, chat } = useSocial()
  const { pending, message, busy, submit, action } = creation
  const [history, change] = useState(pending?.payload.history || 'since')
  const [chosen, choose] = useState<number[]>(pending?.payload.userIds || (friendId ? [friendId] : []))
  const ids = chosen.filter((id) => id > 0 && id !== chat.me.id && data?.friends.some((f) => f.id === id && !!f.name && !f.bot))
  const name = t('{name}的群聊').replace('{name}', () => chat.me.name)
  return (
    <div className="social-form group-creator">
      <fieldset disabled={!!pending || busy}>
        <Picker chosen={ids} set={choose} />
        <details>
          <summary>{history === 'all' ? t('全部群历史') : t('仅入群后的消息')}</summary>
          <label>
            新成员可见范围
            <select value={history} onChange={(e) => change(e.target.value)}>
              <option value="since">仅入群后的消息</option>
              <option value="all">全部群历史</option>
            </select>
          </label>
          <small>创建后不能更改历史范围</small>
        </details>
      </fieldset>
      <div className="group-submit">
        {message && <small role="status">{message}</small>}
        <button className="primary" disabled={busy || !data || chat.status !== 'up'}
          onClick={() => void submit({ name, history, userIds: ids })}>
          {pending || busy || !ids.length ? action : t('创建并邀请 {n} 人').replace('{n}', number(ids.length))}
        </button>
      </div>
    </div>
  )
}
function GroupEditor({ group, cancel }: { group: Group; cancel: () => void }) {
  const { run, busy } = useSocial()
  const [form, update] = useState(() => ({
    name: group.name,
    intro: group.intro,
    announcement: group.announcement,
    cover: group.cover,
    autoCover: !!group.faces,
    version: group.version,
  }))
  const stale = group.version !== form.version
  function save() {
    void run('editGroup', { roomId: group.roomId, ...form }, cancel)
  }
  return (
    <div className="social-form">
      <label>
        群名称
        <input
          value={form.name}
          data-focus
          maxLength={40}
          onChange={(e) => update({ ...form, name: e.target.value })}
        />
      </label>
      <button className="secondary" aria-pressed={form.autoCover} onClick={() => update({ ...form, autoCover: true })}>
        {form.autoCover && <Check size={16} />}
        使用成员头像
      </button>
      <div role="group" aria-label="群头像" className="social-covers">
        {Array.from({ length: 10 }, (_, cover) => (
          <button
            key={cover}
            aria-label={t('群头像') + ' ' + (cover + 1)}
            aria-pressed={!form.autoCover && form.cover === cover}
            onClick={() => update({ ...form, cover, autoCover: false })}
          >
            {groupFace(cover, 36)}
          </button>
        ))}
      </div>
      <label>
        群简介
        <textarea
          rows={2}
          value={form.intro}
          maxLength={240}
          onChange={(e) => update({ ...form, intro: e.target.value })}
        />
      </label>
      <label>
        群公告
        <textarea
          rows={2}
          value={form.announcement}
          maxLength={800}
          onChange={(e) => update({ ...form, announcement: e.target.value })}
        />
      </label>
      {stale && <small>其他设备已更新，请取消后重试</small>}
      <div className="social-flex">
        <button className="secondary" onClick={cancel}>
          取消
        </button>
        <button className="primary" disabled={!!stale || busy || !form.name.trim()} onClick={save}>
          {t('保存')}
        </button>
      </div>
    </div>
  )
}
function GroupCard({ id, invite }: { id: number; invite?: number }) {
  const { chat, data, ask, busy, close, profile, run, act, show } = useSocial()
  const { value: g, loading } = useRecord<Group>('/social/group?roomId=' + id)
  const [editing, edit] = useState(false),
    [inviteMode, setInvite] = useState(!!invite),
    [chosen, choose] = useState<number[]>(invite ? [invite] : []),
    [selected, select] = useState(0),
    [mins, setMins] = useState(60)
  const [filter, find] = useState('')
  if (!chat.rooms.some((r) => r.id === id)) return <p>会话已不可用</p>
  if (!g) return loading
  const owner = g.role === 'owner',
    manager = owner || g.role === 'admin'
  const roles = { owner: t('群主'), admin: t('管理员'), member: t('群成员') }
  const exclude = [
    ...g.members.map((m) => m.id),
    ...g.invites.filter((a) => a.status === 'pending').map((a) => a.user.id),
  ]
  const valid = chosen.filter((n) => !exclude.includes(n) && data?.friends.some((f) => f.id === n))
  const roomId = id,
    version = g.version
  if (editing && manager) return <GroupEditor group={g} cancel={() => edit(false)} />
  if (inviteMode && manager)
    return (
      <>
        <h3>{g.name}</h3>
        <Picker chosen={valid} set={choose} exclude={exclude} />
        <div className="social-flex">
          <button
            className="secondary"
            onClick={() => {
              setInvite(false)
              choose([])
            }}
          >
            取消
          </button>
          <button
            className="primary"
            disabled={busy || !valid.length}
            onClick={() =>
              void run('invite', { roomId, userIds: valid }, () => {
                choose([])
                setInvite(false)
              })
            }
          >
            确认邀请
          </button>
        </div>
      </>
    )
  const actions = {
    createGroup: '创建群聊',
    editGroup: '编辑群资料',
    kick: '移出群聊',
    role: '修改角色',
    transfer: '转让群主',
    mute: '禁言',
    invite: '邀请好友',
    leave: '退出群聊',
    answerInvite: '处理邀请',
    cancelInvite: '撤销邀请',
    resolveReport: '处理举报',
  } as Record<string, string>
  return (
    <>
      <div className="social-person">
        <GroupFace group={g} size={68} />
        <h3>{g.name}</h3>
        <small>
          {roles[g.role]} · {g.history === 'since' ? t('仅入群后的消息') : t('全部群历史')}
        </small>
        {g.intro && <p>{g.intro}</p>}
      </div>
      {g.announcement && (
        <div className="social-note">
          <strong>群公告</strong>
          <p>{g.announcement}</p>
        </div>
      )}
      <button className="secondary" onClick={() => show({ kind: 'room', id })}>
        会话设置
      </button>
      {manager && (
        <div className="social-flex">
          <button className="secondary" onClick={() => edit(true)}>
            编辑群资料
          </button>
          <button className="primary" onClick={() => setInvite(true)}>
            邀请好友
          </button>
        </div>
      )}
      <strong>群成员 · {number(g.members.length)}</strong>
      {g.members.length > 8 && <SearchField value={filter} change={find} placeholder="搜索群成员" />}
      <div className="social-members">
        {g.members
          .filter((u) => u.name.toLowerCase().includes(filter.trim().toLowerCase()))
          .map((u) => {
            const safe = u.id !== chat.me.id && (owner || (g.role === 'admin' && u.role === 'member')),
              muted = (u.mutedUntil || 0) > Date.now(),
              userId = u.id
            return (
              <div key={u.id}>
                <div className="social-cell">
                  <button className="social-card" onClick={() => profile(u)}>
                    <Avatar user={u} size={34} />
                    <span className="social-copy">
                      <b>{u.name}</b>
                      <small>
                        {roles[u.role]} · {muted ? t('禁言') : u.online ? t('在线') : t('离线')}
                      </small>
                    </span>
                  </button>
                  {safe && (
                    <IconButton
                      label="管理成员"
                      aria-expanded={selected === u.id}
                      onClick={() => select(selected === u.id ? 0 : u.id)}
                    >
                      <Ellipsis />
                    </IconButton>
                  )}
                </div>
                {safe && selected === u.id && (
                  <div className="social-actions">
                    {!muted && (
                      <select
                        aria-label="禁言时长"
                        value={mins}
                        onChange={(e) => setMins(Number(e.target.value))}
                      >
                        {[10, 60, 1440, 10080].map((n) => (
                          <option key={n} value={n}>
                            {number(n)} {t('分钟')}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      disabled={busy}
                      onClick={() => void run('mute', { roomId, userId, minutes: muted ? 0 : mins })}
                    >
                      {muted ? t('解除禁言') : t('禁言')}
                    </button>
                    {owner && (
                      <>
                        <button
                          disabled={busy}
                          onClick={() =>
                            ask(
                              (u.role === 'admin' ? t('取消管理员') : t('设为管理员')) + ' · ' + u.name,
                              () =>
                                void run('role', {
                                  roomId,
                                  userId,
                                  version,
                                  role: u.role === 'admin' ? 'member' : 'admin',
                                }),
                            )
                          }
                        >
                          {u.role === 'admin' ? t('取消管理员') : t('设为管理员')}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() =>
                            ask(
                              t('转让群主') + ' · ' + u.name,
                              () => void run('transfer', { roomId, userId, version }),
                            )
                          }
                        >
                          转让群主
                        </button>
                      </>
                    )}
                    <button
                      disabled={busy}
                      onClick={() =>
                        ask(t('移出群聊') + ' · ' + u.name, () => void run('kick', { roomId, userId }))
                      }
                    >
                      移出群聊
                    </button>
                  </div>
                )}
              </div>
            )
          })}
      </div>
      {manager &&
        g.invites
          .filter((a) => a.status === 'pending')
          .map((a) => (
            <div className="social-flex" key={a.id}>
              <span>{a.user.name}</span>
              <button
                className="text-btn"
                disabled={busy}
                onClick={() => void run('cancelInvite', { id: a.id })}
              >
                撤销邀请
              </button>
            </div>
          ))}
      {manager &&
        g.reports.map((r) => (
          <div className="social-request" key={r.id}>
            <strong>举报 · #{r.messageId}</strong>
            <p>{r.reason}</p>
            <div className="social-flex">
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  ask(
                    t('确认撤回这条群消息？'),
                    () =>
                      void act(async () => {
                        const page = await chat.client.history(roomId, { ids: String(r.messageId) })
                        const m = page.messages.find((m) => m.id === r.messageId)
                        if (!m) throw Error(t('消息已撤回'))
                        await chat.recall(m)
                      }),
                  )
                }
              >
                撤回
              </button>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void run('resolveReport', { roomId, id: r.id })}
              >
                标记已处理
              </button>
            </div>
          </div>
        ))}
      {manager && g.audit.length > 0 && (
        <details>
          <summary>管理记录</summary>
          {g.audit.map((a) => (
            <p className="social-log" key={a.id}>
              {day(a.createdAt, true)} · #{a.userId} · {t(actions[a.action] || a.action)}
              {a.targetId ? ' · #' + a.targetId : ''}
            </p>
          ))}
        </details>
      )}
      {owner ? (
        <button
          className="text-btn"
          disabled={busy}
          onClick={() =>
            ask(
              t('解散后所有人将失去群聊和历史记录的访问权限。'),
              () => void run('dissolve', { roomId, version }, close),
            )
          }
        >
          解散群聊
        </button>
      ) : (
        <button
          className="text-btn"
          disabled={busy}
          onClick={() => ask(t('退出后将无法查看本群历史。'), () => void run('leave', { roomId }, close))}
        >
          退出群聊
        </button>
      )}
    </>
  )
}
