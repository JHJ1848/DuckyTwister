import { useEffect, useState, type FormEvent } from 'react'
import { Eye, EyeOff, KeyRound, Monitor, ShieldCheck, Trash2 } from 'lucide-react'
import { errorText, type DeviceSession } from './model'
import { RequestError } from './remote'
import type { Rooms } from './useRooms'
import { Dialog, IconButton, Spinner } from './ui'
import { PrivacyNotice } from './Profile'
import './account.css'

type Props = { chat: Rooms; close: () => void; logout: () => void }
type PasswordControlProps = {
  id: string
  label: string
  value: string
  change: (value: string) => void
  autoComplete: 'current-password' | 'new-password'
  disabled: boolean
}

function PasswordControl({ id, label, value, change, autoComplete, disabled }: PasswordControlProps) {
  const [visible, reveal] = useState(false)
  return (
    <label className="field account-password">
      {label}
      <span className="password">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          name={id}
          value={value}
          onChange={(event) => change(event.target.value)}
          autoComplete={autoComplete}
          minLength={8}
          maxLength={256}
          required
          disabled={disabled}
        />
        <IconButton label={visible ? '隐藏密码' : '显示密码'} onClick={() => reveal(!visible)}>
          {visible ? <EyeOff size={18} /> : <Eye size={18} />}
        </IconButton>
      </span>
    </label>
  )
}

function formatDate(value: number | null) {
  if (!value || !Number.isFinite(value)) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(value)
}

function actionableError(error: unknown) {
  if (error instanceof RequestError && error.code === 'CONNECTION')
    return '暂时无法连接服务，请检查网络后重试。'
  return errorText(error)
}

