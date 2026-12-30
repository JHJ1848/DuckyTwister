import { cache } from './model'
import './feedback.css'

export type SoundSetting = 'notifications' | 'effects' | 'mentions'
export const soundEnabled = (setting: SoundSetting) => cache.get(setting, true)
type Cue = 'incoming' | 'mention' | 'sent' | 'tap' | 'recalled' | 'hover' | 'press' | 'release'
let context: AudioContext | undefined
let lastAlert = -Infinity
let lastMention = -Infinity
const playingEffects = new Set<OscillatorNode>()
let recording = false
export function setRecording(active: boolean) {
  recording = active
  if (active) {
    for (const effect of playingEffects) effect.disconnect()
    playingEffects.clear()
  }
}
let nativeMuted = false
if (
  location.origin === 'https://localhost' &&
  new URLSearchParams(location.search).get('native') === 'android'
) {
  nativeMuted = true
  let port: MessagePort | undefined
  window.addEventListener('message', (e) => {
    if (e.data !== 'duckytwister-audio-state' || !e.ports[0]) return
    port?.close()
    port = e.ports[0]
    port.onmessage = ({ data }) => {
      try {
        nativeMuted = JSON.parse(data).muted !== false
      } catch {
        nativeMuted = true
      }
    }
  })
}
// Unlock only after an actual interaction. No playback queue on resume.
export function unlockAudio() {
  if (
    !window.AudioContext ||
    (!soundEnabled('notifications') && !soundEnabled('effects') && !soundEnabled('mentions'))
  )
    return
  try {
    context ??= new AudioContext({ latencyHint: 'interactive' })
    if (context.state === 'suspended') void context.resume().catch(() => {})
  } catch {
    /* Silent when audio is unavailable. */
  }
}
export function play(cue: Cue) {
  const setting = cue === 'incoming' ? 'notifications' : cue === 'mention' ? 'mentions' : 'effects'
  if (nativeMuted || recording || !soundEnabled(setting)) return
  const ctx = context
  if (!ctx || ctx.state !== 'running') return
  if (cue === 'incoming' || cue === 'mention') {
    const now = performance.now()
    if (now - (cue === 'mention' ? lastMention : lastAlert) < 1250) return
    if (cue === 'mention') lastMention = now
    lastAlert = now
  }
  // Sub-second, non-musical UI transients: glass ping, bubble, tiny key and soft drop.
  const partial = (start: number, end: number, duration: number, gain: number, lag = 0) => {
    const at = ctx.currentTime + lag
    const source = ctx.createOscillator(),
      volume = ctx.createGain()
    source.type = 'sine'
    source.frequency.setValueAtTime(start, at)
    source.frequency.exponentialRampToValueAtTime(end, at + duration * 0.6)
    volume.gain.setValueAtTime(0.00001, at)
    volume.gain.linearRampToValueAtTime(gain, at + 0.004)
    volume.gain.exponentialRampToValueAtTime(0.00001, at + duration)
    source.connect(volume).connect(ctx.destination)
    playingEffects.add(source)
    source.start(at)
    source.stop(at + duration + 0.002)
    source.onended = () => {
      playingEffects.delete(source)
      source.disconnect()
      volume.disconnect()
    }
  }
  if (cue === 'mention') {
    partial(940, 1720, 0.15, 0.075)
    partial(1970, 1760, 0.22, 0.051, 0.085)
  } else if (cue === 'incoming') {
    partial(1220, 1160, 0.32, 0.09)
    partial(2800, 2770, 0.135, 0.021)
    partial(1560, 1530, 0.235, 0.04, 0.054)
  } else if (cue === 'sent') {
    partial(580, 1160, 0.126, 0.066)
    partial(1640, 1930, 0.075, 0.014)
  } else if (cue === 'recalled') partial(900, 430, 0.135, 0.058)
  else if (cue === 'hover') partial(1830, 2160, 0.036, 0.012)
  else if (cue === 'press') {
    partial(980, 510, 0.047, 0.038)
    partial(2320, 1510, 0.019, 0.012)
  } else if (cue === 'release') partial(1330, 1910, 0.055, 0.026)
  else partial(1740, 1250, 0.052, 0.034)
}

export function installFeedback(): () => void {
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  const button = (target: EventTarget | null) =>
    target instanceof Element
      ? target.closest<HTMLButtonElement>('button:enabled:not([aria-disabled="true"])')
      : null
  let held: { target: HTMLButtonElement; id: number | string } | undefined
  const last = { hover: -Infinity, press: -Infinity, release: -Infinity }
  function tick(cue: keyof typeof last) {
    const now = performance.now()
    if (now - last[cue] < (cue === 'hover' ? 110 : 45)) return
    last[cue] = now
    play(cue)
  }
  function reset() {
    if (held) delete held.target.dataset.pressed
    held = undefined
  }
  function press(target: HTMLButtonElement, id: number | string) {
    reset()
    held = { target, id }
    target.dataset.pressed = ''
    tick('press')
  }
  window.addEventListener(
    'pointerover',
    (e) => {
      if (e.pointerType !== 'mouse' || e.buttons || held) return
      const target = button(e.target)
      if (target && target !== button(e.relatedTarget)) tick('hover')
    },
    options,
  )
  window.addEventListener(
    'pointerdown',
    (e) => {
      const target = button(e.target)
      if (!context && target?.classList.contains('send'))
        requestAnimationFrame(() => setTimeout(unlockAudio, 60))
      else unlockAudio()
      if (target && e.isPrimary && e.button === 0) press(target, e.pointerId)
    },
    options,
  )
  window.addEventListener(
    'pointerup',
    (e) => {
      if (held?.id !== e.pointerId) return
      // Touch implicitly captures the pointer even when the finger slides off.
      if (button(document.elementFromPoint(e.clientX, e.clientY)) === held.target) tick('release')
      reset()
    },
    options,
  )
  window.addEventListener(
    'pointercancel',
    (e) => {
      if (held?.id === e.pointerId) reset()
    },
    options,
  )
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.repeat || e.isComposing) return
      // Initialising the audio device can block the first outgoing frame.
      if (!context && e.target instanceof HTMLTextAreaElement && e.key === 'Enter') {
        requestAnimationFrame(() => setTimeout(unlockAudio, 60))
        return
      }
      unlockAudio()
      if (e.key !== 'Enter' && e.key !== ' ') return
      const target = button(e.target)
      if (target) press(target, e.key)
    },
    options,
  )
  window.addEventListener(
    'keyup',
    (e) => {
      if (held?.id !== e.key) return
      if (button(e.target) === held.target) tick('release')
      reset()
    },
    options,
  )
  window.addEventListener('blur', reset, { signal: controller.signal })
  return () => {
    controller.abort()
    reset()
  }
}
