import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cache, native, uuid } from './model'
import { t } from './i18n'
import { useSocial } from './Social'
import { Logo } from './ui'
import './guide.css'

const steps = [
  ['.social-rail,.social-open,.chat-heading', '会话与广场', '这里是公共广场。发言前，先看看当前会话名称。'],
  ['[data-social-tab=contacts],.social-open', '联系人', '点头像添加好友。对方同意后，就可以单独聊天。'],
  ['.compose-row', '聊天与附件', '把图片拖到这里，排好顺序再发送。'],
  ['.emoji-tool,.compose-row', '表情与语音', '表情可以连续点。第一次录音时，我们会请求麦克风权限。'],
  ['.head-tools', '查找与整理', '在这里找回图片和消息，也能回到原文。'],
  [
    '.roster footer .icon-btn:last-child,.head-tools .icon-btn:last-child',
    '设置与帮助',
    '在这里调整通知、管理存储，或重新查看引导。',
  ],
]
function visible(selector: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].find(
    (e) => e.getClientRects().length && e.offsetWidth > 0,
  )
}
export function Guide() {
  const { chat, data } = useSocial()
  const { client } = chat
  const key = client.key + 'guide6:' + (native || 'web')
  const [step, set] = useState(-1)
  const [mode, modeSet] = useState<'all' | 'return' | 'device'>('all')
  const ran = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null),
    card = useRef<HTMLDivElement>(null),
    ring = useRef<HTMLDivElement>(null)
  const [mobile, mobileSet] = useState(() => innerWidth < 760)
  const [trial, done] = useState(false)
  const finish = () => {
    set(-1)
    cache.set(key, 6)
    if (client.imV5) void client.social('/social', { action: 'guideDone', clientId: uuid() }).catch(() => {})
  }
  useEffect(() => {
    const start = () => {
      ran.current = true
      modeSet('all')
      done(false)
      set(0)
    }
    window.addEventListener('ducky-guide', start)
    return () => window.removeEventListener('ducky-guide', start)
  }, [])
  useEffect(() => {
    if (!data || !chat.active || ran.current || cache.get<number>(key, -1) === 6) return
    try {
      if (localStorage.getItem('ducky:skip-guide') === '1') return
    } catch {}
    const timer = setInterval(() => {
      if (document.querySelector('dialog[open]') || document.hidden) return
      clearInterval(timer)
      if (ran.current) return
      ran.current = true
      const previous = cache.get<number>(key, -1)
      const seen = (data.settings as { guideDone?: boolean }).guideDone
      modeSet(previous >= 0 || client.fresh ? 'all' : seen ? 'device' : 'return')
      set(previous >= 0 && previous < 6 ? previous : client.fresh ? 0 : seen ? 2 : 1)
    }, 650)
    return () => clearInterval(timer)
  }, [data, chat.active?.id, key, client])
  useLayoutEffect(() => {
    const d = dialog.current
    if (!d || step < 0) return
    cache.set(key, step)
    const prior = document.activeElement
    d.showModal()
    const layout = () => {
      mobileSet(innerWidth < 760)
      const v = window.visualViewport
      const w = v?.width || innerWidth,
        h = v?.height || innerHeight
      const top = v?.offsetTop || 0,
        left = v?.offsetLeft || 0
      const selector =
        step === 0 && innerWidth >= 760
          ? '.social-nav,.chat-heading'
          : step === 3
            ? '.emoji-tool'
            : step === 1 && !client.imV5
              ? '.people,.chat-heading'
              : steps[step][0]
      const rect = visible(selector)?.getBoundingClientRect()
      const voice = step === 3 ? visible('.compose-row [data-voice-start]')?.getBoundingClientRect() : undefined
      if (!card.current || !ring.current) return
      const x = rect ? Math.max(left + 5, rect.left - 4) : left + w / 2,
        y = rect ? Math.max(top + 5, rect.top - 4) : top + h / 2
      const width = rect ? Math.min(w - 10, Math.max(rect.width, (voice?.right ?? 0) - rect.left) + 8) : 0,
        height = rect ? Math.min(h - 10, rect.height + 8) : 0
      Object.assign(ring.current.style, {
        left: x + 'px',
        top: y + 'px',
        width: width + 'px',
        height: height + 'px',
      })
      const c = card.current
      c.style.maxHeight = Math.max(120, h - 32) + 'px'
      c.style.width = Math.max(140, Math.min(354, w - 28)) + 'px'
      const above = y - top > h + top - y - height
      c.dataset.side = above ? 'above' : 'below'
      const l = Math.min(left + w - c.offsetWidth - 14, Math.max(left + 14, x + width / 2 - c.offsetWidth / 2))
      c.style.left = l + 'px'
      c.style.setProperty('--tip', Math.min(c.offsetWidth - 24, Math.max(24, x + width / 2 - l)) + 'px')
      c.style.top =
        Math.max(
          top + 14,
          Math.min(top + h - c.offsetHeight - 14, above ? y - 17 - c.offsetHeight : y + height + 17),
        ) + 'px'
    }
    const back = (e: Event) => {
      e.preventDefault()
      finish()
    }
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') next()
      if (e.key === 'ArrowLeft' && step > 0) set(step - 1)
    }
    const obs = new ResizeObserver(layout)
    if (card.current) obs.observe(card.current)
    layout()
    window.addEventListener('resize', layout)
    window.addEventListener('scroll', layout, true)
    window.addEventListener('keydown', keys)
    window.addEventListener('duckytwister-back', back)
    visualViewport?.addEventListener('resize', layout)
    visualViewport?.addEventListener('scroll', layout)
    return () => {
      obs.disconnect()
      window.removeEventListener('resize', layout)
      window.removeEventListener('scroll', layout, true)
      window.removeEventListener('keydown', keys)
      window.removeEventListener('duckytwister-back', back)
      visualViewport?.removeEventListener('resize', layout)
      visualViewport?.removeEventListener('scroll', layout)
      d.close()
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true })
    }
  }, [step, mode])
  const last = mode !== 'all' || step === 5
  function next() {
    if (last) finish()
    else set(step + 1)
  }
  if (step < 0) return null

  return (
    <dialog
      ref={dialog}
      className="guide"
      aria-labelledby="guide-name"
      onCancel={(e) => {
        e.preventDefault()
        finish()
      }}
    >
      <div className="guide-ring" ref={ring} />
      <div className="guide-card" ref={card}>
        <div className="guide-label">
          <Logo size={24} />
          <span>{mode === 'all' ? step + 1 + ' / 6' : t('新版提示')}</span>
          <button onClick={finish}>{t('跳过')}</button>
        </div>
        <h3 id="guide-name">{t(steps[step][1])}</h3>
        <p aria-live="polite">
          {step === 2 && mobile ? t('点图片按钮多选照片，确认顺序后再发送。') : t(steps[step][2])}
        </p>
        {step === 2 && !mobile && (
          <div
            className="guide-try"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              if (e.dataTransfer.getData('application/x-practice') === 'bird') done(true)
            }}
          >
            <button
              draggable
              onClick={() => done(true)}
              onDragStart={(e) => e.dataTransfer.setData('application/x-practice', 'bird')}
            >
              <Logo size={29} />
            </button>
            {trial ? t('接住了，没有发送') : t('试着把小鸟拖到这里')}
          </div>
        )}
        <footer>
          {mode === 'all' ? (
            <button disabled={step === 0} onClick={() => set(step - 1)}>
              {t('上一步')}
            </button>
          ) : (
            <button
              onClick={() => {
                modeSet('all')
                set(0)
              }}
            >
              {t('完整引导')}
            </button>
          )}
          <button className="primary" onClick={next}>
            {last ? t('完成') : t('下一步')}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
