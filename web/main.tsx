import { checkPolicy, usePolicy, allowed, canUseOffline } from './compat'
import { VaultRecovery } from './LocalStoragePanel'
import { loadLocalAccount, detachLocalAccount, vaultSupported } from './localVault'
import { Guide } from './Guide'
import { SocialProvider, SocialRail, SocialActions } from './Social'
import { ConsentGate } from './Privacy'
import { ResizeGrip, avatarDrag, EggLayer, surprise } from './Workspace'
import { releaseQueue } from './Outbox'
import { forgetDraft } from './Composer'
import { TicketPanel } from './TicketPanel'
import { bootstrapService, independent } from './githubFeed'
import { UpdatePanel, useUpdateNotice } from './UpdatePanel'
import { brand, useLocale, t } from './i18n'
import { BackgroundContext, useBackgroundService } from './Background'
import { sendTray, useBackground } from './visibility'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Bell, BellOff, CloudOff, Settings2 } from 'lucide-react'
import { cache, defaultServer, errorText, normalizeServer, params, type Message, type Session } from './model'
import { Remote, RequestError } from './remote'
import { captionEvents, setWindowMode, WindowChrome } from './WindowChrome'
import { Access } from './Access'
import { Avatar, AvatarClient, IconButton, Logo, Spinner } from './ui'
import { useRooms } from './useRooms'
import { Conversation } from './Conversation'
import { Panels, Lightbox, OnlineList, type Panel, type Prefs } from './Panels'
import { play, unlockAudio, installFeedback } from './sounds'
import './style.css'
import './panels.css'
import './mobile.css'
import './auth.css'
import './plaza.css'
import './safety.css'
import './glass.css'
import './workspace.css'

