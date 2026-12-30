import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AtSign,
  MessagesSquare,
  MessageSquarePlus,
  ArrowLeft,
  Bookmark,
  ChevronRight,
  Copy,
  Flag,
  Reply,
  Sticker,
  ShieldBan,
  Undo2,
} from 'lucide-react'
import { uuid, copy, errorText, type Message } from './model'
import { birdFile, birdName } from './Sticker'
import { getLocale } from './i18n'
import type { Rooms } from './useRooms'

type Target = { id: number; x: number; y: number; anchor: Element; keyboard: boolean }
export function useMessageMenu() {
  const [menu, setMenu] = useState<Target>()
  const timer = useRef(0)
  const blocked = useRef(0)
  const down = useRef<{ x: number; y: number; pointer: number; anchor: Element } | null>(null)
  const cancel = useCallback(() => clearTimeout(timer.current), [])
  const reset = useCallback(() => {
    cancel()
    down.current?.anchor.classList.remove('swipe-ready')
    down.current = null
  }, [cancel])
  const close = useCallback(() => {
    reset()
    setMenu(undefined)
  }, [reset])
  useEffect(() => {
    window.addEventListener('blur', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      reset()
      window.removeEventListener('blur', reset)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [reset])
  function bind(id: number, swipeReply: () => void) {
    return {
      tabIndex: 0,
      'aria-haspopup': 'menu' as const,
      'aria-expanded': menu?.id === id,
      onPointerDown: (e: React.PointerEvent) => {
        reset()
        blocked.current = 0
        if (e.pointerType === 'mouse' || !e.isPrimary) return
        if (e.clientX < 18 || e.clientX > innerWidth - 18) return
        const { clientX: x, clientY: y, currentTarget: anchor } = e
        if ((e.target as Element).closest('input,audio,textarea,[contenteditable]')) return
        down.current = { x, y, anchor, pointer: e.pointerId }
        timer.current = window.setTimeout(() => {
          if (!anchor.isConnected) return reset()
          blocked.current = Date.now() + 900
          setMenu({ id, x, y, anchor, keyboard: false })
        }, 480)
      },
      onPointerMove: (e: React.PointerEvent) => {
        const start = down.current
        if (!start || start.pointer !== e.pointerId || start.anchor !== e.currentTarget) return
        const delta = e.clientX - start.x
        const vertical = Math.abs(e.clientY - start.y)
        if (vertical > 9 && vertical > Math.abs(delta)) return reset()
        e.currentTarget.classList.toggle(
          'swipe-ready',
          e.pointerType === 'touch' && delta > 62 && vertical < 30,
        )
        if (Math.hypot(delta, vertical) > 9) cancel()
      },
      onPointerUp: (e: React.PointerEvent) => {
        const start = down.current
        if (!start || start.pointer !== e.pointerId || start.anchor !== e.currentTarget) return
        reset()
        if (e.pointerType !== 'touch' || !e.isPrimary || menu || blocked.current > Date.now()) return
        if (e.clientX - start.x > 62 && Math.abs(e.clientY - start.y) < 30) {
          blocked.current = Date.now() + 450
          swipeReply()
        }
      },
      onPointerCancel: reset,
      onLostPointerCapture: reset,
      onContextMenu: (e: React.MouseEvent) => {
        e.preventDefault()
        reset()
        if (e.button !== 2) blocked.current = Date.now() + 900
        setMenu({ id, x: e.clientX, y: e.clientY, anchor: e.currentTarget, keyboard: false })
      },
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        setMenu({ id, x: rect.left + rect.width / 2, y: rect.bottom, anchor: e.currentTarget, keyboard: true })
      },
      onClickCapture: (e: React.MouseEvent) => {
        if (menu?.id !== id && Date.now() >= blocked.current) return
        blocked.current = 0
        e.preventDefault()
        e.stopPropagation()
      },
    }
  }
  return { menu, bind, close }
}

export function MessageMenu({
  target,
  message,
  chat,
  close,
  reply,
  mention,
  replies,
  recall,
}: {
  target: Target
  message: Message
  chat: Rooms
  close: () => void
  mention: () => void
  replies: () => void
  reply: () => void
  recall: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState<'actions' | 'report' | 'block'>('actions')
  const [busy, working] = useState(false)
  const [issue, fail] = useState('')
  const act = async (reason?: string) => {
    if (busy) return
    working(true)
    fail('')
    try {
      if (reason) {
        if (chat.active?.kind === 'group')
          await chat.client.social('/social', {
            action: 'report',
            clientId: uuid(),
            roomId: message.roomId,
            messageId: message.id,
            reason,
          })
        else await chat.client.report(message, reason)
        chat.notice('举报已提交')
      } else await chat.block(message.user.id, true)
      close()
    } catch (e) {
      fail(errorText(e))
    } finally {
      working(false)
    }
  }
  useLayoutEffect(() => {
    const el = ref.current!
    const position = () => {
      const viewport = window.visualViewport
      const top = (viewport?.offsetTop || 0) + 8,
        left = (viewport?.offsetLeft || 0) + 8
      const right = left + (viewport?.width || innerWidth) - 16
      const bottom = top + (viewport?.height || innerHeight) - 16
      el.style.maxHeight = Math.max(44, bottom - top) + 'px'
      const { offsetWidth: w, offsetHeight: h } = el
      const box = target.anchor.getBoundingClientRect()
      const above = box.top - h - 7,
        below = box.bottom + 7
      let x = target.x + 3,
        y = target.y + 5
      if (below + h <= bottom && below - target.y < 90) y = below
      else if (above >= top && target.y - above - h < 90) y = above
      else if (box.left - w - 7 >= left) x = box.left - w - 7
      else if (box.right + w + 7 <= right) x = box.right + 7
      else if (above >= top) y = above
      else if (below + h <= bottom) y = below
      el.style.left = Math.max(left, Math.min(x, right - w)) + 'px'
      el.style.top = Math.max(top, Math.min(y, bottom - h)) + 'px'
    }
    position()
    if (target.keyboard)
      el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    function outside(e: Event) {
      if (e.target instanceof Node && !el.contains(e.target)) close()
    }
    const back = (e: Event) => {
      e.preventDefault()
      if (step !== 'actions') {
        setStep('actions')
        fail('')
        return
      }
      close()
      if (target.keyboard && target.anchor instanceof HTMLElement) target.anchor.focus({ preventScroll: true })
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') back(e)
      if (e.key === 'Tab') {
        close()
        return
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const items = Array.from(el.querySelectorAll('button'))
      const current = items.findIndex((b) => b === document.activeElement)
      const i =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : (current + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
      items[i]?.focus({ preventScroll: true })
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('scroll', outside, true)
    window.addEventListener('keydown', key)
    window.addEventListener('duckytwister-back', back)
    window.addEventListener('resize', position)
    window.visualViewport?.addEventListener('resize', position)
    window.visualViewport?.addEventListener('scroll', position)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('scroll', outside, true)
      window.removeEventListener('keydown', key)
      window.removeEventListener('duckytwister-back', back)
      window.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('scroll', position)
    }
  }, [target, close, step, issue])
  const star = chat.saved.includes(message.id)
  return (
    <div
      className={'message-menu' + (step === 'actions' ? '' : ' safety-menu')}
      ref={ref}
      role="menu"
      aria-label={step === 'actions' ? '消息操作' : step === 'report' ? '举报原因' : '屏蔽确认'}
      onContextMenu={(e) => e.preventDefault()}
    >
      {step !== 'actions' ? (
        <>
          <button
            role="menuitem"
            className="menu-return"
            onClick={() => {
              fail('')
              setStep('actions')
            }}
          >
            <ArrowLeft />
            {step === 'report' ? '选择举报原因' : '屏蔽此人？'}
          </button>
          {step === 'report' ? (
            ['垃圾广告', '骚扰或辱骂', '欺诈或可疑链接', '不适宜的内容', '其他违规行为'].map((reason) => (
              <button key={reason} role="menuitem" disabled={busy} onClick={() => void act(reason)}>
                {reason}
                <ChevronRight />
              </button>
            ))
          ) : (
            <>
              <p>你将看不到对方的消息和在线状态。可在设置中解除。</p>
              <button className="recall-action" role="menuitem" disabled={busy} onClick={() => void act()}>
                <ShieldBan />
                确认屏蔽
              </button>
            </>
          )}
          {issue && (
            <p className="danger" role="alert">
              {issue}
            </p>
          )}
        </>
      ) : (
        <>
          <button
            role="menuitem"
            onClick={() => {
              close()
              reply()
            }}
          >
            <Reply />
            回复
          </button>
          {chat.client.imV5 &&
            !message.user.bot &&
            !message.voice &&
            !message.expired &&
            !message.stickerId &&
            !message.officialSticker && (
              <button
                role="menuitem"
                onClick={() => {
                  close()
                  window.dispatchEvent(new CustomEvent('ducky-share', { detail: { messageId: message.id } }))
                }}
              >
                <MessagesSquare />
                分享至会话
              </button>
            )}
          {chat.client.imV2 && (
            <>
              {message.user.id !== chat.me.id && (
                <button
                  role="menuitem"
                  onClick={() => {
                    close()
                    mention()
                  }}
                >
                  <AtSign />
                  提及对方
                </button>
              )}
              <button
                role="menuitem"
                onClick={() => {
                  close()
                  replies()
                }}
              >
                <MessagesSquare />
                查看回复
              </button>
            </>
          )}
          {chat.client.imV3 && (message.image || message.officialSticker) && (
            <button
              role="menuitem"
              onClick={() => {
                const svg = target.anchor.querySelector<SVGSVGElement>('svg[data-bird]')
                close()
                void (async () => {
                  const source = message.officialSticker && svg ? await birdFile(svg) : message.id
                  const { duplicate } = await chat.client.addSticker(
                    source,
                    message.officialSticker ? birdName(message.officialSticker, getLocale()) : undefined,
                  )
                  chat.notice(duplicate ? '已在我的表情中' : '已添加到我的表情')
                })().catch((e) => chat.notice(errorText(e)))
              }}
            >
              <Sticker />
              添加到表情
            </button>
          )}
          {message.text && (
            <button
              role="menuitem"
              onClick={() => {
                close()
                void copy(message.text)
                  .then(() => {
                    chat.notice('已复制')
                  })
                  .catch((e) => chat.notice(errorText(e)))
              }}
            >
              <Copy />
              复制
            </button>
          )}
          <button
            role="menuitem"
            onClick={() => {
              close()
              chat.bookmark(message)
            }}
          >
            <Bookmark fill={star ? 'currentColor' : 'none'} />
            {star ? '取消收藏' : '收藏'}
          </button>
          <button
            role="menuitem"
            onClick={() => {
              close()
              // Feedback is intentionally detached from the message and its author.
              window.dispatchEvent(new Event('ducky-feedback'))
            }}
          >
            <MessageSquarePlus />
            反馈问题
          </button>
          {message.user.id !== chat.me.id ? (
            <>
              {chat.active?.kind === 'group' && chat.active.role !== 'member' && (
                <button
                  role="menuitem"
                  onClick={() => {
                    close()
                    recall()
                  }}
                >
                  <Undo2 />
                  撤回
                </button>
              )}
              {chat.active?.kind !== 'direct' && (
                <button role="menuitem" onClick={() => setStep('report')}>
                  <Flag />
                  举报
                </button>
              )}
              <button role="menuitem" onClick={() => setStep('block')}>
                <ShieldBan />
                屏蔽
              </button>
            </>
          ) : (
            <button
              className="recall-action"
              role="menuitem"
              onClick={() => {
                close()
                recall()
              }}
            >
              <Undo2 />
              撤回
            </button>
          )}
        </>
      )}
    </div>
  )
}
