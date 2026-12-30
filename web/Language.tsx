import { Languages } from 'lucide-react'
import { locales, setLocale, useLocale, type Locale } from './i18n'
export function Language({ compact = false }: { compact?: boolean }) {
  const lang = useLocale()
  return (
    <label className={compact ? 'lang-picker mini-lang' : 'lang-picker'}>
      <Languages size={17} />
      {!compact && <span>语言</span>}
      <select value={lang} aria-label="语言" onChange={(e) => setLocale(e.target.value as Locale)}>
        {locales.map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  )
}