let appearance: MessagePort | undefined
if (location.origin === 'https://localhost' && params.get('native') === 'android') {
  window.addEventListener('message', (e) => {
    if (e.data !== 'duckytwister-appearance' || !e.ports[0]) return
    appearance?.close()
    appearance = e.ports[0]
    appearance.postMessage(document.documentElement.dataset.theme || 'light')
  })
}
// Previously shared preview URLs enter the same authenticated app.
if (params.has('preview')) {
  const url = new URL(location.href)
  url.searchParams.delete('preview')
  history.replaceState({}, '', url)
}
function Chat({
  client,
  expired,
  logout,
  notice,
  prefs,
}: {
  client: Remote
  expired: () => void
  logout: () => void
  notice: (s: string) => void
  prefs: Prefs
}) {
  const chat = useRooms(client, expired, notice)
  const { active, me, loading, error } = chat
  const [panel, setPanel] = useState<Panel>()
  const [consent, allow] = useState(false)
  const [tickets, setTickets] = useState(false)
  useEffect(() => {
    function showTickets() {
      setPanel(undefined)
      showPhoto(undefined)
      setTickets(true)
    }
    window.addEventListener('ducky-feedback', showTickets)
    return () => window.removeEventListener('ducky-feedback', showTickets)
  }, [])
  const [photo, showPhoto] = useState<Message>()
  const [replyMessage, setReplyMessage] = useState<Message>()
  const [jump, setJump] = useState<Pick<Message, 'roomId' | 'id'>>()
  const locale = useLocale()
  const bg = useBackgroundService({
    chat,
    logout,
    settings: () => {
      showPhoto(undefined)
      setPanel('general')
    },
    jump: (m) => {
      showPhoto(undefined)
      setPanel(undefined)
      if (m.roomId !== active?.id) void chat.switchRoom(m.roomId)
      setJump(m)
    },
  })
  useLayoutEffect(() => setWindowMode('plaza'), [])
  const clearJump = useCallback(() => setJump(undefined), [])
  useEffect(() => {
    document.title =
      (active?.unread ? '(' + active.unread + ') ' : '') +
      (active?.isPlaza ? t('广场') : t('会话')) +
      ' · ' +
      brand()
    return () => {
      document.title = brand()
    }
  }, [active?.unread, active?.isPlaza, locale])
  useEffect(() => {
    const search = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if ((e.ctrlKey || e.metaKey) && ['k', 'f'].includes(e.key.toLowerCase()) && active) {
        e.preventDefault()
        setPanel('search')
      }
    }
    window.addEventListener('keydown', search)
    return () => window.removeEventListener('keydown', search)
  }, [active?.id])
  useLayoutEffect(() => {
    showPhoto(undefined)
    setJump(undefined)
    setReplyMessage(undefined)
    setPanel((p) => (p === 'replies' ? undefined : p))
  }, [chat.revision, chat.localCutoff])
  useLayoutEffect(() => {
    setPanel(undefined)
    showPhoto(undefined)
    setReplyMessage(undefined)
  }, [active?.id])
  useEffect(() => {
    const revoke = (e: Event) => {
      const data = (e as CustomEvent).detail
      if (data.client === client) {
        releaseQueue(client, data.id)
        forgetDraft(client, data.id)
      }
    }
    window.addEventListener('ducky-revoke', revoke)
    return () => window.removeEventListener('ducky-revoke', revoke)
  }, [client])
  useEffect(() => {
    if (photo && chat.recalled.has(photo.id)) showPhoto(undefined)
  }, [chat.recalled, photo])
  return (
    <BackgroundContext.Provider value={bg}>
      <AvatarClient.Provider value={client}>
        <SocialProvider chat={chat}>
          <main className="shell" data-connection={chat.status}>
            <aside className="roster">
              <header
                className="club-brand"
                {...captionEvents}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('application/x-ducky-user')) e.preventDefault()
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (Number(e.dataTransfer.getData('application/x-ducky-user')) === me.id) surprise('home')
                }}
              >
                <Logo size={36} />
                <h1>{brand()}</h1>
              </header>
              <ResizeGrip />
              <SocialActions />
              {client.imV5 ? (
                <SocialRail plazaRoster={<OnlineList chat={chat} />} />
              ) : (
                <OnlineList chat={chat} />
              )}
              <footer>
                <button
                  draggable
                  onDragStart={(e) => avatarDrag(e, me.id)}
                  className="my-profile"
                  aria-label="个人资料"
                  onClick={() => setPanel('profile')}
                >
                  <Avatar user={me} size={38} />
                  <b>{me.name}</b>
                </button>
                <IconButton
                  label={prefs.notifications ? '关闭消息提示音' : '开启消息提示音'}
                  onClick={prefs.alerts}
                >
                  {prefs.notifications ? <Bell /> : <BellOff />}
                </IconButton>
                <IconButton label="设置" onClick={() => setPanel('settings')}>
                  <Settings2 />
                </IconButton>
              </footer>
            </aside>
            {active ? (
              <Conversation
                key={active.id + ':' + (active.floor || 0) + ':' + chat.localCutoff}
                chat={chat}
                compact={prefs.compact}
                replies={(m) => {
                  setReplyMessage(m)
                  setPanel('replies')
                }}
                panel={setPanel}
                showPhoto={showPhoto}
                jump={jump}
                clearJump={clearJump}
              />
            ) : (
              <section className="blank">
                {loading ? (
                  <Spinner />
                ) : (
                  <>
                    <CloudOff />
                    <p>{error || '连接中断'}</p>
                    <button
                      className="text-btn"
                      onClick={() => {
                        chat.link.current?.retry()
                        void chat.refresh()
                      }}
                    >
                      重新连接
                    </button>
                    <button className="text-btn" onClick={logout}>
                      切换账号
                    </button>
                  </>
                )}
              </section>
            )}
            {tickets && <TicketPanel chat={chat} close={() => setTickets(false)} />}
            {panel && (
              <Panels
                key={panel}
                chat={chat}
                replyMessage={replyMessage}
                panel={panel}
                setPanel={setPanel}
                prefs={prefs}
                logout={logout}
                jump={(m) => {
                  setPanel(undefined)
                  if (m.roomId !== active?.id) void chat.switchRoom(m.roomId)
                  setJump(m)
                }}
                showPhoto={showPhoto}
              />
            )}
            {photo && !chat.recalled.has(photo.id) && (
              <Lightbox chat={chat} message={photo} close={() => showPhoto(undefined)} />
            )}
            <EggLayer chat={chat} />
            {(consent || !client.imV5) && <Guide />}
            {client.imV5 && chat.status === 'up' && (
              <ConsentGate notice={notice} onReady={() => allow(true)} client={client} logout={logout} />
            )}
          </main>
        </SocialProvider>
      </AvatarClient.Provider>
    </BackgroundContext.Provider>
  )
}