export function AccountPanel({ chat, close, logout }: Props) {
  const [sessions, setSessions] = useState<DeviceSession[]>([])
  const [sessionState, setSessionState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [sessionError, failSessions] = useState('')
  const [sessionStatus, setSessionStatus] = useState('')
  const [refresh, requestRefresh] = useState(0)
  const [working, busy] = useState('')
  const [confirmAll, setConfirmAll] = useState(false)
  const [password, setPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [repeatPassword, setRepeatPassword] = useState('')
  const [passwordError, failPassword] = useState('')
  const [passwordStatus, setPasswordStatus] = useState('')
  const [deleteStep, setDeleteStep] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteError, failDelete] = useState('')
  const [deleteStatus, setDeleteStatus] = useState(false)

  useEffect(() => {
    let live = true
    setSessionState('loading')
    failSessions('')
    setSessionStatus('')
    chat.client
      .sessions()
      .then((items) => {
        if (!live) return
        setSessions(items)
        setSessionState('ready')
      })
      .catch((error) => {
        if (!live) return
        failSessions(actionableError(error))
        setSessionState('error')
      })
    return () => {
      live = false
    }
  }, [chat.client, refresh])

  async function revoke(id?: string) {
    if (working) return
    const current = id ? sessions.find((session) => session.id === id) : undefined
    if (current?.current) return
    busy(id ? 'revoke-one' : 'revoke-others')
    failSessions('')
    setSessionStatus('')
    setConfirmAll(false)
    try {
      await chat.client.revokeSessions(id)
      setSessions((items) =>
        id ? items.filter((session) => session.id !== id) : items.filter((session) => session.current),
      )
      failSessions('')
      setSessionStatus(id ? '已退出该设备的登录会话。' : '已退出所有其它设备。')
      if (id) setSessionState('ready')
    } catch (error) {
      failSessions(actionableError(error))
    } finally {
      busy('')
    }
  }

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (working) return
    failPassword('')
    setPasswordStatus('')
    if (newPassword !== repeatPassword) {
      failPassword('两次输入的新密码不一致，请重新确认。')
      return
    }
    if (newPassword === password) {
      failPassword('新密码需要与当前密码不同。')
      return
    }
    busy('password')
    try {
      await chat.client.changePassword(password, newPassword)
      setSessions((items) => items.filter((session) => session.current))
      setConfirmAll(false)
      requestRefresh((value) => value + 1)
      setPassword('')
      setNewPassword('')
      setRepeatPassword('')
      setPasswordStatus('密码已更新，当前设备仍保持登录。')
    } catch (error) {
      failPassword(actionableError(error))
    } finally {
      busy('')
    }
  }

  async function deleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (working || !deleteStatus) return
    busy('delete')
    failDelete('')
    try {
      await chat.client.deleteAccount(deletePassword)
      logout()
    } catch (error) {
      failDelete(actionableError(error))
      setDeletePassword('')
    } finally {
      busy('')
    }
  }

  const otherSessions = sessions.filter((session) => !session.current)

  return (
    <Dialog title="账号与安全" close={close} className="account-dialog">
      <div className="panel-body account-body">
        <div className="account-intro">
          <span className="account-mark" aria-hidden="true">
            <ShieldCheck size={21} />
          </span>
          <div>
            <h3>保护你的账号</h3>
            <p>查看登录设备、更新密码，或按需结束其它设备的登录。</p>
          </div>
        </div>

        <section className="account-section" aria-labelledby="account-devices-title">
          <div className="account-section-heading">
            <div>
              <h3 id="account-devices-title">登录设备</h3>
              <p>移除设备会让该设备下次操作时重新登录。</p>
            </div>
            <IconButton
              label="刷新登录设备"
              disabled={sessionState === 'loading' || !!working}
              onClick={() => requestRefresh((value) => value + 1)}
            >
              {sessionState === 'loading' ? <Spinner /> : <Monitor size={18} />}
            </IconButton>
          </div>
          {sessionState === 'error' ? (
            <div className="account-inline-error" role="alert">
              <p>{sessionError}</p>
              <button className="text-btn" onClick={() => requestRefresh((value) => value + 1)}>
                重试读取设备
              </button>
            </div>
          ) : sessionState === 'loading' ? (
            <p className="account-loading" role="status">
              <Spinner /> 正在读取登录设备…
            </p>
          ) : sessions.length ? (
            <ul className="device-list" aria-label="登录设备列表">
              {sessions.map((session) => (
                <li className="device-item" key={session.id}>
                  <span className="device-icon" aria-hidden="true">
                    <Monitor size={18} />
                  </span>
                  <div className="device-copy">
                    <div className="device-name-line">
                      <b title={session.device || '未知设备'}>{session.device || '未知设备'}</b>
                      {session.current && <span className="device-current">当前设备</span>}
                    </div>
                    <small>登录于 {formatDate(session.createdAt)}</small>
                    <small>有效至 {formatDate(session.expiresAt)}</small>
                  </div>
                  {session.current ? (
                    <span className="device-kept">已登录</span>
                  ) : (
                    <button
                      type="button"
                      className="account-link-danger"
                      disabled={!!working}
                      aria-label={'退出 ' + (session.device || '此设备')}
                      onClick={() => void revoke(session.id)}
                    >
                      {working === 'revoke-one' ? <Spinner /> : '退出'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="account-empty">当前没有可显示的登录设备。</p>
          )}
          {otherSessions.length > 0 && !confirmAll && (
            <button
              type="button"
              className="secondary account-wide-action"
              disabled={!!working}
              onClick={() => setConfirmAll(true)}
            >
              退出其它所有设备
            </button>
          )}
          {confirmAll && (
            <div className="account-confirm account-confirm-soft">
              <p>其它 {otherSessions.length} 台设备会退出登录，当前设备会继续保持登录。</p>
              <div>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setConfirmAll(false)}
                  disabled={!!working}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="primary destructive"
                  disabled={!!working}
                  onClick={() => void revoke()}
                >
                  {working === 'revoke-others' ? <Spinner /> : '确认退出其它设备'}
                </button>
              </div>
            </div>
          )}
          {sessionError && sessionState === 'ready' && (
            <p className="account-inline-error" role="alert">
              {sessionError}
            </p>
          )}
          {sessionStatus && sessionState === 'ready' && (
            <p className="account-success" role="status">
              {sessionStatus}
            </p>
          )}
        </section>

        <section className="account-section" aria-labelledby="account-password-title">
          <div className="account-section-heading">
            <div>
              <h3 id="account-password-title">修改密码</h3>
              <p>修改后，当前设备保持登录，其他设备会自动退出。</p>
            </div>
            <KeyRound size={19} aria-hidden="true" />
          </div>
          <form
            className="account-form"
            onSubmit={(event) => void changePassword(event)}
            aria-busy={working === 'password'}
          >
            <PasswordControl
              id="account-current-password"
              label="当前密码"
              value={password}
              change={(value) => {
                setPassword(value)
                setPasswordStatus('')
                failPassword('')
              }}
              autoComplete="current-password"
              disabled={!!working}
            />
            <PasswordControl
              id="account-new-password"
              label="新密码"
              value={newPassword}
              change={(value) => {
                setNewPassword(value)
                setPasswordStatus('')
                failPassword('')
              }}
              autoComplete="new-password"
              disabled={!!working}
            />
            <PasswordControl
              id="account-repeat-password"
              label="再次输入新密码"
              value={repeatPassword}
              change={(value) => {
                setRepeatPassword(value)
                setPasswordStatus('')
                failPassword('')
              }}
              autoComplete="new-password"
              disabled={!!working}
            />
            {passwordError && (
              <p className="error" role="alert">
                {passwordError}
              </p>
            )}
            {passwordStatus && (
              <p className="account-success" role="status">
                {passwordStatus}
              </p>
            )}
            <button type="submit" className="primary account-wide-action" disabled={!!working}>
              {working === 'password' ? <Spinner /> : '保存新密码'}
            </button>
          </form>
        </section>

        <section className="account-section account-delete" aria-labelledby="account-delete-title">
          <div className="account-section-heading">
            <div>
              <h3 id="account-delete-title">注销账户</h3>
              <p>注销后会删除账号资料、关联邮箱、消息和登录会话，操作不能撤销。</p>
            </div>
            <Trash2 size={19} aria-hidden="true" />
          </div>
          {!deleteStep ? (
            <button
              type="button"
              className="account-delete-start"
              disabled={!!working}
              onClick={() => {
                setDeleteStep(true)
                setDeleteStatus(false)
                failDelete('')
              }}
            >
              查看注销影响并继续
            </button>
          ) : (
            <form
              className="account-form"
              onSubmit={(event) => void deleteAccount(event)}
              aria-busy={working === 'delete'}
            >
              <div className="account-impact" role="note">
                <p>注销会删除你的个人资料、邮箱关联、消息文字、图片及登录会话。</p>
                <p>历史引用保留匿名撤回标记。其他成员保存的副本和已有备份不会随之删除。</p>
                <p>此操作无法恢复，请确认你要注销当前账号。</p>
              </div>
              <PasswordControl
                id="account-delete-password"
                label="输入当前密码以确认"
                value={deletePassword}
                change={setDeletePassword}
                autoComplete="current-password"
                disabled={!!working}
              />
              <label className="account-acknowledge">
                <input
                  type="checkbox"
                  checked={deleteStatus}
                  onChange={(event) => setDeleteStatus(event.target.checked)}
                  disabled={!!working}
                />
                <span>我已了解注销影响，并确认永久注销此账号。</span>
              </label>
              {deleteError && (
                <p className="error" role="alert">
                  {deleteError}
                </p>
              )}
              <button
                type="submit"
                className="primary destructive account-wide-action"
                disabled={!!working || !deleteStatus}
              >
                {working === 'delete' ? <Spinner /> : '永久注销账户并退出'}
              </button>
              <button
                type="button"
                className="text-btn account-cancel-delete"
                disabled={!!working}
                onClick={() => {
                  setDeleteStep(false)
                  setDeletePassword('')
                  setDeleteStatus(false)
                  failDelete('')
                }}
              >
                返回账号设置
              </button>
            </form>
          )}
        </section>

        <PrivacyNotice />
      </div>
    </Dialog>
  )
}
