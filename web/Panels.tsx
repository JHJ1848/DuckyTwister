import { useEffect, useState } from 'react'
import {
  Bookmark,
  Check,
  ChevronRight,
  Cloud,
  DoorOpen,
  Images,
  LogOut,
  Moon,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sun,
  UserRoundPlus,
  Users,
} from 'lucide-react'
import { art, bytes, day, errorText, excerpt, offlineReview, time } from './model'
import type { Member, Message, Room } from './model'
import type { Rooms } from './useRooms'
import {
  ArtPicker,
  Avatar,
  CopyButton,
  Cover,
  Dialog,
  Empty,
  IconButton,
  PhotoView,
  Row,
  SearchField,
  Spinner,
} from './ui'

export type Panel =
  | 'new'
  | 'join'
  | 'info'
  | 'search'
  | 'invite'
  | 'album'
  | 'settings'
  | 'profile'
  | 'saved'
  | 'exit'
  | 'leave'
  | 'rotate'
  | 'connect'
export type Prefs = { dark: boolean; theme: () => void; compact: boolean; dataSaver: () => void }
type Props = {
  chat: Rooms
  members: Member[]
  panel: Panel
  setPanel: (p?: Panel) => void
  prefs: Prefs
  logout: () => void
  jump: (m: Message) => void
  showPhoto: (m: Message) => void
}
export function Panels(props: Props) {
  const { chat, panel, setPanel, members, prefs, logout, jump, showPhoto } = props
  const { client, active, me, notice } = chat
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [value, setValue] = useState(''),
    [artId, setArt] = useState(panel === 'profile' ? me.avatar : 0)
  const owner = active?.ownerId === me.id
  const pinned = active && chat.pins.includes(active.id)
  const close = () => setPanel()
  async function run(task: () => Promise<void>) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      await task()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  function joined(room: Room) {
    chat.open(room)
    close()
  }
  const errorLine = error && (
    <p className="error" role="alert">
      {error}
    </p>
  )
  const settings = () => setPanel('settings')
  if (panel === 'new' || panel === 'join') {
    const adding = panel === 'new'
    return (
      <Dialog title={adding ? '创建房间' : '加入房间'} close={close}>
        <form
          className="panel-body"
          onSubmit={(e) => {
            e.preventDefault()
            if (adding && !value.trim()) return setError('请输入房间名')
            void run(async () =>
              joined(adding ? await client.create(value.trim(), artId) : await client.join(value.trim())),
            )
          }}
        >
          <div className="tabs">
            <button type="button" aria-pressed={adding} onClick={() => setPanel('new')}>
              <Plus size={17} />
              创建房间
            </button>
            <button type="button" aria-pressed={!adding} onClick={() => setPanel('join')}>
              <Users size={17} />
              加入房间
            </button>
          </div>
          {client.demo && (
            <button type="button" className="demo-hint" onClick={() => setPanel('connect')}>
              {offlineReview ? '仅在本机预览，消息不会同步' : '本机预览不会同步，登录后可邀请朋友'}{' '}
              <ChevronRight size={14} />
            </button>
          )}
          {adding ? (
            <>
              <label className="field">
                房间名
                <input
                  required
                  data-focus
                  autoComplete="off"
                  maxLength={32}
                  placeholder="给房间起个名字"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              </label>
              <div className="field">
                房间封面
                <ArtPicker rooms value={artId} change={setArt} />
              </div>
            </>
          ) : (
            <label className="field">
              房间邀请码
              <input
                required
                data-focus
                autoCapitalize="characters"
                spellCheck={false}
                autoComplete="off"
                maxLength={24}
                placeholder="输入 12 位邀请码"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          )}
          {errorLine}
          <button className="primary" disabled={busy || !value.trim()}>
            {busy ? <Spinner /> : adding ? '创建' : '加入'}
          </button>
        </form>
      </Dialog>
    )
  }
  if (panel === 'profile')
    return (
      <Dialog title="我的头像" close={close} back={settings}>
        <div className="panel-body">
          <div className="identity">
            <img className="avatar" src={art('avatar', artId)} width={64} height={64} alt="我的头像" />
            <h3>{me.name}</h3>
          </div>
          <ArtPicker value={artId} change={setArt} />
          {errorLine}
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await chat.profile(artId)
                notice('头像已更新')
                close()
              })
            }
          >
            {busy ? <Spinner /> : '保存'}
          </button>
        </div>
      </Dialog>
    )
  if (panel === 'settings')
    return (
      <Dialog title="设置" close={close}>
        <div className="panel-body">
          <button className="profile-row" onClick={() => setPanel('profile')}>
            <Avatar user={me} size={50} />
            <span>
              <b>{me.name}</b>
              <small>更换头像</small>
            </span>
            <ChevronRight size={18} />
          </button>
          <div className="rows">
            <Row
              icon={prefs.dark ? <Moon /> : <Sun />}
              label="深色模式"
              onClick={prefs.theme}
              checked={prefs.dark}
            />
            <Row icon={<Settings2 />} label="省流量" onClick={prefs.dataSaver} checked={prefs.compact} />
            <p className="hint">
              {prefs.compact ? '发送时将图片长边缩至 960 像素。' : '发送时将图片长边缩至 1,600 像素。'}
              聊天中只加载缩略图。
            </p>
          </div>
          <div className="rows">
            {client.demo ? (
              <Row
                label={offlineReview ? '预览说明' : '登录或注册'}
                onClick={() => setPanel('connect')}
                icon={<Cloud />}
              />
            ) : (
              <>
                <div className="server-label">
                  <span>当前服务</span>
                  <code>{client.base}</code>
                  <CopyButton value={client.base} fail={setError} />
                </div>
                <Row label="退出登录" icon={<LogOut />} danger onClick={() => setPanel('exit')} />
              </>
            )}
          </div>
          {errorLine}
          <p className="app-version">Ducky Twister（太鸟转转转聊天室） · 0.1.0 内测版</p>
        </div>
      </Dialog>
    )
  if (panel === 'connect')
    return (
      <Dialog title="本机预览" close={close} className="small-dialog">
        <div className="panel-body">
          <p className="desc">这里的成员和历史消息是示例。你发送的内容只在当前预览中可见，离开后会清空。</p>
          {!offlineReview && (
            <button className="primary" onClick={logout}>
              <Cloud size={18} />
              连接服务
            </button>
          )}
          <button className="text-btn" onClick={close}>
            继续预览
          </button>
        </div>
      </Dialog>
    )
  if (panel === 'exit')
    return (
      <Dialog title="退出登录？" close={close} className="small-dialog">
        <div className="panel-body">
          <p className="desc">退出后会清除本机草稿和收藏。已发送的聊天记录仍保留在服务端。</p>
          <button className="primary destructive" onClick={logout}>
            退出登录
          </button>
          <button className="text-btn" onClick={close}>
            取消
          </button>
        </div>
      </Dialog>
    )
  if (panel === 'saved' || panel === 'search' || panel === 'album')
    return <HistoryPanel chat={chat} mode={panel} close={close} jump={jump} showPhoto={showPhoto} />
  if (!active) return null
  const room = active
  if (panel === 'info')
    return (
      <Dialog title="房间信息" close={close} className="details">
        <div className="panel-body">
          <div className="identity">
            <Cover id={room.cover} size={66} />
            <h3>{room.name}</h3>
            <small>
              {room.memberCount} 位成员 · {room.onlineCount} 人在线
            </small>
          </div>
          <div className="rows">
            <Row label="邀请成员" icon={<UserRoundPlus />} onClick={() => setPanel('invite')} />
            <Row label="房间相册" icon={<Images />} onClick={() => setPanel('album')} />
            <Row label="搜索聊天记录" icon={<Search />} onClick={() => setPanel('search')} />
            <Row
              label="置顶房间"
              icon={pinned ? <PinOff /> : <Pin />}
              onClick={() => chat.pin(room)}
              checked={pinned}
            />
          </div>
          <div className="member-list">
            {members.map((person) => (
              <div key={person.id}>
                <Avatar user={person} size={33} />
                <b>{person.name}</b>
                {person.id === me.id && <small>我</small>}
                {person.id === room.ownerId && <small>房主</small>}
                <span className={person.online ? 'online' : ''}>{person.online ? '在线' : '离线'}</span>
              </div>
            ))}
          </div>
          {(!owner || room.memberCount === 1) && (
            <Row
              label={owner ? '解散房间' : '退出房间'}
              danger
              icon={<DoorOpen />}
              onClick={() => setPanel('leave')}
            />
          )}
        </div>
      </Dialog>
    )
  if (panel === 'invite')
    return (
      <Dialog title="邀请成员" close={close} back={() => setPanel('info')}>
        <div className="panel-body">
          <div className="identity">
            <Cover id={room.cover} size={58} />
            <h3>{room.name}</h3>
          </div>
          {client.demo ? (
            <>
              <p className="desc">当前是本机预览。登录后创建房间，就能用邀请码和朋友一起聊天。</p>
              {offlineReview ? (
                <button className="primary" onClick={close}>
                  知道了
                </button>
              ) : (
                <button className="primary" onClick={logout}>
                  连接服务
                </button>
              )}
            </>
          ) : (
            <>
              <div className="invite">
                <code>{room.code.match(/.{1,4}/g)?.join(' ')}</code>
                <CopyButton value={room.code} label="复制邀请码" fail={setError} />
              </div>
              <p className="desc">
                让朋友登录同一服务，在「加入房间」输入邀请码。持码者可以看到房间历史，请只分享给信任的人。
              </p>
              <div className="server-label">
                <span>服务地址</span>
                <code>{client.base}</code>
                <CopyButton value={client.base} label="复制服务地址" fail={setError} />
              </div>
              {owner && (
                <button className="text-btn" onClick={() => setPanel('rotate')}>
                  <RefreshCw size={16} />
                  更换邀请码
                </button>
              )}
            </>
          )}
          {errorLine}
        </div>
      </Dialog>
    )
  const rotate = panel === 'rotate'
  const action = rotate ? '更换邀请码' : owner ? '解散房间' : '退出房间'
  return (
    <Dialog title={action + '？'} close={close} className="small-dialog">
      <div className="panel-body">
        <p className="desc">
          {rotate
            ? '旧邀请码将立即失效，已加入的成员不受影响。'
            : owner
              ? '所有消息和图片将永久删除，无法恢复。'
              : '你将无法继续收发这个房间的消息。重新加入需要有效的邀请码。'}
        </p>
        {errorLine}
        <button
          className={'primary' + (rotate ? '' : ' destructive')}
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (rotate) {
                const updated = await client.rotate(room.id)
                chat.open(updated)
                setPanel('invite')
                notice('邀请码已更换')
              } else {
                await client.leave(room.id)
                chat.select(0)
                close()
                await chat.refresh()
              }
            })
          }
        >
          {busy ? <Spinner /> : action}
        </button>
        <button className="text-btn" onClick={close}>
          取消
        </button>
      </div>
    </Dialog>
  )
}

