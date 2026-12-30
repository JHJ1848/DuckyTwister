import { background } from './visibility'
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Keyboard, Mic, Pause, Play, RotateCcw, Square, X } from 'lucide-react'
import { cache, native, type Client, type Message } from './model'
import { IconButton, Spinner } from './ui'
import { setRecording } from './sounds'
import './voice.css'

type Clip = { file: File; duration: number }
type RecorderProps = {
  disabledReason?: string
  onSend: (file: File, duration: number) => boolean | void
  notify: (text: string) => void
}
type Phase = 'idle' | 'request' | 'record' | 'finish' | 'review'
type Action = 'review' | 'send'
type VoiceBridge = { postMessage: (action: 'start' | 'stop' | 'meter' | 'cancel') => Promise<unknown> }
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
  finger?: { id: number; y: number }
}
let stopPlayback: (() => void) | undefined
let capturing = false
function release(s: Session) {
  if (bridge && !s.finishing) void bridge.postMessage('cancel').catch(() => {})
  clearInterval(s.interval)
  clearTimeout(s.deadline)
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

export function VoiceRecorder({ onSend, notify, disabledReason }: RecorderProps) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [hold, setHold] = useState(false)
  const [cancel, setCancel] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [levels, setLevels] = useState<number[]>([])
  const [clip, setClip] = useState<Clip>()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [device, setDevice] = useState('')
  const session = useRef<Session | null>(null)
  const callbacks = useRef({ onSend, notify })
  callbacks.current = { onSend, notify }
  const active = hold || phase !== 'idle'
  const touch = matchMedia('(pointer: coarse)').matches

  function discard() {
    const current = session.current
    session.current = null
    if (current) release(current)
    setCancel(false)
    setPhase('idle')
    setClip(undefined)
  }
  function interrupt(s: Session) {
    if (session.current !== s) return
    discard()
    callbacks.current.notify('录音已中断，请重新录制')
  }
  function finish(action: Action) {
    const s = session.current
    if (!s || s.finishing) return
    if (s.cancel || s.started == null) {
      discard()
      return
    }
    if (!bridge && s.recorder?.state !== 'recording') return
    const elapsed = (performance.now() - s.started) / 1000
    if (elapsed < 0.7) {
      discard()
      callbacks.current.notify('说话时间太短，请录制至少 1 秒')
      return
    }
    const duration = Math.min(60, Math.max(1, Math.round(elapsed)))
    s.finishing = true
    setPhase('finish')
    const complete = (blob: Blob) => {
      if (session.current !== s) return
      session.current = null
      if (blob.size > 2 * 1024 * 1024) {
        setPhase('idle')
        callbacks.current.notify('语音超过 2 MB，请缩短后重新录制')
        return
      }
      if (!blob.size) {
        setPhase('idle')
        callbacks.current.notify('没有录到声音，请重试')
        return
      }
      const ext = blob.type === 'audio/mp4' ? 'm4a' : blob.type.split('/')[1]
      const file = new File([blob], 'voice.' + ext, { type: blob.type })
      if (action === 'send' && callbacks.current.onSend(file, duration) !== false) {
        setPhase('idle')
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
      notify(disabledReason)
      return
    }
    if (session.current || capturing) return
    if (!bridge && (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)) {
      notify('当前环境无法录音，请使用支持麦克风的安全连接')
      return
    }
    const mimeType = bridge
      ? 'audio/mp4'
      : ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) =>
          MediaRecorder.isTypeSupported(t),
        )
    if (!mimeType) {
      notify('当前设备不支持语音录制格式')
      return
    }
    stopPlayback?.()
    const s: Session = { finger, cancel: false, chunks: [] }
    session.current = s
    setPhase('request')
    setLevels(Array(28).fill(0))
    setSeconds(0)
    setCancel(false)
    setClip(undefined)
    try {
      let level: () => number | Promise<unknown>
      if (bridge) {
        if ((await bridge.postMessage('start')) !== true) throw new Error()
        if (session.current !== s) return
        level = () => bridge.postMessage('meter')
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            noiseSuppression: true,
            autoGainControl: true,
            echoCancellation: true,
            ...(selected && { deviceId: { exact: selected } }),
          },
        })
        if (session.current !== s) {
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
        const recorder = (s.recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 16000 }))
        recorder.ondataavailable = (e) => {
          if (e.data.size) s.chunks.push(e.data)
        }
        recorder.onerror = recorder.onstop = () => interrupt(s)
        recorder.start()
        level = meter(s)
      }
      if (background()) return interrupt(s)
      stopPlayback?.()
      capturing = true
      setRecording(true)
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
      s.deadline = window.setTimeout(() => finish(finger ? 'send' : 'review'), 60000)
    } catch (error) {
      if (session.current !== s) return
      discard()
      const name = error instanceof DOMException ? error.name : ''
      if (name === 'OverconstrainedError') setDevice('')
      callbacks.current.notify(
        bridge
          ? '请检查麦克风权限和设备状态后重试'
          : name === 'NotAllowedError'
            ? '未获麦克风权限，请在系统或浏览器设置中允许录音'
            : name === 'NotFoundError' || name === 'OverconstrainedError'
              ? '未找到麦克风，请检查设备后重试'
              : '麦克风无法使用，请检查设备是否被占用',
      )
    }
  }
  useEffect(() => {
    const hide = () => {
      stopPlayback?.()
      if (session.current) interrupt(session.current)
    }
    const visibility = () => {
      if (background()) hide()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', hide)
    window.addEventListener('duckytwister-pause', hide)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('duckytwister-pause', hide)
      const s = session.current
      session.current = null
      if (s) release(s)
    }
  }, [])
  useEffect(() => {
    if (disabledReason && session.current) discard()
  }, [disabledReason])
  function send() {
    if (!clip) return
    if (disabledReason) return notify(disabledReason)
    if (onSend(clip.file, clip.duration) !== false) discard()
  }
  useEffect(() => {
    if (!active) return
    const key = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing) return
      if (e.key === 'Escape') {
        discard()
        setHold(false)
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        if (phase === 'record') finish('review')
        else if (phase === 'review') send()
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [active, phase, clip, onSend])

  return (
    <>
      <IconButton
        data-voice-start="true"
        label={hold ? '切换至文字' : '语音消息'}
        aria-expanded={active}
        onClick={() => {
          if (disabledReason) {
            notify(disabledReason)
            return
          }
          if (hold) {
            discard()
            setHold(false)
          } else if (touch) setHold(true)
          else if (phase === 'idle') void start()
          else if (phase === 'record') finish('review')
        }}
      >
        {hold ? <Keyboard /> : <Mic />}
      </IconButton>
      {active && (
        <div className={'voice-dock' + (cancel ? ' cancelling' : '')} role="group" aria-label="录制语音">
          <IconButton
            label={hold && phase === 'idle' ? '切换至文字' : '取消录音 (Esc)'}
            onClick={() => {
              discard()
              setHold(false)
            }}
          >
            {hold && phase === 'idle' ? <Keyboard size={20} /> : <X size={18} />}
          </IconButton>
          {hold && (
            <button
              type="button"
              className="voice-hold"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0 || phase !== 'idle') return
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
              onPointerCancel={() => discard()}
              onLostPointerCapture={() => {
                if (session.current && !session.current.finishing) discard()
              }}
              onClick={(e) => {
                if (e.detail === 0 && phase === 'idle') {
                  setHold(false)
                  void start()
                }
              }}
            >
              {phase === 'idle'
                ? '按住说话'
                : cancel
                  ? '松开取消'
                  : phase === 'request'
                    ? '等待麦克风授权'
                    : '松开发送 · 上滑取消'}
            </button>
          )}
          {!hold && phase === 'request' && <span role="status">等待麦克风授权…</span>}
          {phase === 'record' && (
            <div className="voice-meter">
              <span>{seconds}″ / 60″</span>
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

type Remote = { client: Client; message: Message }
export function VoicePlayer({ client, message }: Remote) {
  if (!message.voice || message.recalled) return null
  return (
    <Player
      key={client.key + message.roomId + ':' + message.id + ':' + message.clientId}
      client={client}
      message={message}
      duration={message.voice.duration}
      file={message.voice.file}
    />
  )
}

// Keep only the active clip in memory. Dropping its owner also invalidates a pending download.
function Player({ client, message, duration, file }: Partial<Remote> & { duration: number; file?: File }) {
  const audio = useRef<HTMLAudioElement>(null)
  const button = useRef<HTMLButtonElement>(null)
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
  useEffect(() => () => owner.current?.(), [])
  function progress(at: number) {
    position.current = Math.min(duration, Math.max(0, at))
    setElapsed(position.current)
  }
  function failed(error?: unknown) {
    if (error instanceof DOMException && error.name === 'NotAllowedError' && audio.current?.src) {
      // Preserve the downloaded clip for a direct user gesture on autoplay-restricted platforms.
      setState('paused')
      setIssue('请再次点按播放')
      return
    }
    owner.current?.()
    setIssue('播放失败，点按重试')
  }
  async function toggle() {
    const a = audio.current
    if (!a) return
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
  function ended() {
    const group = button.current?.closest('.messages')
    progress(0)
    setState('idle')
    if (!group || !message || !button.current || !owner.current || background()) return
    const buttons = [...group.querySelectorAll<HTMLButtonElement>('.voice-play')]
    const next = buttons.slice(buttons.indexOf(button.current) + 1).find((b) => b.dataset.unheard === 'true')
    next?.click()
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
        ref={button}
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
