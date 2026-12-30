import { background } from './visibility'
import { useImperativeHandle, type Ref, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Keyboard, Mic, Pause, Play, RotateCcw, Square, X } from 'lucide-react'
import { version, build, cache, native, type Client, type Message } from './model'
import { IconButton, Spinner } from './ui'
import { setRecording } from './sounds'
import { host } from './WindowChrome'
import './voice.css'

// Do not attach an exception object, user identifier, device label, URL, or audio to these diagnostics.
export function voiceTrace(stage: string, code: string) {
  const platform = ['windows', 'android', 'ios'].includes(native) ? native : 'web'
  window.dispatchEvent(
    new CustomEvent('ducky-voice-diagnostic', { detail: { platform, version, build, stage, code } }),
  )
}

function openSettings() {
  if (host) host.postMessage('ducky:window:microphoneSettings')
  else if (bridge) void bridge.postMessage('settings').catch(() => {})
  else if (native === 'android') {
    const files = (window as Window & { duckyFiles?: { postMessage: (s: string) => void } }).duckyFiles
    files?.postMessage(JSON.stringify({ action: 'microphoneSettings' }))
  }
}

type Clip = { file: File; duration: number }
type RecorderProps = {
  entry?: Ref<() => void>
  scope?: string
  disabledReason?: string
  onSend: (file: File, duration: number) => boolean | void
  notify: (text: string) => void
}
type Phase = 'idle' | 'ready' | 'request' | 'record' | 'finish' | 'review'
type Action = 'review' | 'send'
type VoiceBridge = {
  postMessage: (action: 'permission' | 'settings' | 'start' | 'stop' | 'meter' | 'cancel') => Promise<unknown>
}
const bridge =
  native === 'ios'
    ? (window as Window & { webkit?: { messageHandlers?: { duckyVoice?: VoiceBridge } } }).webkit
        ?.messageHandlers?.duckyVoice
    : undefined
type Session = {
  chunks: Blob[]
  stream?: MediaStream
  context?: AudioContext
  recorder?: MediaRecorder
  interval?: number
  deadline?: number
  started?: number
  cancel: boolean
  finishing?: boolean
  released?: boolean
  scope: string
  finger?: { id: number; y: number }
}
let stopPlayback: (() => void) | undefined
let capturing = false
function release(s: Session) {
  if (bridge && !s.finishing) void bridge.postMessage('cancel').catch(() => {})
  clearInterval(s.interval)
  clearTimeout(s.deadline)
  if (s.stream)
    for (const track of s.stream.getTracks()) {
      track.onended = track.onmute = null
    }
  if (s.recorder && !s.finishing) {
    s.recorder.ondataavailable = s.recorder.onerror = s.recorder.onstop = null
    s.chunks.length = 0
  }
  if (s.recorder?.state === 'recording') s.recorder.stop()
  s.stream?.getTracks().forEach((track) => track.stop())
  void s.context?.close().catch(() => {})
  s.context = undefined
  capturing = false
  setRecording(false)
}

function meter(s: Session) {
  try {
    const ctx = (s.context = new AudioContext())
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    ctx.createMediaStreamSource(s.stream!).connect(analyser)
    const samples = new Uint8Array(analyser.fftSize)
    return () => {
      analyser.getByteTimeDomainData(samples)
      let peak = 0
      for (const n of samples) peak = Math.max(peak, Math.abs(n - 128))
      return Math.min(1, peak / 48)
    }
  } catch {
    return () => 0
  }
}