function cachedSession() {
  cache.remove('base')
  const value = cache.get<Session | null>('session', null)
  if (!value?.token || !value.user?.id) return
  try {
    // Never present a credential to a host selected by a previous build.
    if (normalizeServer(value.base) !== defaultServer) throw Error()
    const session = { ...value, base: defaultServer }
    return { remote: new Remote(session), session }
  } catch {
    cache.remove('session')
    return
  }
}
function App() {
  const locale = useLocale()
  const [client, setClient] = useState<Remote>()
  useEffect(() => {
    if (!client) {
      document.title = brand()
      sendTray('state', {
        lang: locale,
        account: '',
        online: false,
        unread: 0,
        notifications: true,
        dnd: false,
      })
    }
  }, [client, locale])
  const [pending, resume] = useState(cachedSession)
  const [incomplete, complete] = useState<Session>()
  const [dark, toggle] = useState(() =>
    params.has('theme') ? params.get('theme') === 'dark' : cache.get('dark', false),
  )
  const [compact, compress] = useState(cache.get('compact', false))
  const [notifications, alert] = useState(cache.get('notifications', true))
  const [mentions, setMentions] = useState(cache.get('mentions', true))
  const [effects, fx] = useState(cache.get('effects', true))
  const [issue, setIssue] = useState('')
  const [retry, again] = useState(0)
  const [toast, setToast] = useState('')
  const timeout = useRef(0)
  const notice = useCallback((text: string) => {
    clearTimeout(timeout.current)
    setToast(text)
    timeout.current = window.setTimeout(() => setToast(''), 2200)
  }, [])
  useUpdateNotice(notice)
  const [updates, showUpdates] = useState(false)
  const openUpdates = independent ? () => showUpdates(true) : undefined
  const hideUpdates = () => showUpdates(false)
  const prefs: Prefs = {
    dark,
    compact,
    notifications,
    effects,
    mentions,
    mentionAlerts: () => {
      cache.set('mentions', !mentions)
      setMentions(!mentions)
      if (!mentions) {
        unlockAudio()
        play('mention')
      }
    },
    theme: () => {
      cache.set('dark', !dark)
      toggle(!dark)
    },
    dataSaver: () => {
      cache.set('compact', !compact)
      compress(!compact)
    },
    alerts: () => {
      cache.set('notifications', !notifications)
      alert(!notifications)
      if (!notifications) {
        unlockAudio()
        play('incoming')
      }
    },
    sounds: () => {
      cache.set('effects', !effects)
      fx(!effects)
      if (!effects) {
        unlockAudio()
        play('tap')
      }
    },
  }
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    appearance?.postMessage(dark ? 'dark' : 'light')
    sendTray('appearance', { dark })
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#171717' : '#ffffff')
  }, [dark])
  useEffect(() => {
    const stopFeedback = installFeedback()
    const viewport = window.visualViewport
    const resize = () => {
      if (!viewport || Math.abs(viewport.scale - 1) > 0.02) return
      document.documentElement.style.setProperty('--app-height', Math.round(viewport.height) + 'px')
      document.documentElement.style.setProperty('--app-y', Math.round(viewport.offsetTop) + 'px')
    }
    resize()
    viewport?.addEventListener('resize', resize)
    viewport?.addEventListener('scroll', resize)
    return () => {
      stopFeedback()
      viewport?.removeEventListener('resize', resize)
      viewport?.removeEventListener('scroll', resize)
    }
  }, [])
  const loginSerial = useRef(0)
  const [preparing, prepare] = useState(false)
  const [vaultFailure, setVaultFailure] = useState<{ session: Session; remote: Remote }>()
  const clear = useCallback(() => {
    loginSerial.current++
    setVaultFailure(undefined)
    prepare(false)
    for (const remote of [client, pending?.remote]) {
      if (remote) {
        releaseQueue(remote)
        for (const key of ['draft:', 'outbox:', 'position:', 'recent-searches:'])
          cache.clearPrefix(remote.key + key)
        cache.remove(remote.key + 'saved')
        cache.remove(remote.key + 'draft')
        cache.remove(remote.key + 'outbox')
        cache.remove(remote.key + 'recent-searches')
        cache.remove(remote.key + 'recentEmoji')
        cache.remove(remote.key + 'emojiTab')
      }
    }
    cache.remove('session')
    detachLocalAccount()
    cache.privateSession()
    resume(undefined)
    complete(undefined)
    setClient(undefined)
    setToast('')
  }, [client, pending])
  const expired = useCallback(() => {
    setIssue('登录已过期，请重新登录')
    clear()
  }, [clear])
  const logout = useCallback(() => {
    setIssue('')
    const remote = client || pending?.remote || vaultFailure?.remote || (incomplete ? new Remote(incomplete) : undefined)
    void remote?.logout().catch(() => notice('已退出本机，暂时无法撤销远端会话'))
    clear()
  }, [client, pending, vaultFailure, incomplete, clear, notice])
  const login = useCallback(
    (session: Session, remember = true) => {
      const { user, base, token } = session
      cache.set('remember', remember)
      cache.remove('session')
      const current = new Remote(session)
      cache.privateSession(remember ? '' : current.key)
      if (remember && !cache.set('session', { base, token, user: { id: user.id } }))
        notice('当前设备无法保存登录状态')
      setIssue('')
      resume(undefined)
      if (!user.gender || user.needsEmail || user.name.includes('@')) {
        complete({ ...session, remember })
        return
      }
      complete(undefined)
      if (!vaultSupported || !remember) {
        setClient(current)
        return
      }
      const serial = ++loginSerial.current
      prepare(true)
      setVaultFailure(undefined)
      void loadLocalAccount(current.key)
        .then(() => {
          if (loginSerial.current === serial) setClient(current)
        })
        .catch(() => {
          // Do not mount empty composers or queues over an unavailable account.
          if (loginSerial.current === serial) setVaultFailure({ session, remote: current })
        })
        .finally(() => {
          if (loginSerial.current === serial) prepare(false)
        })
    },
    [notice],
  )
  useEffect(() => {
    if (cache.get('remember', true)) return
    const remote = client || (incomplete ? new Remote(incomplete) : undefined)
    if (!remote) return
    const leave = (event: PageTransitionEvent) => {
      if (!event.persisted) void remote.logout().catch(() => {})
    }
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [client, incomplete])
  useEffect(() => {
    if (!pending) return
    let live = true
    const { session, remote } = pending
    remote
      .me()
      .then((user) => {
        if (live) login({ ...session, user })
      })
      .catch((e) => {
        if (!live) return
        if (e instanceof RequestError && e.status === 401) expired()
        else setIssue(errorText(e))
      })
    return () => {
      live = false
    }
  }, [pending, retry, expired, login])
  return (
    <>
      <WindowChrome />
      {updates && <UpdatePanel close={hideUpdates} back={hideUpdates} />}
      {preparing ? (
        <main className="blank restore">
          <Spinner />
        </main>
      ) : vaultFailure ? (
        <VaultRecovery account={vaultFailure.remote.key} retry={() => login(vaultFailure.session)} logout={logout} />
      ) : pending ? (
        <main className="blank restore">
          {issue ? (
            <>
              <p>{issue}</p>
              {openUpdates && (
                <button className="text-btn" onClick={openUpdates}>
                  检查更新
                </button>
              )}
              <button
                className="text-btn"
                onClick={() => {
                  setIssue('')
                  again((r) => r + 1)
                }}
              >
                重试
              </button>
              <button className="text-btn" onClick={logout}>
                切换账号
              </button>
            </>
          ) : (
            <Spinner />
          )}
        </main>
      ) : client ? (
        <Chat
          key={client.key}
          client={client}
          expired={expired}
          logout={logout}
          prefs={prefs}
          notice={notice}
        />
      ) : (
        <Access
          key={incomplete?.user.id || 0}
          updates={openUpdates}
          existing={incomplete}
          issue={issue}
          login={login}
          cancel={logout}
        />
      )}
      {toast &&
        createPortal(
          <div className="toast" role="status">
            {toast}
          </div>,
          Array.from(document.querySelectorAll('dialog[open]')).at(-1) || document.body,
        )}
    </>
  )
}
const root = createRoot(document.getElementById('root')!)
function Recovery() {
  const [updates, show] = useState(false)
  const close = () => show(false)
  return (
    <>
      <WindowChrome />
      <main className="blank restore">
        <p>{t('服务配置异常，请更新应用')}</p>
        <button className="text-btn" onClick={() => location.reload()}>
          {t('重试')}
        </button>
        <button className="text-btn" onClick={() => show(true)}>
          {t('检查更新')}
        </button>
      </main>
      {updates && <UpdatePanel close={close} back={close} />}
    </>
  )
}
function CheckedApp() {
  const policy = usePolicy()
  const mounted = useRef(false)
  const background = useBackground()
  const wasHidden = useRef(background)
  const attempt = useRef(0)
  useEffect(() => {
    if (wasHidden.current && !background) void checkPolicy(true)
    wasHidden.current = background
  }, [background])
  useEffect(() => {
    if (allowed()) {
      attempt.current = 0
      return
    }
    if (background || policy.status !== 'unknown') return
    const timeout = setTimeout(
      () => void checkPolicy(true),
      Math.min(60000, 3000 * 2 ** Math.min(5, attempt.current++)),
    )
    return () => clearTimeout(timeout)
  }, [policy, background])
  if (allowed()) mounted.current = true
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void checkPolicy(true)
    }

    window.addEventListener('online', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      window.removeEventListener('online', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [])
  return (
    <>
      {mounted.current ? <App /> : <WindowChrome />}
      {canUseOffline() ? (
        <button className="compat-offline" onClick={() => void checkPolicy(true)}>
          {t('连接已暂停')} · {t('重试')}
        </button>
      ) : (
        policy.status !== 'compatible' && <UpdatePanel close={() => {}} back={() => {}} gate={policy} />
      )}
    </>
  )
}
{
  root.render(
    <>
      <WindowChrome />
      <main className="blank restore">
        <Spinner />
      </main>
    </>,
  )
  void (independent ? bootstrapService() : Promise.resolve(true))
    .catch(() => false)
    .then(async (ready) => {
      if (ready) await checkPolicy(true)
      root.render(ready ? <CheckedApp /> : <Recovery />)
    })
}
