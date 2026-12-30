import { useSyncExternalStore } from 'react'
import messages from './locales/messages'
import './i18n.css'

export const locales = [
  { code: 'zh-CN', name: '简体中文' },
  { code: 'zh-TW', name: '繁體中文' },
  { code: 'en', name: 'English' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
] as const
export type Locale = (typeof locales)[number]['code']
const key = 'duckytwister:language'
function detect(): Locale {
  try {
    const saved = localStorage.getItem(key)
    const match = locales.find((item) => item.code === saved)
    if (match) return match.code
  } catch {
    /* Private browsing can disable storage. */
  }
  const language = (navigator.languages?.[0] || navigator.language || 'en').replaceAll('_', '-').toLowerCase()
  if (/^zh(?:-|$)/.test(language))
    return /-(hant|tw|hk|mo)(-|$)/.test(language) && !language.includes('-hans') ? 'zh-TW' : 'zh-CN'
  return language.split('-')[0] === 'ja' ? 'ja' : language.split('-')[0] === 'ko' ? 'ko' : 'en'
}
let current = detect()
document.documentElement.lang = current
const listeners = new Set<() => void>()
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export const getLocale = () => current
export const useLocale = () => useSyncExternalStore(subscribe, getLocale)
export function setLocale(code: Locale) {
  if (!locales.some((item) => item.code === code)) return
  try {
    localStorage.setItem(key, code)
  } catch {
    /* Keep this tab's selection. */
  }
  current = code
  document.documentElement.lang = current
  listeners.forEach((fn) => fn())
}
export const brand = () =>
  current === 'zh-TW' ? '太鳥轉轉轉' : current === 'zh-CN' ? '太鸟转转转' : 'Ducky Twister'
const formats = new Map<Locale, Intl.NumberFormat>()
export function number(value: number) {
  if (!formats.has(current)) formats.set(current, new Intl.NumberFormat(current))
  return formats.get(current)!.format(value)
}

const indices = { 'zh-TW': 0, en: 1, ja: 2, ko: 3 } as const
// Only authored UI keys and known server errors are translated. User strings never enter this path.
export function t(source: string): string {
  if (typeof source !== 'string') return t('请求失败')
  const label = source.trim()
  if (!label) return source
  const row = Object.prototype.hasOwnProperty.call(messages, label) ? messages[label] : undefined
  if (!row) return source
  const translated = current === 'zh-CN' ? label : row[indices[current]] || row[1]
  return source.replace(label, () => translated)
}

// Only used by the compiler for explicitly listed constant UI tables.
export function labelTable<T extends object>(source: T): T {
  const nested = new Map<object, object>()
  return new Proxy(source, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (typeof value === 'string') return t(value)
      if (!Array.isArray(value)) return value
      if (!nested.has(value)) nested.set(value, labelTable(value))
      return nested.get(value)
    },
  })
}