export function VoiceRecorder({ entry, onSend, notify, disabledReason, scope = 'default' }: RecorderProps) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [hold, setHold] = useState(false)
  const [cancel, setCancel] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [levels, setLevels] = useState<number[]>([])
  const [clip, setClip] = useState<Clip>()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const deviceKey = scope + ':voice-device'
  const [device, setDevice] = useState(() => cache.get<string>(deviceKey, ''))
  const [denied, setDenied] = useState(false)
  const [hint, setHint] = useState('')
  const taskScope = useRef(scope)
  taskScope.current = scope
  const session = useRef<Session | null>(null)
  const callbacks = useRef({ onSend, notify })
  callbacks.current = { onSend, notify }
  const active = phase !== 'idle'
  const touch = matchMedia('(pointer: coarse)').matches

  function discard(close = false) {
    const current = session.current
    session.current = null
    if (current) release(current)
    setCancel(false)
    setPhase(close ? 'idle' : 'ready')
    if (close) {
      setHold(false)
      setHint('')
      setDenied(false)
    }
    setClip(undefined)
  }
  function interrupt(s: Session) {
    if (session.current !== s) return
    voiceTrace('capture', 'INTERRUPTED')
    discard(true)
    callbacks.current.notify('录音已中断，请重新录制')
  }
  function finish(action: Action) {
    const s = session.current
    if (!s || s.finishing) return
    if (s.cancel) {
      voiceTrace('capture', 'CANCELLED')
      discard()
      return
    }
    if (s.started == null) {
      // The system permission sheet may consume pointerup. Never start on a stale hold.
      s.released = true
      return
    }
    if (!bridge && s.recorder?.state !== 'recording') return
    const elapsed = (performance.now() - s.started) / 1000
    if (elapsed < 1) {
      voiceTrace('capture', 'TOO_SHORT')
      discard()
      callbacks.current.notify('说话时间太短，请录制至少 1 秒')
      return
    }
    const duration = Math.min(60, Math.max(1, Math.round(elapsed)))
    s.finishing = true
    setPhase('finish')
    const complete = (blob: Blob) => {
      if (session.current !== s) return
      if (background() || s.scope !== taskScope.current || disabledReason) {
        discard(true)
        return
      }
      session.current = null
      if (blob.size > 2 * 1024 * 1024) {
        voiceTrace('encode', 'TOO_LARGE')
        setPhase('ready')
        callbacks.current.notify('语音超过 2 MB，请缩短后重新录制')
        return
      }
      if (!blob.size) {
        voiceTrace('encode', 'EMPTY')
        setPhase('ready')
        callbacks.current.notify('没有录到声音，请重试')
        return
      }
      const ext = blob.type === 'audio/mp4' ? 'm4a' : blob.type.split('/')[1]
      const file = new File([blob], 'voice.' + ext, { type: blob.type })
      if (action === 'send' && callbacks.current.onSend(file, duration) !== false) {
        setPhase('ready')
      } else {
        setHold(false)
        setClip({ file, duration })
        setPhase('review')
      }
    }
    if (bridge) {
      void bridge
        .postMessage('stop')
        .then((bytes) => {
          if (!Array.isArray(bytes) || bytes.length > 2097152) return interrupt(s)
          complete(new Blob([new Uint8Array(bytes)], { type: 'audio/mp4' }))
        })
        .catch(() => interrupt(s))
    } else if (s.recorder) {
      const mime = s.recorder.mimeType.split(';')[0]
      s.recorder.onstop = () => complete(new Blob(s.chunks, { type: mime }))
    }
    release(s)
  }
  async function start(finger?: Session['finger'], selected = device) {
    if (disabledReason) {
      voiceTrace('entry', 'DISABLED')
      notify(disabledReason)
      return
    }
    if (session.current || capturing) return
    if (!bridge && (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)) {
      voiceTrace('capture', 'UNAVAILABLE')
      notify('当前环境无法录音，请使用支持麦克风的安全连接')
      return
    }
    const mimeType = bridge
      ? 'audio/mp4'
      : ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) =>
          MediaRecorder.isTypeSupported(t),
        )
    if (!mimeType) {
      voiceTrace('encode', 'UNSUPPORTED')
      notify('录音格式不受支持，请更新浏览器或系统组件，或改用文字')
      return
    }
    stopPlayback?.()
    setDenied(false)
    setHint('')
    const s: Session = { finger, scope, cancel: false, chunks: [] }
    function stillRequested() {
      if (session.current !== s || taskScope.current !== s.scope) return false
      if (s.released) {
        voiceTrace('permission', 'RELEASED')
        discard()
        setHint('已授权，请重新按住说话')
        return false
      }
      if (background()) {
        interrupt(s)
        return false
      }
      return true
    }
    session.current = s
    setPhase('request')
    setLevels(Array(28).fill(0))
    setSeconds(0)
    setCancel(false)
    setClip(undefined)
    try {
      let level: () => number | Promise<unknown>
      if (bridge) {
        if (!(await bridge.postMessage('permission'))) throw new DOMException('Denied', 'NotAllowedError')
        if (!stillRequested()) return
        if ((await bridge.postMessage('start')) !== true) throw new Error()
        if (!stillRequested()) return
        level = () => bridge.postMessage('meter')
      } else {
        // Let mobile WebView select its own audio route and processing defaults.
        const stream = await navigator.mediaDevices.getUserMedia({
          audio:
            (native === 'android' || touch) && !selected
              ? true
              : {
                  channelCount: 1,
                  noiseSuppression: true,
                  autoGainControl: true,
                  echoCancellation: true,
                  ...(selected && { deviceId: { exact: selected } }),
                },
        })
        if (!stillRequested()) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        s.stream = stream
        if (background()) return interrupt(s)
        const track = stream.getAudioTracks()[0]
        track.onended = () => interrupt(s)
        track.onmute = () => interrupt(s)
        if (!finger) {
          void navigator.mediaDevices
            .enumerateDevices?.()
            .then((list) => {
              if (session.current === s)
                setDevices(list.filter((item) => item.kind === 'audioinput' && item.deviceId))
            })
            .catch(() => {})
        }
        // Some WebViews advertise Opus but reject an explicit encoder bitrate.
        // Retry on the same authorized stream, never request permission twice.
        let started = false
        for (const options of [{ mimeType, audioBitsPerSecond: 16000 }, { mimeType }, {}]) {
          try {
            const recorder = new MediaRecorder(stream, options)
            if (!/^audio\/(webm|ogg|mp4)(;|$)/i.test(recorder.mimeType || options.mimeType || '')) continue
            recorder.ondataavailable = (e) => {
              if (e.data.size) s.chunks.push(e.data)
            }
            recorder.onerror = recorder.onstop = () => interrupt(s)
            s.recorder = recorder
            recorder.start()
            started = true
            break
          } catch (error) {
            if (s.recorder) {
              s.recorder.ondataavailable = s.recorder.onstop = s.recorder.onerror = null
              if (s.recorder.state === 'recording') s.recorder.stop()
              s.recorder = undefined
            }
            if (error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name))
              throw error
          }
        }
        if (!started) throw new DOMException('Encoder unavailable', 'NotSupportedError')
        level = meter(s)
      }
      if (background()) return interrupt(s)
      stopPlayback?.()
      capturing = true
      setRecording(true)
      voiceTrace('capture', 'STARTED')
      s.started = performance.now()
      setPhase('record')
      let busy = false
      s.interval = window.setInterval(async () => {
        if (busy) return
        busy = true
        setSeconds(Math.min(60, Math.floor((performance.now() - s.started!) / 1000)))
        try {
          const peak = await level()
          if (session.current === s && typeof peak === 'number') setLevels((prev) => [...prev.slice(1), peak])
        } catch {
          if (!s.finishing) interrupt(s)
        } finally {
          busy = false
        }
      }, 80)
      s.deadline = window.setTimeout(() => {
        if (session.current !== s) return
        voiceTrace('capture', 'LIMIT')
        if (s.cancel) discard()
        else finish('review')
      }, 60000)
    } catch (error) {
      if (session.current !== s) return
      discard()
      const name = error instanceof DOMException || error instanceof Error ? error.name : ''
      const permission = name === 'NotAllowedError' || name === 'SecurityError'
      const missing = name === 'NotFoundError' || name === 'OverconstrainedError'
      if (missing) {
        setDevice('')
        cache.remove(deviceKey)
      }
      const message = permission
        ? '未获麦克风权限，请在系统或浏览器设置中允许录音'
        : missing
          ? '未找到麦克风，请检查设备后重试'
          : name === 'NotSupportedError'
            ? '录音格式不受支持，请更新浏览器或系统组件，或改用文字'
            : name === 'NotReadableError' || name === 'AbortError'
              ? '无法读取麦克风，请检查系统麦克风开关并关闭通话或其他录音应用'
              : '录音启动失败，请检查麦克风权限后重试'
      voiceTrace(
        permission ? 'permission' : 'capture',
        permission
          ? 'DENIED'
          : missing
            ? 'NO_DEVICE'
            : name === 'NotSupportedError'
              ? 'UNSUPPORTED'
              : name === 'NotReadableError' || name === 'AbortError'
                ? 'DEVICE_BUSY'
                : 'START_FAILED',
      )
      setDenied(permission || (native === 'android' && !missing && name !== 'NotSupportedError'))
      setHint(message)
    }
  }
  useLayoutEffect(() => {
    const hide = () => {
      stopPlayback?.()
      if (session.current) interrupt(session.current)
    }
    const visibility = () => {
      if (background()) hide()
    }
    const blur = () => {
      const s = session.current
      if (s?.started != null) hide()
      else if (s?.finger) s.released = true
    }
    const granted = () => {
      setDenied(false)
      setHint((old) => (old === '未获麦克风权限，请在系统或浏览器设置中允许录音' ? '' : old))
    }
    const focus = () => {
      if (!navigator.permissions?.query) return
      void navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (status.state === 'granted') granted()
        })
        .catch(() => {})
    }
    window.addEventListener('blur', blur)
    window.addEventListener('focus', focus)
    window.addEventListener('duckytwister-microphone-granted', granted)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', hide)
    window.addEventListener('duckytwister-pause', hide)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('focus', focus)
      window.removeEventListener('duckytwister-microphone-granted', granted)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('duckytwister-pause', hide)
      const s = session.current
      session.current = null
      if (s) release(s)
    }
  }, [scope])
  useLayoutEffect(() => {
    if (disabledReason && session.current) interrupt(session.current)
    else if (disabledReason && !clip) discard(true)
  }, [disabledReason, clip])
  function send() {
    if (!clip) return
    if (disabledReason) return notify(disabledReason)
    if (onSend(clip.file, clip.duration) !== false) discard(true)
  }
  useEffect(() => {
    if (!active) return
    const key = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing) return
      if (e.key === 'Escape') {
        discard(true)
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        if (phase === 'record') finish('review')
        else if (phase === 'review') send()
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    const back = (e: Event) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      discard(true)
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('duckytwister-back', back, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('duckytwister-back', back, true)
    }
  }, [active, phase, clip, onSend])

  function toggleRecorder() {
    if (disabledReason) {
      voiceTrace('entry', 'DISABLED')
      notify(disabledReason)
      return
    }
    if (active) return discard(true)
    setHold(touch)
    setPhase('ready')
    setHint('')
    voiceTrace('entry', 'READY')
  }
  useImperativeHandle(entry, () => toggleRecorder)
  return (
    <>
      <IconButton
        data-voice-start="true"
        label={hold ? '切换至文字' : '语音消息'}
        aria-expanded={active}
        onClick={toggleRecorder}
      >
        {hold ? <Keyboard /> : <Mic />}
      </IconButton>
      {active && (
        <div className={'voice-dock' + (cancel ? ' cancelling' : '')} role="group" aria-label="录制语音">
          <IconButton label={phase === 'ready' ? '切换至文字' : '取消录音 (Esc)'} onClick={() => discard(true)}>
            {phase === 'ready' ? <Keyboard size={20} /> : <X size={18} />}
          </IconButton>
          {phase === 'ready' && (
            <div className="voice-advice" role="status">
              <span>{hint || '麦克风仅用于录制你主动发送的语音'}</span>
              {denied && (host || bridge || native === 'android') && (
                <button type="button" data-voice-start="true" onClick={openSettings}>
                  打开设置
                </button>
              )}
            </div>
          )}
          {phase === 'ready' && !hold && (
            <button type="button" data-voice-start="true" className="voice-start" onClick={() => void start()}>
              <Mic size={17} />
              {denied ? '重试录音' : '开始录音'}
            </button>
          )}
          {hold && (
            <button
              type="button"
              className="voice-hold"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0 || phase !== 'ready') return
                e.currentTarget.setPointerCapture(e.pointerId)
                void start({ id: e.pointerId, y: e.clientY })
              }}
              onPointerMove={(e) => {
                const s = session.current
                if (!s?.finger || s.finger.id !== e.pointerId) return
                s.cancel = s.finger.y - e.clientY > 54
                setCancel(s.cancel)
              }}
              onPointerUp={(e) => {
                if (session.current?.finger?.id === e.pointerId && phase !== 'finish') finish('send')
              }}
              onPointerCancel={() => {
                if (session.current?.started == null && session.current?.finger) session.current.released = true
                else if (!session.current?.finishing) discard()
              }}
              onLostPointerCapture={() => {
                if (session.current && !session.current.finishing && !session.current.released) discard()
              }}
              onClick={(e) => {
                if (e.detail === 0 && phase === 'ready') {
                  setHold(false)
                  void start()
                }
              }}
            >
              {phase === 'ready'
                ? '按住说话'
                : cancel
                  ? '松开取消'
                  : phase === 'request'
                    ? '等待麦克风授权'
                    : '松开发送 · 上滑取消'}
            </button>
          )}
          {hold && phase === 'ready' && (
            <button
              data-voice-start="true"
              type="button"
              className="voice-toggle"
              onClick={() => {
                setHold(false)
                void start()
              }}
            >
              点按录音
            </button>
          )}
          {!hold && phase === 'request' && <span role="status">等待麦克风授权…</span>}
          {phase === 'record' && (
            <div className="voice-meter">
              <span className={seconds >= 50 ? 'voice-limit' : ''}>
                {seconds >= 50 ? '还剩 ' + (60 - seconds) + '″' : seconds + '″ / 60″'}
              </span>
              <span aria-hidden="true" className="voice-bars">
                {levels.map((v, i) => (
                  <i key={i} style={{ height: 3 + v * 24 }} />
                ))}
              </span>
              {!hold && devices.length > 1 && (
                <select
                  aria-label="选择麦克风并重新录制"
                  title="切换麦克风将重新录制"
                  value={device}
                  onChange={(e) => {
                    const id = e.target.value
                    setDevice(id)
                    cache.set(deviceKey, id)
                    discard()
                    void start(undefined, id)
                  }}
                >
                  <option value="">默认麦克风</option>
                  {devices
                    .filter((d) => d.deviceId !== 'default')
                    .map((d, i) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || '麦克风 ' + (i + 1)}
                      </option>
                    ))}
                </select>
              )}
            </div>
          )}
          {!hold && phase === 'record' && (
            <IconButton label="停止录音 (Ctrl/⌘ + Enter)" onClick={() => finish('review')}>
              <Square size={16} fill="currentColor" />
            </IconButton>
          )}
          {!hold && phase === 'finish' && <Spinner />}
          {clip && (
            <>
              <Player duration={clip.duration} file={clip.file} />
              <IconButton data-voice-start="true" label="重新录制" onClick={() => void start()}>
                <RotateCcw size={18} />
              </IconButton>
              <IconButton label="发送语音 (Ctrl/⌘ + Enter)" className="send" onClick={send}>
                <ArrowUp size={18} />
              </IconButton>
            </>
          )}
        </div>
      )}
    </>
  )
}

