import { General } from './Background'
import { brand, t, number } from './i18n'
import { useEffect, useState } from 'react'
import {
  AtSign,
  Bell,
  Bookmark,
  Check,
  ChevronRight,
  CircleUserRound,
  Info,
  ShieldBan,
  ShieldCheck,
  Images,
  LogOut,
  Moon,
  Settings2,
  Sun,
  Volume2,
} from 'lucide-react'
import { bytes, day, errorText, excerpt, time, version, type Message } from './model'
import { AccountPanel } from './Account'
import { BlockPanel, ModerationPanel } from './Governance'
import { UpdatePanel } from './UpdatePanel'
import type { Rooms } from './useRooms'
import { Avatar, Dialog, Empty, IconButton, PhotoView, Row, SearchField, Spinner } from './ui'
import { ProfileFields, initialDetails, validDetails } from './Profile'
import { RepliesPanel, SearchPanel } from './Search'
import { VoicePlayer } from './Voice'

export type Panel =
  | 'info'
  | 'search'
  | 'replies'
  | 'album'
  | 'settings'
  | 'general'
  | 'profile'
  | 'saved'
  | 'exit'
  | 'account'
  | 'blocks'
  | 'moderation'
  | 'updates'
export type Prefs = {
  dark: boolean
  theme: () => void
  compact: boolean
  dataSaver: () => void
  notifications: boolean
  alerts: () => void
  mentions: boolean
  mentionAlerts: () => void
  effects: boolean
  sounds: () => void
}
type Props = {
  chat: Rooms
  panel: Panel
  setPanel: (p?: Panel) => void
  prefs: Prefs
  logout: () => void
  jump: (m: Message) => void
  showPhoto: (m: Message) => void
  replyMessage?: Message
}
export function OnlineList({ chat }: { chat: Rooms }) {
  const { members, me, active, status } = chat
  const [filter, find] = useState('')
  const up = status === 'up'
  const roster = up ? members : undefined
  const people = roster?.filter((m) => m.name.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <section className="people" aria-label="在线成员">
      <div className="people-heading">在线成员{up && active && <span>{number(active.onlineCount)}</span>}</div>
      {((roster?.length || 0) > 8 || filter) && (
        <SearchField value={filter} change={find} placeholder="搜索在线成员" />
      )}
      <div className="member-list">
        {people?.map((person) => (
          <div key={person.id}>
            <span
              className="online-face"
              data-state={person.status || 'online'}
              title={
                person.dnd
                  ? t('免打扰模式')
                  : person.status === 'away'
                    ? t('离开')
                    : person.status === 'busy'
                      ? t('忙碌')
                      : t('在线')
              }
            >
              <Avatar user={person} size={37} />
            </span>
            <b>{person.name}</b>
            {person.dnd && <Moon size={13} aria-label="免打扰模式" />}
            {person.id === me.id && <small>我</small>}
          </div>
        ))}
        {!roster && (
          <p className="hint">
            {!up ? (
              status === 'down' ? (
                '正在重连…'
              ) : (
                '正在连接…'
              )
            ) : (
              <button className="text-btn" onClick={() => void chat.reloadMembers()}>
                刷新在线成员
              </button>
            )}
          </p>
        )}
        {!people?.length && filter && roster && <p className="hint">未找到在线成员</p>}
      </div>
    </section>
  )
}
export function Panels({ chat, panel, setPanel, prefs, logout, jump, showPhoto, replyMessage }: Props) {
  const { me, notice } = chat
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [details, fill] = useState(() => initialDetails(me))
  const [cropping, setCropping] = useState(false)
  const close = () => setPanel()
  const back = () => setPanel('settings')
  if (panel === 'search') return <SearchPanel chat={chat} close={close} jump={jump} showPhoto={showPhoto} />
  if (panel === 'replies')
    return replyMessage ? (
      <RepliesPanel
        key={replyMessage.id}
        chat={chat}
        target={replyMessage}
        close={close}
        jump={jump}
        showPhoto={showPhoto}
      />
    ) : null
  if (panel === 'account') return <AccountPanel chat={chat} close={close} logout={logout} />
  if (panel === 'blocks') return <BlockPanel chat={chat} close={close} back={back} />
  if (panel === 'moderation')
    return <ModerationPanel chat={chat} close={close} back={back} showPhoto={showPhoto} />
  if (panel === 'updates') return <UpdatePanel close={close} back={back} />
  if (panel === 'profile')
    return (
      <Dialog title="个人资料" close={close}>
        <form
          className="panel-body"
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy || cropping) return
            setBusy(true)
            try {
              await chat.profile(validDetails(details))
              close()
              notice('个人资料已更新')
            } catch (e) {
              fail(errorText(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          <ProfileFields user={me} value={details} change={fill} editing={setCropping} />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={busy || cropping}>
            {busy ? <Spinner /> : '保存'}
          </button>
        </form>
      </Dialog>
    )
  if (panel === 'general') return <General back={back} close={close} />
  if (panel === 'settings')
    return (
      <Dialog title="设置" close={close} className="preferences">
        <div className="panel-body">
          <button className="profile-row" onClick={() => setPanel('profile')}>
            <Avatar user={me} size={50} />
            <span>
              <b>{me.name}</b>
              <small>编辑个人资料</small>
            </span>
            <ChevronRight size={18} />
          </button>
          <div className="rows">
            <Row icon={<Settings2 />} label="通用设置" onClick={() => setPanel('general')} />
            <Row icon={<Bell />} label="消息提示音" onClick={prefs.alerts} checked={prefs.notifications} />
            <Row icon={<AtSign />} label="@ 提示音" onClick={prefs.mentionAlerts} checked={prefs.mentions} />
            <Row icon={<Volume2 />} label="操作音效" onClick={prefs.sounds} checked={prefs.effects} />
            <Row
              icon={prefs.dark ? <Moon /> : <Sun />}
              label="深色模式"
              onClick={prefs.theme}
              checked={prefs.dark}
            />
            <Row icon={<Settings2 />} label="省流量" onClick={prefs.dataSaver} checked={prefs.compact} />
            <p className="hint">
              发送照片时长边最多 {prefs.compact ? '960' : '1,600'} 像素，点开缩略图后加载大图。
            </p>
          </div>
          <div className="rows">
            <Row label="我的收藏" icon={<Bookmark />} onClick={() => setPanel('saved')} />
            <Row label="相册" icon={<Images />} onClick={() => setPanel('album')} />
            <Row label="账号与安全" icon={<CircleUserRound />} onClick={() => setPanel('account')} />
            <Row label="屏蔽名单" icon={<ShieldBan />} onClick={() => setPanel('blocks')} />
            {me.moderator && (
              <Row label="广场管理" icon={<ShieldCheck />} onClick={() => setPanel('moderation')} />
            )}
            <Row label="版本与更新" icon={<Info />} onClick={() => setPanel('updates')} />
            <Row label="退出登录" icon={<LogOut />} danger onClick={() => setPanel('exit')} />
          </div>
          <p className="app-version">
            {brand()} · {version}
          </p>
        </div>
      </Dialog>
    )
  if (panel === 'exit')
    return (
      <Dialog title="退出登录？" close={close} className="small-dialog">
        <div className="panel-body">
          <p className="desc">退出后会清除本机草稿和收藏，聊天记录仍保留在广场。</p>
          <button className="primary destructive" onClick={logout}>
            退出登录
          </button>
          <button className="text-btn" onClick={close}>
            取消
          </button>
        </div>
      </Dialog>
    )
  if (panel === 'info')
    return (
      <Dialog title="广场" className="details" close={close}>
        <div className="panel-body">
          <p className="hint">广场消息对所有已注册成员可见。</p>
          <OnlineList chat={chat} />
        </div>
      </Dialog>
    )
  return (
    <HistoryPanel
      key={chat.revision}
      chat={chat}
      mode={panel}
      close={close}
      jump={jump}
      showPhoto={showPhoto}
    />
  )
}

function HistoryPanel({
  chat,
  mode,
  close,
  jump,
  showPhoto,
}: Pick<Props, 'chat' | 'jump' | 'showPhoto'> & { mode: 'saved' | 'album'; close: () => void }) {
  const photos = mode === 'album',
    book = mode === 'saved'
  const [q, search] = useState('')
  const [result, setResult] = useState<Message[]>([])
  const [more, paging] = useState(false)
  const [busy, waiting] = useState(true)
  const [before, older] = useState<number>()
  const [error, fail] = useState('')
  const { active, client, saved, recalled, removeSaved, profiles } = chat
  const id = active?.id
  useEffect(() => {
    if (!id) return
    let live = true
    waiting(true)
    const timer = setTimeout(async () => {
      try {
        fail('')
        if (book) {
          const index = new Map<number, Message>()
          for (let i = 0; i < saved.length && live; i += 100) {
            const page = await client.history(id, { ids: saved.slice(i, i + 100).join(',') })
            for (const m of page.messages) if (!m.recalled) index.set(m.id, m)
          }
          if (!live) return
          setResult(saved.map((key) => index.get(key)).filter((m): m is Message => !!m))
          removeSaved(saved.filter((key) => !index.has(key)))
        } else {
          const page = await client.history(id, {
            limit: 30,
            images: 1,
            before,
          })
          if (!live) return
          paging(page.more)
          setResult((old) => [...(before ? old : []), ...page.messages.slice().reverse()])
        }
      } catch (e) {
        if (live) fail(errorText(e))
      } finally {
        if (live) waiting(false)
      }
    }, 0)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, client, book, before, book ? saved : null, removeSaved])
  const items = result
    .filter((m) => !m.recalled && !recalled.has(m.id) && (!book || saved.includes(m.id)))
    .map((m) => ({ ...m, user: profiles.get(m.user.id) || m.user }))
    .filter((m) => !book || (m.user.name + ' ' + m.text).toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <Dialog className="history-dialog" title={photos ? '相册' : '我的收藏'} close={close}>
      <div className="panel-body">
        {!photos && <SearchField placeholder="搜索我的收藏" value={q} auto change={search} />}
        {book && <p className="hint">收藏仅保存在这台设备，退出登录后清空。</p>}
        {error && <p className="error">{error}</p>}
        <div className={photos ? 'album' : 'found'}>
          {items.map((m) =>
            photos ? (
              <PhotoView key={m.id} message={m} client={client} open={() => showPhoto(m)} />
            ) : (
              <div key={m.id} className={m.voice ? 'found-row with-voice' : 'found-row'}>
                <button onClick={() => jump(m)}>
                  <Avatar user={m.user} size={34} />
                  <span>
                    <b>{m.user.name}</b>
                    <small>
                      {day(m.createdAt)} {time(m.createdAt)}
                    </small>
                    <span>{excerpt(m) || (m.voice ? '语音' : '')}</span>
                  </span>
                </button>
                {book && (
                  <IconButton label="取消收藏" onClick={() => chat.bookmark(m)}>
                    <Bookmark fill="currentColor" size={17} />
                  </IconButton>
                )}
                {m.voice && (
                  <div className="search-media">
                    <VoicePlayer message={m} client={client} />
                  </div>
                )}
              </div>
            ),
          )}
        </div>
        {!items.length && !busy && !error && !more && (
          <Empty
            icon={photos ? <Images /> : <Bookmark />}
            title={q ? '没有找到相关消息' : photos ? '还没有图片' : '还没有收藏'}
          />
        )}
        {busy ? (
          <div className="loading">
            <Spinner />
          </div>
        ) : (
          more && (
            <button className="text-btn" onClick={() => older(result.at(-1)?.id)}>
              加载更多
            </button>
          )
        )}
      </div>
    </Dialog>
  )
}
export function Lightbox({ chat, message, close }: { chat: Rooms; message: Message; close: () => void }) {
  const saved = chat.saved.includes(message.id)
  return (
    <Dialog
      title={
        (chat.profiles.get(message.user.id) || message.user).name +
        ' · ' +
        day(message.createdAt) +
        ' ' +
        time(message.createdAt)
      }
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