function HistoryPanel({
  chat,
  mode,
  close,
  jump,
  showPhoto,
}: {
  chat: Rooms
  mode: 'search' | 'saved' | 'album'
  close: () => void
  jump: (m: Message) => void
  showPhoto: (m: Message) => void
}) {
  const photos = mode === 'album',
    book = mode === 'saved'
  const [q, setQ] = useState('')
  const [result, setResult] = useState<Message[]>([]),
    [more, setMore] = useState(false),
    [busy, setBusy] = useState(false)
  const [before, older] = useState<number>(),
    [error, setError] = useState('')
  const { active, client, saved } = chat
  useEffect(() => {
    if (book || !active) return
    let alive = true
    const timer = setTimeout(
      async () => {
        setBusy(true)
        setError('')
        try {
          const page = await client.history(active.id, {
            limit: 30,
            q: q.trim(),
            images: photos ? 1 : undefined,
            before,
          })
          if (alive) {
            setMore(page.more)
            setResult((old) => [...(before ? old : []), ...page.messages.slice().reverse()])
          }
        } catch (e) {
          if (alive) setError(errorText(e))
        } finally {
          if (alive) setBusy(false)
        }
      },
      q ? 200 : 0,
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [active?.id, client, book, q, before, photos])
  const items = book
    ? saved.filter(
        (m) =>
          (m.user.name + ' ' + m.text).toLowerCase().includes(q.trim().toLowerCase()) &&
          chat.rooms.some((r) => r.id === m.roomId),
      )
    : result
  return (
    <Dialog
      className="history-dialog"
      title={photos ? '房间相册' : book ? '我的收藏' : '搜索消息'}
      close={close}
    >
      <div className="panel-body">
        {!photos && (
          <SearchField
            placeholder={book ? '搜索我的收藏' : '搜索房间内的消息'}
            value={q}
            change={(v) => {
              setQ(v)
              older(undefined)
            }}
            auto
          />
        )}
        {book && <p className="hint">仅保存在当前设备，退出登录后清空。</p>}
        {error && <p className="error">{error}</p>}
        <div className={photos ? 'album' : 'found'}>
          {items.map((m) =>
            photos ? (
              <PhotoView key={m.id} message={m} client={client} open={() => showPhoto(m)} />
            ) : (
              <div key={m.id} className="found-row">
                <button onClick={() => jump(m)}>
                  <Avatar user={m.user} size={34} />
                  <span>
                    <b>{m.user.name}</b>
                    <small>
                      {book ? chat.rooms.find((r) => r.id === m.roomId)?.name + ' · ' : ''}
                      {day(m.createdAt)} {time(m.createdAt)}
                    </small>
                    <span>{excerpt(m)}</span>
                  </span>
                </button>
                {book && (
                  <IconButton label="取消收藏" onClick={() => chat.bookmark(m)}>
                    <Bookmark fill="currentColor" size={17} />
                  </IconButton>
                )}
              </div>
            ),
          )}
        </div>
        {!items.length && !busy && !error && (
          <Empty
            icon={photos ? <Images /> : book ? <Bookmark /> : <Search />}
            title={q ? '没有找到相关消息' : photos ? '还没有图片' : book ? '还没有收藏' : '还没有消息'}
          />
        )}
        {busy ? (
          <div className="loading">
            <Spinner />
          </div>
        ) : (
          more && (
            <button className="text-btn" onClick={() => older(items.at(-1)?.id)}>
              加载更多
            </button>
          )
        )}
      </div>
    </Dialog>
  )
}

export function Lightbox({ chat, message, close }: { chat: Rooms; message: Message; close: () => void }) {
  const saved = chat.saved.some((m) => m.id === message.id)
  return (
    <Dialog
      title={message.user.name + ' · ' + day(message.createdAt) + ' ' + time(message.createdAt)}
      close={close}
      className="lightbox"
    >
      <PhotoView large client={chat.client} message={message} open={close} />
      <div className="photo-footer">
        <span>
          {message.image!.width} × {message.image!.height} · {bytes(message.image!.bytes)}
        </span>
        <button className="text-btn" onClick={() => chat.bookmark(message)}>
          {saved ? <Check size={17} /> : <Bookmark size={17} />}
          {saved ? '已收藏' : '收藏'}
        </button>
      </div>
    </Dialog>
  )
}
