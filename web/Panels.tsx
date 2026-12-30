import { LocalStoragePanel } from './LocalStoragePanel'
import { Help } from './Help'
import { ResourcesViewer } from './ResourcesViewer'
import { GlassControl } from './GlassControl'
import { PrivacyPanel } from './Privacy'
import { useSocial } from './Social'
import { avatarDrag, surprise } from './Workspace'
import { cache } from './model'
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
  HardDrive,
  Info,
  ShieldBan,
  ShieldCheck,
  Images,
  LogOut,
  MessageCircleMore,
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
import { FileCard } from './FileCard'
import { Resources } from './Resources'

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
  | 'storage'
  | 'privacy'
  | 'help'
  | 'appearance'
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
function feedback() {
  window.dispatchEvent(new Event('ducky-feedback'))
}
export function OnlineList({ chat }: { chat: Rooms }) {
  const social = useSocial()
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
          <div
            key={person.id}
            role={chat.client.imV5 ? 'button' : undefined}
            tabIndex={chat.client.imV5 ? 0 : undefined}
            draggable
            onDragStart={(e) => avatarDrag(e, person.id)}
            onClick={() => chat.client.imV5 && social.profile(person)}
            onKeyDown={(e) => {
              if (chat.client.imV5 && e.key === 'Enter') social.profile(person)
            }}
          >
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
  const social = useSocial()
  const [editAvatar] = useState(me.avatarVersion ?? null)
  const [eggs, setEggs] = useState(() => cache.get(chat.client.key + 'eggs', true))
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [details, fill] = useState(() => initialDetails(me))
  const [cropping, setCropping] = useState(false)
  const close = () => setPanel()
  const back = () => setPanel('settings')
  if (panel === 'help') return <Help close={close} back={back} />
  if (panel === 'storage')
    return (
      <LocalStoragePanel
        key={chat.client.key}
        account={chat.client.key}
        close={close}
        back={back}
        onMigrated={() => {
          // Reuse the foreground catch-up path, including message ID deduplication.
          for (const listener of chat.listeners.current) listener({ type: 'ready' })
        }}
      />
    )
  if (panel === 'privacy')
    return <PrivacyPanel jump={jump} rooms={chat.rooms} client={chat.client} close={close} back={back} account={() => setPanel('account')} />
  if (panel === 'appearance')
    return (
      <Dialog title="外观与交互" close={close} back={back}>
        <div className="panel-body">
          <Row icon={<Sun />} label="深色模式" checked={prefs.dark} onClick={prefs.theme} />
          <GlassControl />
          <Row icon={<Volume2 />} label="操作音效" checked={prefs.effects} onClick={prefs.sounds} />
          <Row
            icon={<Info />}
            label="小鸟彩蛋"
            checked={eggs}
            onClick={() => {
              cache.set(chat.client.key + 'eggs', !eggs)
              setEggs(!eggs)
            }}
          />
        </div>
      </Dialog>
    )
  if (panel === 'album') return <Resources key={chat.revision} chat={chat} close={close} jump={jump} />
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
              const data = validDetails(details)
              await chat.profile({
                ...data,
                ...(chat.client.imV5 && data.avatarData ? { expectedAvatarVersion: editAvatar } : {}),
              })
              close()
              notice('个人资料已更新')
            } catch (e) {
              fail(errorText(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          {chat.client.imV5 && (
            <button
              className="text-btn"
              type="button"
              onClick={() => {
                close()
                social.profile(me)
              }}
            >
              我的互动
            </button>
          )}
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
            {chat.client.imV5 && (
              <>
                <Row
                  icon={<Settings2 />}
                  label="社交与隐私"
                  onClick={() => {
                    close()
                    social.privacy()
                  }}
                />
                <Row icon={<ShieldCheck />} label="隐私与数据" onClick={() => setPanel('privacy')} />
              </>
            )}
            <Row icon={<HardDrive />} label="存储与数据" onClick={() => setPanel('storage')} />
            <Row label="外观与交互" icon={<Sun />} onClick={() => setPanel('appearance')} />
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
            <Row icon={<Info />} label="帮助与使用手册" onClick={() => setPanel('help')} />
            <Row label="版本与更新" icon={<Info />} onClick={() => setPanel('updates')} />
            <Row label={t('反馈问题')} icon={<MessageCircleMore />} onClick={feedback} />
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
          <p className="desc">退出后清除本机草稿，云端记录不受影响。</p>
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
  return <SavedPanel key={chat.revision} chat={chat} close={close} jump={jump} />
}

function SavedPanel({ chat, close, jump }: Pick<Props, 'chat' | 'jump'> & { close: () => void }) {
  const [q, search] = useState('')
  const [result, setResult] = useState<Message[]>([])
  const [busy, waiting] = useState(true)
  const [error, fail] = useState('')
  const { active, client, saved, recalled, removeSaved, profiles } = chat
  const id = active?.id
  useEffect(() => {
    if (!saved.length) {
      const timer = setTimeout(() => surprise('peek'), 300)
      return () => clearTimeout(timer)
    }
  }, [saved.length])
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    waiting(true)
    async function load() {
      try {
        fail('')
        const index = new Map<number, Message>()
        for (let i = 0; i < saved.length && !controller.signal.aborted; i += 100) {
          const page = await client.history(id!, { ids: saved.slice(i, i + 100).join(',') }, controller.signal)
          for (const m of page.messages) if (!m.recalled) index.set(m.id, m)
        }
        if (controller.signal.aborted) return
        setResult(saved.map((key) => index.get(key)).filter((m): m is Message => !!m))
        removeSaved(saved.filter((key) => !index.has(key)))
      } catch (e) {
        if (!controller.signal.aborted) fail(errorText(e))
      } finally {
        if (!controller.signal.aborted) waiting(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [id, client, saved, removeSaved])
  const items = result
    .filter((m) => !m.recalled && !recalled.has(m.id) && saved.includes(m.id))
    .map((m) => ({ ...m, user: profiles.get(m.user.id) || m.user }))
    .filter((m) =>
      (m.user.name + ' ' + m.text + ' ' + (m.document?.name || ''))
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
    )
  return (
    <Dialog className="history-dialog" title="我的收藏" close={close}>
      <div className="panel-body">
        <SearchField placeholder="搜索我的收藏" value={q} auto change={search} />
        <p className="hint">
          {client.imV5
            ? t('仅显示当前会话的收藏，原消息失效后无法查看。')
            : t('收藏仅保存在这台设备，退出登录后清空。')}
        </p>
        {error && <p className="error">{error}</p>}
        <div className="found">
          {items.map((m) => (
            <div key={m.id} className={m.voice || m.document ? 'found-row with-voice' : 'found-row'}>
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
              <IconButton label="取消收藏" onClick={() => chat.bookmark(m)}>
                <Bookmark fill="currentColor" size={17} />
              </IconButton>
              {m.voice && (
                <div className="search-media">
                  <VoicePlayer message={m} client={client} />
                </div>
              )}
              {m.document && (
                <div className="search-media">
                  <FileCard message={m} client={client} />
                </div>
              )}
            </div>
          ))}
        </div>
        {!items.length && !busy && !error && (
          <Empty icon={<Bookmark />} title={q ? '没有找到相关消息' : '还没有收藏'} />
        )}
        {busy && (
          <div className="loading">
            <Spinner />
          </div>
        )}
      </div>
    </Dialog>
  )
}
export function Lightbox({ chat, message, close }: { chat: Rooms; message: Message; close: () => void }) {
  const saved = chat.saved.includes(message.id)
  const [images, setImages] = useState<Message[]>([])
  const [current, select] = useState(message)
  useEffect(() => {
    let live = true
    if (chat.client.imV5 && message.roomId === chat.active?.id)
      void chat.client
        .history(message.roomId, { around: message.id, limit: 64 })
        .then((page) => {
          if (live) setImages(page.messages.filter((m) => m.image && !m.recalled))
        })
        .catch(() => {})
    return () => {
      live = false
    }
  }, [chat.client, message.id, message.roomId, chat.active?.id])
  useEffect(() => {
    if (chat.recalled.has(current.id)) close()
  }, [chat.recalled, current.id, close])
  if (chat.client.imV5 && message.roomId === chat.active?.id) {
    const list = images.filter((m) => !chat.recalled.has(m.id))
    const i = list.findIndex((m) => m.id === current.id)
    return (
      <ResourcesViewer
        key={current.id}
        chat={chat}
        message={current}
        close={close}
        previous={i > 0 ? () => select(list[i - 1]) : undefined}
        next={i >= 0 && i + 1 < list.length ? () => select(list[i + 1]) : undefined}
        jump={(m) => {
          close()
          window.dispatchEvent(new CustomEvent('ducky-locate', { detail: m.id }))
        }}
      />
    )
  }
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
