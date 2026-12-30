import { useLayoutEffect, useRef, useState } from 'react'
import { cache } from './model'
import { t } from './i18n'
import './glass-control.css'

const key = 'appearance:glass'
type Glass = { value: number; manual: boolean }
function read(): Glass {
  const g = cache.get<Glass>(key, { value: 50, manual: false })
  return g && Number.isInteger(g.value) && g.value >= 0 && g.value <= 100 ? g : { value: 50, manual: false }
}
const contrast = matchMedia('(forced-colors: active), (prefers-contrast: more)')
const reduced = matchMedia('(prefers-reduced-transparency: reduce)')
const supported =
  CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)')
let current = read()
function paint(g: Glass) {
  current = g
  const root = document.documentElement
  root.style.setProperty('--glass-strength', String(g.value / 100))
  root.dataset.glass = String(g.value)
  root.toggleAttribute(
    'data-glass-solid',
    !supported ||
      contrast.matches ||
      (!g.manual && (reduced.matches || (navigator.hardwareConcurrency || 8) <= 2)),
  )
}
const repaint = () => paint(current)
contrast.addEventListener?.('change', repaint)
reduced.addEventListener?.('change', repaint)
repaint()

export function GlassControl() {
  const saved = useRef(read())
  const [committed, setCommitted] = useState(saved.current)
  const [draft, set] = useState(committed)
  const { value } = draft
  const dirty = value !== committed.value || draft.manual !== committed.manual
  const [error, fail] = useState(false)
  useLayoutEffect(() => paint(draft), [draft])
  useLayoutEffect(() => () => paint(saved.current), [])
  function apply() {
    if (!cache.set(key, draft)) return fail(true)
    saved.current = draft
    fail(false)
    setCommitted(draft)
  }
  return (
    <section className="glass-control">
      <label htmlFor="glass-strength">
        {t('玻璃透明度')} <output>{value}%</output>
      </label>
      <input
        id="glass-strength"
        type="range"
        min="0"
        max="100"
        value={value}
        onChange={(e) => set({ value: e.target.valueAsNumber, manual: true })}
      />
      <div className="glass-scale">
        <span>{t('不透明')}</span>
        <span>{t('通透')}</span>
      </div>
      <small>
        {!supported || contrast.matches
          ? t('当前使用高对比度或不支持模糊，已保留实色背景。')
          : !draft.manual && (reduced.matches || (navigator.hardwareConcurrency || 8) <= 2)
            ? t('已减少透明效果。拖动滑杆可单独为本应用启用。')
            : t('仅调整应用内的玻璃材质，文字和图片保持清晰。')}
      </small>
      {error && <small role="alert">{t('无法保存，请检查本地存储。')}</small>}
      <div className="glass-actions">
        <button onClick={() => set({ value: 50, manual: false })}>{t('恢复默认')}</button>
        <button
          disabled={!dirty}
          onClick={() => {
            set(committed)
            fail(false)
          }}
        >
          {t('取消')}
        </button>
        <button disabled={!dirty} onClick={apply}>
          {t('保存')}
        </button>
      </div>
    </section>
  )
}
