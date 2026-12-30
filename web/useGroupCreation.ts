import { useEffect, useRef, useState } from 'react'
import { cache, errorText, uuid } from './model'
import { number, t } from './i18n'
import type { Rooms } from './useRooms'

type Draft = { name: string; history: string; userIds: number[] }
type Payload = Draft & { action: 'createGroup'; clientId: string }
type Receipt = { roomId: number; invited?: number; failed?: number }
type Pending = { payload: Payload; receipt?: Receipt }

function summary(r: Receipt) {
  const parts = [t('群聊已创建')]
  if (r.invited) parts.push(t('已发出 {n} 个邀请，等待接受').replace('{n}', number(r.invited)))
  if (r.failed) parts.push(t('{n} 人未能邀请').replace('{n}', number(r.failed)))
  return parts.join(' · ')
}

export function useGroupCreation(chat: Rooms, view: object | undefined, close: () => void) {
  const { client } = chat
  const key = client.key + 'draft:group-creation'
  const [pending, setPending] = useState(() => {
    const saved = cache.get<Pending | null>(key, null)
    return saved?.payload?.action === 'createGroup' && Array.isArray(saved.payload.userIds) ? saved : null
  })
  const [busy, setBusy] = useState(false)
  const [slow, setSlow] = useState(false)
  const [failure, setFailure] = useState('')
  const [success, setSuccess] = useState('')
  const lock = useRef(false)
  const current = useRef(view)
  const room = useRef(chat.active?.id)
  const mounted = useRef(true)
  current.current = view
  room.current = chat.active?.id
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function remember(value: Pending | null) {
    setPending(value)
    if (value) cache.set(key, value)
    else cache.remove(key)
  }

  async function submit(draft?: Draft) {
    if (lock.current || (!pending && !draft)) return
    lock.current = true
    setBusy(true)
    setFailure('')
    const payload: Payload = pending?.payload || { action: 'createGroup', clientId: uuid(), ...draft! }
    let receipt = pending?.receipt
    const stillHere = () =>
      mounted.current &&
      current.current === view &&
      room.current === chat.active?.id &&
      !document.hidden &&
      !document.querySelector('dialog[open]:not(.social-dialog)')
    const timer = window.setTimeout(() => setSlow(true), 2000)
    try {
      if (!receipt) {
        remember({ payload })
        try {
          // Replaying the exact payload is safe even when a timed-out POST is still in flight.
          receipt = await client.social<Receipt>('/social', payload)
        } catch (error) {
          const { status, code } = (error ?? {}) as { status?: number; code?: string }
          if (!mounted.current) return
          // A proxy error on a replay cannot rule out a previously committed creation.
          const rejected = code === 'NO_ELIGIBLE_FRIENDS' || code === 'INVALID_INPUT'
          if (rejected || (!pending && status && status >= 400 && status < 500 && status !== 408)) {
            remember(null)
            setFailure(errorText(error))
            if (!stillHere()) chat.notice(errorText(error))
            return
          }
          receipt = await client
            .social<Receipt>('/social/creation?clientId=' + payload.clientId)
            .catch(() => undefined)
        }
        if (!mounted.current || !receipt?.roomId) return
        remember({ payload, receipt })
      }
      if (!stillHere()) return
      if (await chat.openCreatedGroup(receipt.roomId, stillHere)) {
        remember(null)
        close()
        setSuccess(summary(receipt))
      }
    } catch {
      if (mounted.current) setFailure(t('会话加载失败'))
    } finally {
      clearTimeout(timer)
      lock.current = false
      if (mounted.current) {
        setBusy(false)
        setSlow(false)
      }
    }
  }
  // The global toast attaches to the top dialog. Wait for React to unmount the picker first.
  useEffect(() => {
    if (!success) return
    chat.notice(success)
    setSuccess('')
  }, [success, chat.notice])
  useEffect(() => {
    if (!pending && !busy) setFailure('')
  }, [view])

  const message = pending?.receipt
    ? [summary(pending.receipt), failure].filter(Boolean).join(' · ')
    : busy
      ? slow
        ? t('仍在等待服务器确认…')
        : ''
      : pending
        ? t('创建结果待确认，请重试核查')
        : failure
  const action = pending?.receipt
    ? busy
      ? t('正在打开…')
      : t('打开群聊')
    : busy
      ? t('正在创建…')
      : pending
        ? t('重试核查')
        : t('创建群聊')
  return {
    busy,
    action,
    message,
    pending,
    submit,
    dismiss: () => {
      if (pending?.receipt && !busy) remember(null)
    },
  }
}
