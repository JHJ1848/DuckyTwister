import type { ReactNode } from 'react'

const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
function trimTail(text: string) {
  let end = text.length
  const balance: Record<string, number> = {}
  for (const ch of text) if ('()[]{}'.includes(ch)) balance[ch] = (balance[ch] || 0) + 1
  while (end > 0) {
    const ch = text[end - 1]
    if (/[.,!?;:…]/.test(ch)) {
      end--
      continue
    }
    if (pairs[ch] && balance[ch] > (balance[pairs[ch]] || 0)) {
      balance[ch]--
      end--
      continue
    }
    break
  }
  return text.slice(0, end)
}
export function LinkText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  let last = 0
  // Use text nodes only. Match Chinese delimiters without dropping balanced URL parentheses.
  for (const match of text.matchAll(
    /https?:\/\/(?:(?![,;]https?:\/\/)[^\s<>"'\x60，。；：、！？“”‘’（）【】《》「」『』])+/giu,
  )) {
    const offset = match.index!
    if (offset && /[a-z\d+_.-]/i.test(text[offset - 1])) continue
    const raw = trimTail(match[0])
    if (/[\p{Bidi_Control}\p{Cc}\\]/u.test(raw) || /^https?:\/\/[\/@]/i.test(raw)) continue
    try {
      const url = new URL(raw)
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) continue
      parts.push(
        text.slice(last, offset),
        <a
          key={offset}
          href={url.href}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          title={url.hostname}
          dir="ltr"
        >
          {raw}
        </a>,
      )
      last = offset + raw.length
    } catch {
      /* Leave malformed links as text. */
    }
  }
  return (
    <>
      {parts}
      {text.slice(last)}
    </>
  )
}
