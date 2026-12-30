import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Bell, EyeOff, Moon, Power, Keyboard, PanelTop, Monitor } from 'lucide-react'
import {
  cache,
  excerpt,
  portrait,
  errorText,
  type Presence,
  type Incoming,
  type Message,
  type User,
} from './model'
import type { Rooms } from './useRooms'
import { host } from './WindowChrome'
import { Dialog, Row } from './ui'
import { sendTray, trayState, reading, background, useTray, type Tray } from './visibility'
import { useLocale, t } from './i18n'
import { Language } from './Language'
import { play } from './sounds'
import './background.css'

const defaults = { desktop: true, private: false, mention: true, quiet: false, start: '22:00', end: '08:00' }
function silent(p: typeof defaults) {
  if (!p.quiet) return false
  const clock = new Date().toTimeString().slice(0, 5)
  return p.start < p.end ? clock >= p.start && clock < p.end : clock >= p.start || clock < p.end
}
const portraits = new Map<string, string>()
async function icon(user: User) {
  const key = user.id + ':' + user.avatar + ':' + user.avatarVersion
  if (portraits.has(key)) return portraits.get(key)
  try {
    const img = new Image()
    img.src =
      Array.from(document.querySelectorAll<HTMLImageElement>('img.avatar[data-user]')).find(
        (x) => x.dataset.user === String(user.id) && x.complete,
      )?.src || portrait(user.avatar)
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')!
    ctx.beginPath()
    ctx.arc(32, 32, 32, 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(img, 0, 0, 64, 64)
    const data = canvas.toDataURL()
    if (portraits.size >= 24) portraits.delete(portraits.keys().next().value!)
    portraits.set(key, data)
    return data
  } catch {
    return undefined
  }
}
type Props = {
  chat: Rooms
  logout: () => void
  settings: () => void
  jump: (m: Pick<Message, 'id' | 'roomId'>) => void
}
export function useBackgroundService({ chat, logout, settings, jump }: Props) {
  const { client, status, me, active, link, listeners, notice } = chat
  const locale = useLocale()
  const key = client.key + 'notify'
  const [prefs, setPrefs] = useState(() => ({ ...defaults, ...cache.get(key, {}) }))
  const [presence, setPresence] = useState<Presence>({
    status: 'online',
    dnd: cache.get(client.key + 'dnd', false),
  })
  const last = useRef(0)
  const rooms = useRef(chat.rooms)
  rooms.current = chat.rooms
  const unread = chat.rooms.reduce((n, r) => n + (r.dnd || r.hidden ? 0 : r.unread), 0)
  const jumps = useRef(new Map<number, number>())
  const seq = useRef(0)
  const latest = useRef({ prefs, presence, settings, logout, jump, active })
  latest.current = { prefs, presence, settings, logout, jump, active }
  const prefsPatch = (patch: Partial<typeof defaults>) =>
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      cache.set(key, next)
      return next
    })
  function update(p: Presence) {
    setPresence({ status: p.status, dnd: p.dnd })
    cache.set(client.key + 'dnd', p.dnd)
    latest.current.presence = p
  }
  async function change(patch: Partial<Presence>) {
    const n = ++seq.current
    try {
      if (!client.imV3) {
        if (patch.status) return notice('当前服务暂不支持设置在线状态')
        update({ ...latest.current.presence, ...patch })
      } else {
        const result = await client.presence(patch)
        if (n === seq.current) update(result)
      }
    } catch (e) {
      notice(errorText(e))
      sendTray('get')
    }
  }
  useEffect(() => {
    sendTray('state', {
      lang: locale,
      account: me.name,
      online: status === 'up',
      unread,
      notifications: prefs.desktop,
      dnd: presence.dnd,
    })
  }, [locale, me.name, status, unread, prefs.desktop, presence.dnd])
  useEffect(() => {
    if (status !== 'up' || !client.imV3) return
    const n = ++seq.current
    void client
      .presence()
      .then((p) => {
        if (n === seq.current) update(p)
      })
      .catch(() => {})
    let sent = 0
    const activity = () => {
      if (background() || Date.now() - sent < 60000) return
      sent = Date.now()
      link.current?.activity(false)
    }
    const events = ['pointerdown', 'keydown', 'pointermove', 'wheel']
    events.forEach((e) => window.addEventListener(e, activity, { passive: true }))
    activity()
    return () => {
      seq.current++
      events.forEach((e) => window.removeEventListener(e, activity))
    }
  }, [client, status, link, chat.revision])
  useEffect(() => {
    let alive = true,
      timer = 0,
      ticket = 0
    const action = (event: Event) => {
      const { action, id, value } = (event as CustomEvent).detail
      const state = latest.current
      if (action === 'logout') state.logout()
      if (action === 'settings') state.settings()
      if (action === 'jump' && state.active && Number.isSafeInteger(id) && id > 0)
        state.jump({ roomId: jumps.current.get(id) ?? state.active.id, id })
      if (action === 'notifications') prefsPatch({ desktop: !!value })
      if (action === 'dnd') void change({ dnd: !!value })
    }
    function receive(e: Incoming) {
      if (e.type === 'myPresence') {
        seq.current++
        update(e)
        return
      }
      if (
        e.type === 'blocks' ||
        e.type === 'accountDeleted' ||
        e.type === 'down' ||
        (e.type === 'recall' && e.message.id === last.current)
      ) {
        ticket++
        clearTimeout(timer)
      }
      if (e.type !== 'message' || e.message.id <= last.current) return
      const m = e.message
      last.current = m.id
      if (m.recalled || m.user.id === client.user.id) return
      const mention = m.mentions?.some((x) => x.userId === client.user.id) === true
      const room = rooms.current.find((r) => r.id === m.roomId)
      if (!room || room.dnd || room.hidden) return
      const allowed = () =>
        rooms.current.some((r) => r.id === m.roomId && !r.dnd && !r.hidden) &&
        !latest.current.presence.dnd &&
        !silent(latest.current.prefs)
      if (!allowed()) return
      play(mention ? 'mention' : 'incoming')
      if (!host || reading() || !latest.current.prefs.desktop || (mention && !latest.current.prefs.mention))
        return
      const request = ++ticket
      clearTimeout(timer)
      timer = window.setTimeout(async () => {
        const avatar =
          !room.isPlaza || latest.current.prefs.private || trayState().privacy ? undefined : await icon(m.user)
        if (!alive || request !== ticket || reading() || !allowed() || !latest.current.prefs.desktop) return
        jumps.current.set(m.id, m.roomId)
        if (jumps.current.size > 32) jumps.current.delete([...jumps.current.keys()][0])
        const hide = !room.isPlaza || latest.current.prefs.private || trayState().privacy
        sendTray('notify', {
          id: m.id,
          mention,
          private: hide,
          avatar: hide ? undefined : avatar,
          sender: hide ? '' : m.user.name,
          summary: hide ? '' : excerpt(m).replace(/\s+/g, ' ').slice(0, 110),
        })
      }, 160)
    }
    listeners.current.add(receive)
    window.addEventListener('tray-action', action)
    return () => {
      alive = false
      clearTimeout(timer)
      listeners.current.delete(receive)
      window.removeEventListener('tray-action', action)
      portraits.clear()
    }
  }, [listeners, client])
  return { presence, prefs, change, prefsPatch, advanced: !!client.imV3 }
}
export const BackgroundContext = createContext<ReturnType<typeof useBackgroundService> | null>(null)
export function General({ back, close }: { back: () => void; close: () => void }) {
  const tray = useTray()
  const { prefs, presence, change, prefsPatch, advanced } = useContext(BackgroundContext)!
  const apply = (patch: Partial<Tray>) => sendTray('settings', patch)
  return (
    <Dialog title="通用设置" back={back} close={close} className="preferences general">
      <div className="panel-body">
        <div className="rows">
          <Language />
          <label className="lang-picker">
            <span>在线状态</span>
            <select
              disabled={!advanced}
              value={presence.status}
              onChange={(e) => void change({ status: e.target.value as Presence['status'] })}
            >
              <option value="online">在线</option>
              <option value="away">离开</option>
              <option value="busy">忙碌</option>
              <option value="invisible">隐身</option>
            </select>
          </label>
          {!advanced && <p className="hint">当前服务暂不支持设置在线状态</p>}
          <Row
            icon={<Moon />}
            label="免打扰模式"
            checked={presence.dnd}
            onClick={() => void change({ dnd: !presence.dnd })}
          />
          <Row
            icon={<Moon />}
            label="定时免打扰"
            checked={prefs.quiet}
            onClick={() => prefsPatch({ quiet: !prefs.quiet })}
          />
          {prefs.quiet && (
            <div className="quiet-time">
              <input
                type="time"
                aria-label="开始时间"
                value={prefs.start}
                onChange={(e) => {
                  if (e.target.value) prefsPatch({ start: e.target.value })
                }}
              />{' '}
              –{' '}
              <input
                type="time"
                aria-label="结束时间"
                value={prefs.end}
                onChange={(e) => {
                  if (e.target.value) prefsPatch({ end: e.target.value })
                }}
              />
            </div>
          )}
        </div>
        {host ? (
          <>
            <div className="rows">
              <Row
                icon={<Bell />}
                label="桌面通知"
                checked={prefs.desktop}
                onClick={() => prefsPatch({ desktop: !prefs.desktop })}
              />
              <Row
                icon={<EyeOff />}
                label="隐藏通知内容"
                checked={prefs.private}
                onClick={() => prefsPatch({ private: !prefs.private })}
              />
              <Row
                icon={<Bell />}
                label="@ 桌面提醒"
                checked={prefs.mention}
                onClick={() => prefsPatch({ mention: !prefs.mention })}
              />
            </div>
            <div className="rows">
              <Row
                icon={<Power />}
                label="开机自动启动"
                checked={tray.autoStart}
                onClick={() => apply({ autoStart: !tray.autoStart })}
              />
              <Row
                icon={<Monitor />}
                label="启动后隐藏至托盘"
                checked={tray.startHidden}
                onClick={() => apply({ startHidden: !tray.startHidden })}
              />
              <Row
                icon={<PanelTop />}
                label="恢复窗口位置和尺寸"
                checked={tray.restoreBounds}
                onClick={() => apply({ restoreBounds: !tray.restoreBounds })}
              />
              <Row
                icon={<Keyboard />}
                label="老板键"
                detail="Ctrl + Alt + D"
                checked={tray.bossKey}
                onClick={() => apply({ bossKey: !tray.bossKey })}
              />
              <label className="lang-picker">
                <span>关闭窗口时</span>
                <select
                  value={tray.closeMode}
                  onChange={(e) => apply({ closeMode: e.target.value as Tray['closeMode'] })}
                >
                  <option value="tray">隐藏至托盘</option>
                  <option value="exit">退出应用</option>
                  <option value="ask">每次询问</option>
                </select>
              </label>
            </div>
          </>
        ) : (
          <p className="hint">{t('暂未接入系统离线推送')}</p>
        )}
      </div>
    </Dialog>
  )
}
