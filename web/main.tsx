import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import {
  ArrowRight,
  Bookmark,
  ChevronRight,
  Cloud,
  Eye,
  EyeOff,
  MessageCircle,
  MessageCircleMore,
  Moon,
  Pin,
  Plus,
  Search,
  Settings,
  Sun,
  Users,
} from 'lucide-react'
import {
  cache,
  day,
  defaultServer,
  errorText,
  excerpt,
  nativeApp,
  normalizeServer,
  offlineReview,
  params,
} from './model'
import type { Client, Member, Message, Session } from './model'
import { enter, Remote, RequestError } from './remote'
import { Preview } from './preview'
import { Avatar, Cover, Empty, IconButton, Logo, SearchField, Spinner } from './ui'
import { useRooms } from './useRooms'
import type { Drafts } from './Composer'
import { Conversation } from './Conversation'
import { Panels, Lightbox, type Panel, type Prefs } from './Panels'
import './style.css'
import './panels.css'
import './mobile.css'

let appearance: MessagePort | undefined
if (location.origin === 'https://localhost' && params.get('native') === 'android') {
  window.addEventListener('message', (event) => {
    if (event.data !== 'duckytwister-appearance' || !event.ports[0]) return
    appearance?.close()
    appearance = event.ports[0]
    appearance.postMessage(document.documentElement.dataset.theme || 'dark')
  })
}

function Login({
  login,
  preview,
  issue,
}: {
  login: (session: Session) => void
  preview: () => void
  issue: string
}) {
  const [register, setMode] = useState(false),
    [show, showPassword] = useState(false)
  const [name, setName] = useState(''),
    [password, setPassword] = useState(''),
    [invite, setInvite] = useState('')
  const [base, setBase] = useState(nativeApp ? cache.get<string>('base', defaultServer) : defaultServer)
  const [gate, setGate] = useState('open')
  const [error, setError] = useState(issue),
    [working, setWorking] = useState(false)
  const [edit, setEdit] = useState(!base)
  useEffect(() => {
    if (!base) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const addr = normalizeServer(base)
        const response = await fetch(addr + '/api/health', {
          signal: controller.signal,
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
        })
        const result = await response.json()
        if (!result.ok) return
        setGate(result.registration)
        if (result.registration === 'closed') setMode(false)
      } catch {
        /* Login gives a contextual error only after the user submits the form. */
      }
    }, 400)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [base])
  return (
    <main className="login">
      <div className="login-card">
        <div className="login-cover" role="img" aria-label="晴空下，列车经过海边道口" />
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (working) return
            setError('')
            setWorking(true)
            try {
              const session = await enter(base, register, {
                name: name.trim(),
                password,
                avatar: crypto.getRandomValues(new Uint8Array(1))[0] % 12,
                invite,
              })
              login(session)
            } catch (e) {
              if (e instanceof RequestError && e.code === 'INVITE_REQUIRED') setGate('invite')
              if (e instanceof RequestError && e.code === 'CONNECTION' && nativeApp) setEdit(true)
              setError(errorText(e))
            } finally {
              setWorking(false)
            }
          }}
        >
          <div className="wordmark">
            <Logo size={36} />
            <div className="brand-name"><h1>Ducky Twister</h1><small>太鸟转转转聊天室</small></div>
          </div>
          <div className="auth-heading">
            <h2>{register ? '创建账号' : '登录'}</h2>
            {gate !== 'closed' && (
              <button
                type="button"
                className="text-btn"
                disabled={working}
                onClick={() => {
                  setError('')
                  setMode(!register)
                }}
              >
                {register ? '已有账号，登录' : '注册账号'}
                <ArrowRight size={15} />
              </button>
            )}
          </div>
          <label className="field">
            昵称
            <input
              required
              autoComplete="username"
              name="username"
              maxLength={40}
              placeholder={register ? '2 至 20 个字符' : '输入昵称'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            密码
            <div className="password">
              <input
                required
                autoComplete={register ? 'new-password' : 'current-password'}
                name="password"
                minLength={8}
                maxLength={256}
                type={show ? 'text' : 'password'}
                placeholder={register ? '至少 8 个字符' : '输入密码'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <IconButton label={show ? '隐藏密码' : '显示密码'} onClick={() => showPassword(!show)}>
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </IconButton>
            </div>
          </label>
          {register && gate === 'invite' && (
            <label className="field">
              注册口令
              <input
                required
                type="password"
                autoComplete="off"
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                placeholder="由服务管理员提供"
              />
            </label>
          )}
          {nativeApp &&
            (edit ? (
              <label className="field">
                服务地址
                <input
                  required
                  type="url"
                  placeholder="https://…"
                  spellCheck={false}
                  autoCapitalize="none"
                  value={base}
                  onChange={(e) => {
                    setBase(e.target.value)
                    setGate('open')
                  }}
                />
              </label>
            ) : (
              <button className="address" type="button" onClick={() => setEdit(true)}>
                <Cloud size={16} />
                <span>{base}</span>
                <ChevronRight size={16} />
              </button>
            ))}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" disabled={working}>
            {working ? <Spinner /> : register ? '注册并进入' : '登录'}
          </button>
          <button type="button" className="text-btn sample" disabled={working} onClick={preview}>
            先体验一下
          </button>
        </form>
      </div>
    </main>
  )
}