type Remote = { client: Client; message: Message; sequence?: boolean }
const queuedVoices = new Map<HTMLAudioElement, { key: string; id: number; play: () => void }>()
export function VoicePlayer({ client, message, sequence }: Remote) {
  if (!message.voice || message.recalled) return null
  return (
    <Player
      key={client.key + message.roomId + ':' + message.id + ':' + message.clientId}
      client={client}
      message={message}
      sequence={sequence}
      duration={message.voice.duration}
      file={message.voice.file}
    />
  )
}

// Keep only the active clip in memory. Dropping its owner also invalidates a pending download.
function Player({
  client,
  message,
  duration,
  file,
  sequence,
}: Partial<Remote> & { duration: number; file?: File }) {
  const audio = useRef<HTMLAudioElement>(null)
  const owner = useRef<() => void>(undefined)
  const position = useRef(0)
  const [elapsed, setElapsed] = useState(0)
  const [rate, setRate] = useState(1)
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle')
  const [issue, setIssue] = useState('')
  const seenKey =
    client && message && message.user.id !== client.user.id ? client.key + 'heard:' + message.roomId : ''
  const [unheard, setUnheard] = useState(
    () => !!seenKey && !cache.get<number[]>(seenKey, []).includes(message!.id),
  )
  useEffect(() => {
    if (!seenKey || !message || !unheard) return
    const read = (e: Event) => {
      if ((e as CustomEvent).detail === seenKey + ':' + message.id) setUnheard(false)
    }
    window.addEventListener('voice-heard', read)
    return () => window.removeEventListener('voice-heard', read)
  }, [seenKey, message?.id, unheard])
  useLayoutEffect(() => () => owner.current?.(), [])
  function progress(at: number) {
    position.current = Math.min(duration, Math.max(0, at))
    setElapsed(position.current)
  }
  function failed(error?: unknown) {
    if (error instanceof DOMException && error.name === 'NotAllowedError' && audio.current?.src) {
      // Preserve the downloaded clip for a direct user gesture on autoplay-restricted platforms.
      voiceTrace('play', 'USER_GESTURE_REQUIRED')
      setState('paused')
      setIssue('请再次点按播放')
      return
    }
    const unsupported =
      (error instanceof DOMException && error.name === 'NotSupportedError') || audio.current?.error?.code === 4
    owner.current?.()
    if (
      error &&
      typeof error === 'object' &&
      'status' in error &&
      [403, 404, 410].includes(Number(error.status))
    ) {
      voiceTrace('play', 'REVOKED')
      setIssue('语音已失效或无权访问')
      return
    }
    voiceTrace('play', unsupported ? 'UNSUPPORTED' : 'UNAVAILABLE')
    setIssue(unsupported ? '此设备无法解码语音，请更新系统或换用浏览器' : '播放失败，点按重试')
  }
  async function toggle() {
    const a = audio.current
    if (!a || background()) return
    if (capturing) return setIssue('请先停止录音')
    setIssue('')
    if (owner.current && state === 'loading') return owner.current()
    if (owner.current && !a.paused) return a.pause()
    if (owner.current && a.src) {
      const current = owner.current
      try {
        await a.play()
      } catch (error) {
        if (owner.current === current) failed(error)
      }
      return
    }
    stopPlayback?.()
    const dispose = () => {
      owner.current = undefined
      if (stopPlayback === dispose) stopPlayback = undefined
      a.pause()
      if (a.src) {
        URL.revokeObjectURL(a.src)
        a.removeAttribute('src')
        a.load()
      }
      setState('idle')
    }
    stopPlayback = owner.current = dispose
    setState('loading')
    try {
      const blob = file ?? (await client!.voice(message!))
      if (owner.current !== dispose) return
      a.src = URL.createObjectURL(blob)
      a.playbackRate = rate
      if (position.current) a.currentTime = position.current
      await a.play()
    } catch (error) {
      if (owner.current === dispose) failed(error)
    }
  }
  useLayoutEffect(() => {
    const element = audio.current
    if (!element || !sequence || !seenKey || !unheard || !message || message.id <= 0) return
    queuedVoices.set(element, { key: seenKey, id: message.id, play: () => void toggle() })
    return () => {
      queuedVoices.delete(element)
    }
  })
  function ended() {
    if (!owner.current || stopPlayback !== owner.current) return
    progress(0)
    owner.current()
    if (
      !sequence ||
      !seenKey ||
      !message ||
      background() ||
      capturing ||
      document.querySelector('dialog[open]')
    )
      return
    const next = [...queuedVoices.values()]
      .filter((v) => v.key === seenKey && v.id > message.id)
      .sort((a, b) => a.id - b.id)[0]
    next?.play()
  }
  const playing = state === 'playing'
  const label = playing ? '暂停' : state === 'loading' ? '取消加载' : message ? '播放语音' : '试听'
  const bars = Math.min(38, 12 + Math.round(duration / 2))
  return (
    <div
      className={'voice-player' + (message ? ' bubble' : '') + (playing ? ' playing' : '')}
      style={{ width: 150 + Math.min(duration, 60) * 2.1 }}
      onClick={(e) => e.stopPropagation()}
    >
      <audio
        ref={audio}
        preload="none"
        onPlaying={() => {
          if (!owner.current) return
          setState('playing')
          voiceTrace('play', message ? 'PLAYING' : 'PREVIEW')
          if (unheard && message) {
            const ids = cache.get<number[]>(seenKey, [])
            cache.set(seenKey, [message.id, ...ids.filter((n) => n !== message.id)].slice(0, 500))
            setUnheard(false)
            window.dispatchEvent(new CustomEvent('voice-heard', { detail: seenKey + ':' + message.id }))
          }
        }}
        onPause={(e) => {
          if (owner.current && !e.currentTarget.ended) setState('paused')
        }}
        onError={(e) => {
          if (owner.current && e.currentTarget.src) failed()
        }}
        onTimeUpdate={(e) => {
          if (owner.current && e.currentTarget.src) progress(e.currentTarget.currentTime)
        }}
        onEnded={ended}
      />
      <button
        type="button"
        className="voice-play"
        data-unheard={unheard}
        aria-label={label + ' ' + duration + ' 秒' + (unheard ? '，未播放' : '')}
        onClick={() => void toggle()}
        title={label}
      >
        {state === 'loading' ? (
          <Spinner />
        ) : playing ? (
          <Pause size={15} fill="currentColor" />
        ) : (
          <Play size={15} fill="currentColor" />
        )}
      </button>
      <div className="voice-seek">
        <span aria-hidden="true" className="voice-bars">
          {Array.from({ length: bars }, (_, i) => (
            <i
              key={i}
              style={{
                height: 4 + Math.round(15 * Math.abs(Math.sin((i + 1) * 4.2) * Math.cos(i * 0.26))),
                opacity: elapsed / duration > i / bars ? 1 : 0.45,
                animationDelay: -i * 0.07 + 's',
              }}
            />
          ))}
        </span>
        <input
          type="range"
          aria-label="语音播放进度"
          min="0"
          max={duration}
          step="0.1"
          value={elapsed}
          aria-valuetext={Math.floor(elapsed) + ' 秒，共 ' + duration + ' 秒'}
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            const next = Number(e.target.value)
            progress(next)
            if (audio.current?.src) audio.current.currentTime = next
          }}
        />
      </div>
      <button type="button" className="voice-duration" onClick={() => void toggle()} aria-label={label}>
        {elapsed > 0 ? Math.max(0, Math.ceil(duration - elapsed)) : Math.ceil(duration)}″
      </button>
      <button
        type="button"
        className="voice-speed"
        aria-label={'播放倍速 ' + rate + ' 倍'}
        onClick={() => {
          const next = rate === 2 ? 1 : rate + 0.5
          setRate(next)
          if (audio.current) audio.current.playbackRate = next
        }}
      >
        {rate}×
      </button>
      {issue && <small role="alert">{issue}</small>}
    </div>
  )
}
