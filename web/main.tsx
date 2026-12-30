import { brand, useLocale, t } from './i18n'
import { BackgroundContext, useBackgroundService } from './Background'
import { sendTray } from './visibility'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Bell, BellOff, CloudOff, Settings2 } from 'lucide-react'
import { cache, defaultServer, errorText, normalizeServer, params, type Message, type Session } from './model'
import { Remote, RequestError } from './remote'
import { setWindowMode, WindowChrome } from './WindowChrome'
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
      setJump(m)
    },
  })
  useLayoutEffect(() => setWindowMode('plaza'), [])
  const clearJump = useCallback(() => setJump(undefined), [])
  useEffect(() => {
    document.title = (active?.unread ? '(' + active.unread + ') ' : '') + t('广场') + ' · ' + brand()
    return () => {
      document.title = brand()
    }
  }, [active?.unread, locale])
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
  }, [chat.revision])
  useEffect(() => {
    if (photo && chat.recalled.has(photo.id)) showPhoto(undefined)
  }, [chat.recalled, photo])
  return (
    <BackgroundContext.Provider value={bg}>
      <AvatarClient.Provider value={client}>
        <main className="shell" data-connection={chat.status}>
          <aside className="roster">
            <header className="club-brand">
              <Logo size={36} />
              <h1>{brand()}</h1>
            </header>
            <OnlineList chat={chat} />
            <footer>
              <button className="my-profile" aria-label="个人资料" onClick={() => setPanel('profile')}>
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
              key={active.id}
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
                setJump(m)
              }}
              showPhoto={showPhoto}
            />
          )}
          {photo && !chat.recalled.has(photo.id) && (
            <Lightbox chat={chat} message={photo} close={() => showPhoto(undefined)} />
          )}
        </main>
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
  const clear = useCallback(() => {
    for (const remote of [client, pending?.remote]) {
      if (remote) {
        cache.remove(remote.key + 'saved')
        cache.remove(remote.key + 'draft')
        cache.remove(remote.key + 'outbox')
        cache.remove(remote.key + 'recent-searches')
        cache.remove(remote.key + 'recentEmoji')
        cache.remove(remote.key + 'emojiTab')
      }
    }
    cache.remove('session')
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
    const remote = client || pending?.remote || (incomplete ? new Remote(incomplete) : undefined)
    void remote?.logout().catch(() => notice('已退出本机，暂时无法撤销远端会话'))
    clear()
  }, [client, pending, incomplete, clear, notice])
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
      setClient(current)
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
      {pending ? (
        <main className="blank restore">
          {issue ? (
            <>
              <p>{issue}</p>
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
createRoot(document.getElementById('root')!).render(<App />)
