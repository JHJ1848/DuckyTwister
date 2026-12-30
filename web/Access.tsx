import { brand, getLocale } from './i18n'
import { Language } from './Language'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { RefreshCw, ArrowLeft, ArrowRight, Eye, EyeOff } from 'lucide-react'
import { cache, defaultServer, errorText, production, type Session } from './model'
import { RequestError, enter, resetPassword, sendEmailCode, sendResetCode, Remote } from './remote'
import { AvatarClient, IconButton, Logo, Spinner } from './ui'
import { PrivacyNotice, ProfileFields, initialDetails, validDetails } from './Profile'
import { ConsentFields } from './PrivacyConsent'
import { setWindowMode } from './WindowChrome'

type Props = {
  updates?: () => void
  login: (s: Session, remember: boolean) => void
  issue: string
  existing?: Session
  cancel: () => void
}
export function Access({ login, issue, existing, cancel, updates }: Props) {
  const user = existing?.user
  const [client] = useState(() => (existing ? new Remote({ ...existing, base: defaultServer }) : undefined))
  const [gate, setGate] = useState('open')
  const [delivery, setDelivery] = useState('')
  const [register, mode] = useState(!!user)
  const [recovery, setRecovery] = useState(false)
  const [remember, setRemember] = useState(() => cache.get('remember', true))
  const [email, setEmail] = useState('')
  const [invite, setInvite] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [show, reveal] = useState(false)
  const [name, setName] = useState('')
  const [details, fill] = useState(() => initialDetails(user))
  const [cropping, setCropping] = useState(false)
  const [consent, agree] = useState<Record<string, string>>()
  const [policyEpoch, changePolicy] = useState(0)
  const [working, busy] = useState(false)
  const [error, fail] = useState(issue)
  const [retryable, setRetryable] = useState(false)
  const [notice, notify] = useState('')
  const [sent, delivered] = useState(false)
  const [remaining, count] = useState(0)
  const [retryAt, retry] = useState(0)
  const [lastStep, finish] = useState(!!user && !user.needsEmail)
  const needsEmail = !user || user.needsEmail
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(
    () => setWindowMode(recovery ? 'recover' : register ? 'register' : 'login'),
    [recovery, register],
  )
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(defaultServer + '/api/health', {
          signal: controller.signal,
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
        })
        const result = await response.json()
        if (!result.ok || controller.signal.aborted) return
        setDelivery(result.emailVerification || '')
        setGate(result.registration)
        if (!user && result.registration === 'closed') mode(false)
      } catch {
        /* On submit we give an actionable error. */
      }
    }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [user])
  useEffect(() => {
    if (!retryAt) return
    const interval = window.setInterval(() => {
      count(Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)))
      if (Date.now() >= retryAt) clearInterval(interval)
    }, 400)
    return () => clearInterval(interval)
  }, [retryAt])
  function reset() {
    agree(undefined)
    delivered(false)
    finish(false)
    setCode('')
    count(0)
    retry(0)
    fail('')
    setRetryable(false)
    notify('')
    setCropping(false)
  }
  async function sendCode() {
    if (working || remaining > 0) return
    busy(true)
    fail('')
    setRetryable(false)
    notify('')
    try {
      let wait = 60
      try {
        const answer = recovery
          ? await sendResetCode(defaultServer, email.trim())
          : client
            ? await client.emailCode(email.trim())
            : await sendEmailCode(defaultServer, email.trim(), invite)
        setDelivery(answer.delivery)
        wait = answer.retryAfter
      } catch (e) {
        if (!(e instanceof RequestError) || e.code !== 'CODE_COOLDOWN') throw e
        wait = e.retryAfter || 60
      }
      count(wait)
      retry(Date.now() + wait * 1000)
      delivered(true)
      setCode('')
      requestAnimationFrame(() => input.current?.focus())
    } catch (e) {
      handleError(e)
    } finally {
      busy(false)
    }
  }
  function handleError(e: unknown) {
    const connection = e instanceof RequestError && e.code === 'CONNECTION'
    if (e instanceof RequestError) {
      if (e.code === 'CONSENT_CHANGED' || e.code === 'CONSENT_REQUIRED') {
        agree(undefined)
        changePolicy((v) => v + 1)
      }
      if (e.code === 'INVITE_REQUIRED') {
        reset()
        setGate('invite')
      }
      if (['CODE_INVALID', 'EMAIL_TAKEN', 'EMAIL_INVALID'].includes(e.code)) {
        finish(false)
        setCode('')
        requestAnimationFrame(() => input.current?.focus())
      }
    }
    setRetryable(connection)
    fail(connection ? '暂时无法连接，请检查网络后重试。' : errorText(e))
  }
  async function submit() {
    if (working || cropping) return
    if (recovery) {
      if (!sent) return sendCode()
      fail('')
      setRetryable(false)
      notify('')
      busy(true)
      try {
        await resetPassword(defaultServer, email.trim(), code, password)
        reset()
        setRecovery(false)
        mode(false)
        setName(email.trim())
        setPassword('')
        notify('密码已更新，请使用新密码登录。')
      } catch (e) {
        handleError(e)
      } finally {
        busy(false)
      }
      return
    }
    if (register && !user && !consent) return fail('请先阅读并同意三份必要声明')
    if (register && !sent && needsEmail) return sendCode()
    if (register && !lastStep) {
      fail('')
      finish(true)
      return
    }
    fail('')
    setRetryable(false)
    busy(true)
    try {
      const mail = needsEmail ? { email: email.trim(), code } : {}
      if (existing && client) {
        const updated = await client.profile({ ...validDetails(details), ...mail })
        login({ ...existing, base: client.base, user: updated }, remember)
      } else {
        login(
          await enter(
            defaultServer,
            register,
            register
              ? { ...validDetails(details), ...mail, password, invite, remember, consent }
              : { name: name.trim(), password, remember },
          ),
          remember,
        )
      }
    } catch (e) {
      handleError(e)
    } finally {
      busy(false)
    }
  }
  const disabled =
    (register && !sent && needsEmail && delivery === 'disabled') ||
    (recovery && !sent && delivery === 'disabled')
  const showLocalDelivery = !production && delivery === 'local'
  const title = recovery
    ? sent
      ? '重置密码'
      : '找回密码'
    : !register
      ? '登录'
      : lastStep
        ? '个人资料'
        : sent
          ? '邮箱验证'
          : user
            ? '绑定邮箱'
            : '创建账号'
  const action = recovery
    ? sent
      ? '重置密码'
      : '发送验证码'
    : !register
      ? '登录'
      : lastStep
        ? user
          ? '保存并进入广场'
          : '注册并进入广场'
        : sent
          ? '下一步'
          : '获取验证码'
  return (
    <AvatarClient.Provider value={client}>
      <main className={'login' + (register ? ' registering' : '') + (lastStep ? ' details-step' : '')}>
        <section className="login-card">
          <div className="login-cover" role="img" aria-label="夏日海边的列车" />
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
            aria-busy={working}
          >
            <div className="wordmark">
              <Logo size={42} />
              <div className="brand-name">
                <h1>{brand()}</h1>
                <small>{getLocale().startsWith('zh') ? 'Ducky Twister' : '太鸟转转转'}</small>
              </div>
              {updates && (
                <IconButton label="检查更新" onClick={updates}>
                  <RefreshCw size={16} />
                </IconButton>
              )}
              <Language compact />
            </div>
            <div className="auth-heading">
              <h2>{title}</h2>
              {user ? (
                <button type="button" disabled={working} className="text-btn" onClick={cancel}>
                  切换账号
                </button>
              ) : recovery ? (
                <button
                  type="button"
                  disabled={working}
                  className="text-btn"
                  onClick={() => {
                    reset()
                    setRecovery(false)
                    setPassword('')
                    reveal(false)
                  }}
                >
                  <ArrowLeft size={15} />
                  返回登录
                </button>
              ) : gate === 'closed' ? (
                <small className="gate-note">暂未开放注册</small>
              ) : (
                <button
                  type="button"
                  disabled={working}
                  className="text-btn"
                  onClick={() => {
                    reset()
                    setPassword('')
                    setName(register ? email : '')
                    setRecovery(false)
                    mode(!register)
                    reveal(false)
                  }}
                >
                  {register ? '已有账号，登录' : '注册账号'}
                  <ArrowRight size={15} />
                </button>
              )}
            </div>
            {recovery && (
              <>
                <p className="auth-note">若该邮箱已注册，我们会向它发送一封验证邮件。</p>
                {!sent ? (
                  <label className="field">
                    验证邮箱
                    <input
                      name="email"
                      type="email"
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={254}
                      placeholder="输入注册邮箱"
                      required
                      disabled={working}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                ) : (
                  <>
                    <div className="recipient">
                      <span>{email}</span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => {
                          reset()
                          setEmail('')
                          setPassword('')
                          reveal(false)
                        }}
                        disabled={working}
                      >
                        更换邮箱
                      </button>
                    </div>
                    <div className="field">
                      <label htmlFor="reset-code">邮箱验证码</label>
                      <div className="digits-box">
                        <input
                          id="reset-code"
                          name="code"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          ref={input}
                          required
                          pattern="[0-9]{6}"
                          maxLength={6}
                          placeholder="6 位数字"
                          value={code}
                          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        />
                        <button
                          type="button"
                          className="text-btn"
                          disabled={working || remaining > 0}
                          onClick={() => void sendCode()}
                        >
                          {remaining > 0 ? remaining + ' 秒后重发' : '重新发送'}
                        </button>
                      </div>
                      <small className="auth-note" role="status">
                        {showLocalDelivery
                          ? '请查看本机收件箱，验证码 5 分钟内有效。'
                          : '请检查收件箱，验证码 5 分钟内有效。'}
                      </small>
                    </div>
                  </>
                )}
                {disabled && <p className="error">邮件服务暂未启用，请稍后重试或联系服务管理员。</p>}
              </>
            )}
            {!recovery &&
              register &&
              !lastStep &&
              (!sent ? (
                <>
                  <p className="auth-note">
                    {user ? '绑定邮箱后，原账号和聊天记录都会保留。' : '邮箱用于验证身份、登录和找回密码。'}
                  </p>
                  <label className="field">
                    邮箱
                    <input
                      name="email"
                      type="email"
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={254}
                      placeholder="输入邮箱地址"
                      required
                      disabled={working}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                  {!user && gate === 'invite' && (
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
                  {showLocalDelivery && (
                    <p className="auth-note local-notice">验证码将保存在服务电脑的本机收件箱。</p>
                  )}
                  {disabled && <p className="error">邮件服务暂未启用，请稍后重试或联系服务管理员。</p>}
                </>
              ) : (
                <>
                  <div className="recipient">
                    <span>{email}</span>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => {
                        reset()
                        setPassword('')
                        reveal(false)
                      }}
                      disabled={working}
                    >
                      更换邮箱
                    </button>
                  </div>
                  <div className="field">
                    <label htmlFor="verify-code">邮箱验证码</label>
                    <div className="digits-box">
                      <input
                        id="verify-code"
                        name="code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        ref={input}
                        required
                        pattern="[0-9]{6}"
                        maxLength={6}
                        placeholder="6 位数字"
                        value={code}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      />
                      <button
                        type="button"
                        className="text-btn"
                        disabled={working || remaining > 0}
                        onClick={() => void sendCode()}
                      >
                        {remaining > 0 ? remaining + ' 秒后重发' : '重新发送'}
                      </button>
                    </div>
                    <small className="auth-note" role="status">
                      {showLocalDelivery
                        ? '在服务电脑上双击「查看验证码.cmd」，5 分钟有效。'
                        : '验证码已发送，5 分钟内有效。'}
                    </small>
                  </div>
                </>
              ))}
            {!register && !recovery && (
              <label className="field">
                邮箱或昵称
                <input
                  required
                  autoComplete="username"
                  name="username"
                  maxLength={254}
                  autoCapitalize="none"
                  placeholder="输入邮箱或昵称"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {!user && (recovery ? sent : !register || (sent && !lastStep)) && (
              <div className="field">
                <label htmlFor="secret">{recovery ? '新密码' : register ? '设置密码' : '密码'}</label>
                <div className="password">
                  <input
                    id="secret"
                    required
                    autoComplete={recovery || register ? 'new-password' : 'current-password'}
                    name="password"
                    minLength={8}
                    maxLength={256}
                    type={show ? 'text' : 'password'}
                    placeholder={recovery || register ? '至少 8 个字符' : '输入密码'}
                    value={password}
                    disabled={working}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <IconButton label={show ? '隐藏密码' : '显示密码'} onClick={() => reveal(!show)}>
                    {show ? <EyeOff size={18} /> : <Eye size={18} />}
                  </IconButton>
                </div>
              </div>
            )}
            {lastStep && <ProfileFields value={details} user={user} editing={setCropping} change={fill} />}
            {!recovery && (
              <div className="auth-options">
                <label className="auth-remember">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    disabled={working}
                  />
                  <span>记住我</span>
                  {register && <small>在这台设备上保持登录</small>}
                </label>

                {!user && !register && (
                  <button
                    type="button"
                    className="text-btn auth-recovery-link"
                    disabled={working}
                    onClick={() => {
                      reset()
                      setEmail(name.includes('@') ? name.trim() : '')
                      setPassword('')
                      setRecovery(true)
                    }}
                  >
                    忘记密码？
                  </button>
                )}
              </div>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {notice && (
              <p className="auth-status" role="status">
                {notice}
              </p>
            )}
            {register && !user && !recovery && (
              <ConsentFields key={policyEpoch} confirmed={consent} change={agree} />
            )}
            <button type="submit" className="primary" disabled={working || disabled || cropping}>
              {working ? <Spinner /> : retryable ? register || recovery ? '重试' : '重试登录' : action}
            </button>
            {(register || recovery) && !sent && !lastStep && !disabled && (
              <button
                type="button"
                className="text-btn already-received"
                disabled={working}
                onClick={(e) => {
                  if (!e.currentTarget.form?.reportValidity()) return
                  fail('')
                  setRetryable(false)
                  setCode('')
                  delivered(true)
                  requestAnimationFrame(() => input.current?.focus())
                }}
              >
                已收到验证码
              </button>
            )}
            {lastStep && sent && (
              <button
                type="button"
                className="text-btn"
                disabled={working}
                onClick={() => {
                  setCropping(false)
                  finish(false)
                  fail('')
                }}
              >
                <ArrowLeft size={15} />
                上一步
              </button>
            )}
            {(!register || user) && <PrivacyNotice />}
          </form>
        </section>
      </main>
    </AvatarClient.Provider>
  )
}