type ChatProps = {
  client: Client
  expired: () => void
  logout: () => void
  notice: (s: string) => void
  prefs: Prefs
}
function Chat({ client, expired, logout, notice, prefs }: ChatProps) {
  const chat = useRooms(client, expired, notice)
  const { rooms, active, me, loading, error, select, typing, pins } = chat
  const [members, setMembers] = useState<Member[]>([])
  const [filter, setFilter] = useState('')
  const [onlyUnread, setOnlyUnread] = useState(false)
  const [panel, setPanel] = useState<Panel>()
  const [photo, showPhoto] = useState<Message>()
  const [jump, setJump] = useState<Message>()
  const searchInput = useRef<HTMLInputElement>(null)
  const drafts = useRef<Drafts>(new Map())
  const [, rerender] = useState(0)
  const draftChange = useCallback(() => rerender((n) => n + 1), [])
  const clearJump = useCallback(() => setJump(undefined), [])
  const count = rooms.reduce((n, r) => n + r.unread, 0)
  const filtered = rooms.filter(
    (r) => (!onlyUnread || r.unread) && r.name.toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const id = active?.id
  const openSaved = () => setPanel('saved')
  useEffect(() => {
    if (!id) return
    let alive = true
    void client
      .info(id)
      .then(({ members }) => {
        if (alive) setMembers(members)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [client, id, chat.revision])
  useLayoutEffect(() => {
    setMembers([])
  }, [id])
  useEffect(() => {
    document.title =
      (count && !client.demo ? '(' + count + ') ' : '') + 'Ducky Twister' + (active ? ' · ' + active.name : '')
    return () => {
      document.title = 'Ducky Twister'
    }
  }, [count, active?.name, client])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() === 'k') {
          e.preventDefault()
          if (matchMedia('(max-width:759px)').matches) select(0)
          searchInput.current?.focus()
        }
        if (e.key.toLowerCase() === 'f' && id) {
          e.preventDefault()
          setPanel('search')
        }
      }
      if (e.key === 'Escape' && filter) setFilter('')
    }
    const back = (e: Event) => {
      if (e.defaultPrevented || document.querySelector('dialog[open],.emoji-pop')) return
      if (id && matchMedia('(max-width:759px)').matches) {
        select(0)
        e.preventDefault()
      } else if (filter) {
        setFilter('')
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', key)
    window.addEventListener('duckytwister-back', back)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('duckytwister-back', back)
    }
  }, [select, filter, id])
  const showList = () => {
    if (matchMedia('(max-width:759px)').matches) select(0)
    setOnlyUnread(false)
    setFilter('')
  }
  const badge = (num: number) => <span className="badge">{num > 99 ? '99+' : num}</span>
  return (
    <main className={'shell' + (active ? ' has-room' : '') + (client.demo ? ' demo' : '')}>
      <nav className="rail" aria-label="主导航">
        <div className="rail-brand" title="Ducky Twister（太鸟转转转聊天室）">
          <Logo size={39} />
        </div>
        <IconButton label="聊天室" className="rail-current" onClick={showList}>
          <MessageCircleMore strokeWidth={2.1} />
          <span>聊天室</span>
        </IconButton>
        <IconButton label="我的收藏" onClick={openSaved}>
          <Bookmark />
          <span>收藏</span>
        </IconButton>
        <div className="rail-bottom">
          <IconButton
            label={prefs.dark ? '浅色模式' : '深色模式'}
            className="theme-control"
            onClick={prefs.theme}
          >
            {prefs.dark ? <Sun /> : <Moon />}
          </IconButton>
          <IconButton label="设置" onClick={() => setPanel('settings')}>
            <Settings />
            <span>设置</span>
          </IconButton>
          <button
            className="profile"
            onClick={() => setPanel('profile')}
            title={me.name + ' · 更换头像'}
            aria-label="我的头像"
          >
            <Avatar user={me} size={38} />
            <i className={chat.status === 'up' ? 'online' : ''} />
          </button>
        </div>
      </nav>
      <aside className="room-sidebar">
        <header className="side-heading">
          <button
            className="mobile-only mobile-profile"
            onClick={() => setPanel('profile')}
            aria-label="更换头像"
          >
            <Avatar user={me} size={36} />
          </button>
          <h1>聊天室</h1>
          <IconButton className="create-room" label="创建或加入房间" onClick={() => setPanel('new')}>
            <Plus size={22} />
          </IconButton>
        </header>
        <div className="filter">
          <SearchField
            value={filter}
            change={setFilter}
            inputRef={searchInput}
            placeholder="搜索房间"
            shortcut={<kbd>Ctrl K</kbd>}
          />
        </div>
        <div className="filter-tabs" role="group" aria-label="房间筛选">
          <button aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>
            全部
          </button>
          <button aria-pressed={onlyUnread} onClick={() => setOnlyUnread(true)}>
            未读{count > 0 && <span>{count > 99 ? '99+' : count}</span>}
          </button>
        </div>
        <div className="room-list">
          {loading ? (
            <div className="loading">
              <Spinner />
            </div>
          ) : !rooms.length && error ? (
            <Empty icon={<Cloud />} title={error}>
              <button className="text-btn" onClick={() => void chat.refresh()}>
                重试
              </button>
            </Empty>
          ) : (
            filtered.map((r) => {
              const last = r.lastMessage,
                pinned = pins.includes(r.id),
                lastAt = last?.createdAt || r.createdAt
              const draft = drafts.current.get(r.id)
              return (
                <button
                  key={r.id}
                  className={'room' + (r.id === id ? ' current' : '')}
                  onClick={() => select(r.id)}
                  aria-current={r.id === id ? 'true' : undefined}
                >
                  <Cover id={r.cover} />
                  <span className="room-lines">
                    <span className="room-title">
                      <b>{r.name}</b>
                      {pinned && <Pin size={12} fill="currentColor" strokeWidth={1.4} />}
                      <time>{day(lastAt, true)}</time>
                    </span>
                    <span className="room-last">
                      <span>
                        {typing[r.id] ? (
                          <em>{typing[r.id].name} 正在输入…</em>
                        ) : draft && r.id !== id ? (
                          <>
                            <em>[草稿] </em>
                            {draft.text || '图片'}
                          </>
                        ) : last ? (
                          (last.user.id !== me.id ? last.user.name + '：' : '') + excerpt(last)
                        ) : (
                          '还没有消息'
                        )}
                      </span>
                      {!!r.unread && badge(r.unread)}
                    </span>
                  </span>
                </button>
              )
            })
          )}
          {!loading && !error && !filtered.length && (
            <Empty
              icon={filter ? <Search /> : <MessageCircle />}
              title={filter ? '没有匹配的房间' : onlyUnread ? '没有未读消息' : '还没有房间'}
            >
              {!onlyUnread && !filter && (
                <button className="text-btn" onClick={() => setPanel('new')}>
                  创建或加入房间
                </button>
              )}
            </Empty>
          )}
        </div>
        {client.demo && (
          <button className="connect-line" onClick={() => setPanel('connect')}>
            <Cloud size={16} />
            <span>本机预览</span>
            <b>{offlineReview ? '预览说明' : '连接服务'}</b>
            <ChevronRight size={14} />
          </button>
        )}
      </aside>
      {active ? (
        <Conversation
          key={active.id}
          chat={chat}
          members={members}
          drafts={drafts.current}
          compact={prefs.compact}
          panel={setPanel}
          showPhoto={showPhoto}
          demoConnect={() => setPanel('connect')}
          draftChange={draftChange}
          jump={jump}
          clearJump={clearJump}
        />
      ) : (
        <section className="blank">
          {loading ? (
            <Spinner />
          ) : (
            <>
              <Logo size={68} />
              <h2>{rooms.length ? '选择一个房间' : '开始聊天'}</h2>
              {!rooms.length && !error && (
                <div>
                  <button className="primary" onClick={() => setPanel('new')}>
                    <Plus />
                    创建房间
                  </button>
                  <button className="secondary" onClick={() => setPanel('join')}>
                    <Users />
                    加入房间
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}
      {panel && (
        <Panels
          key={panel}
          chat={chat}
          panel={panel}
          setPanel={setPanel}
          members={members}
          prefs={prefs}
          logout={logout}
          jump={(m) => {
            setPanel(undefined)
            select(m.roomId)
            setJump(m)
          }}
          showPhoto={showPhoto}
        />
      )}
      {photo && <Lightbox chat={chat} message={photo} close={() => showPhoto(undefined)} />}
    </main>
  )
}

function initialClient() {
  const session = cache.get<Session | null>('session', null)
  if (offlineReview || params.has('preview') || (nativeApp && !session && !cache.get('live', false)))
    return new Preview()
  if (session) {
    try {
      return new Remote(session)
    } catch {
      cache.remove('session')
    }
  }
  return undefined
}
function App() {
  const [client, setClient] = useState<Client | undefined>(initialClient)
  const [dark, setDark] = useState(() =>
    params.has('theme') ? params.get('theme') === 'dark' : cache.get('dark', true),
  )
  const [compact, setCompact] = useState(cache.get('compact', false))
  const [issue, setIssue] = useState('')
  const [toast, setToast] = useState('')
  const timeout = useRef(0)
  const notice = useCallback((text: string) => {
    clearTimeout(timeout.current)
    setToast(text)
    timeout.current = window.setTimeout(() => setToast(''), 2400)
  }, [])
  const prefs: Prefs = {
    dark,
    compact,
    theme: () => {
      cache.set('dark', !dark)
      setDark(!dark)
    },
    dataSaver: () => {
      cache.set('compact', !compact)
      setCompact(!compact)
    },
  }
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    appearance?.postMessage(dark ? 'dark' : 'light')
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#191b1f' : '#f6f7f8')
    if (offlineReview) window.parent.postMessage({ duckytwisterTheme: dark ? 'dark' : 'light' }, '*')
  }, [dark])
  useEffect(() => {
    if (!offlineReview) return
    const change = (e: MessageEvent) => {
      if (e.source === window.parent && e.data === 'duckytwister-theme') setDark((old) => !old)
    }
    window.addEventListener('message', change)
    return () => window.removeEventListener('message', change)
  }, [])
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const resize = () => {
      if (Math.abs(viewport.scale - 1) > 0.02) return
      document.documentElement.style.setProperty('--app-height', Math.round(viewport.height) + 'px')
      document.documentElement.style.setProperty('--app-y', Math.round(viewport.offsetTop) + 'px')
    }
    resize()
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      viewport.removeEventListener('scroll', resize)
    }
  }, [])
  const clear = useCallback(() => {
    if (client && !client.demo) cache.remove(client.key + 'saved')
    cache.remove('session')
    cache.set('live', true)
    setClient(undefined)
  }, [client])
  const expired = useCallback(() => {
    setIssue('登录已过期，请重新登录')
    clear()
  }, [clear])
  const logout = useCallback(() => {
    if (!client) return
    setIssue('')
    if (client.demo) {
      const url = new URL(location.href)
      url.searchParams.delete('preview')
      try {
        history.replaceState({}, '', url)
      } catch {
        /* custom native origin */
      }
      const session = cache.get<Session | null>('session', null)
      setClient(session ? new Remote(session) : undefined)
      cache.set('live', true)
      return
    }
    void client.logout().catch(() => setIssue('已退出本机。服务连接中断，未能撤销远端会话。'))
    clear()
  }, [client, clear])
  function login(session: Session) {
    if (!cache.set('session', session)) notice('当前设备无法保存登录状态')
    cache.set('base', session.base)
    setClient(new Remote(session))
  }
  return (
    <>
      {client ? (
        <Chat
          key={client.key}
          client={client}
          expired={expired}
          logout={logout}
          prefs={prefs}
          notice={notice}
        />
      ) : (
        <Login issue={issue} login={login} preview={() => setClient(new Preview())} />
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
