import { Worker, parentPort, workerData } from 'node:worker_threads'

export const MAX_VOICE_BYTES = 2 * 1024 * 1024
const tooLong = 60.25 // Encoder padding and recorder stop scheduling.
const invalid = () => new Error('请发送 0.4 至 60 秒的有效语音')
const queue = []
let parser

// Keep container parsing off the HTTP/WebSocket thread and bound concurrent memory use.
export async function validateVoice(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 32 ||
      bytes.byteLength > MAX_VOICE_BYTES || queue.length >= 24) throw invalid()
  const data = Buffer.from(bytes)
  return new Promise((resolve, reject) => {
    queue.push({ data, resolve, reject })
    if (queue.length === 1) inspectNext()
  })
}

function inspectNext() {
  if (!queue.length) return parser?.unref()
  if (!parser) {
    parser = new Worker(new URL(import.meta.url), {
      workerData: 'voice-parser', execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 96 },
    })
    parser.on('error', () => { /* The exit handler fails the current job. */ })
  }
  const current = parser
  function stopped() {
    parser = undefined
    finish(null)
  }
  current.once('exit', stopped)
  const job = queue[0]
  const timeout = setTimeout(() => parser.terminate(), 5000)
  function finish(result) {
    clearTimeout(timeout)
    current.off('exit', stopped)
    queue.shift()
    if (result) job.resolve({ ...result, data: job.data })
    else job.reject(invalid())
    inspectNext()
  }
  parser.ref()
  parser.once('message', finish)
  parser.postMessage(job.data)
}

// Opus packet duration comes from the frame count and TOC, not the container's duration field.
function opusSeconds(packet) {
  const config = packet[0] >> 3
  const code = packet[0] & 3
  const frames = code === 0 ? 1 : code === 3 ? packet[1] & 63 : 2
  const ms = config < 12 ? [10, 20, 40, 60][config % 4]
    : config < 16 ? [10, 20][config % 2] : [2.5, 5, 10, 20][config % 4]
  if (!frames || ms * frames > 120) throw invalid()
  return ms * frames / 1000
}

async function inspect(data) {
  const { BufferSource, Input, WEBM, OGG, MP4, EncodedPacketSink } = await import('mediabunny')
  const input = new Input({ source: new BufferSource(data), formats: [WEBM, OGG, MP4] })
  try {
    const format = await input.getFormat()
    const tracks = await input.getTracks()
    if (tracks.length !== 1 || !tracks[0].isAudioTrack()) throw invalid()
    const track = tracks[0]
    const codec = await track.getCodec()
    const rate = await track.getSampleRate()
    if (codec !== (format === MP4 ? 'aac' : 'opus') || ![1, 2].includes(await track.getNumberOfChannels()) ||
        !(rate >= 8000 && rate <= 96000)) throw invalid()
    let start, last, seconds = 0, count = 0, end = 0
    for await (const packet of new EncodedPacketSink(track).packets()) {
      const { timestamp, duration, data } = packet
      if (++count > 25000 || !data.length || !Number.isFinite(timestamp) || !Number.isFinite(duration) ||
          duration < 0 || timestamp < last) throw invalid()
      start ??= timestamp
      last = timestamp
      end = Math.max(end, timestamp + duration - start)
      seconds += codec === 'opus' ? opusSeconds(data) : 1024 / rate
      if (seconds > tooLong || end > tooLong) throw invalid()
    }
    if (seconds < 0.4 - 1e-6 || Math.abs(seconds - end) > 0.5) throw invalid()
    return { mime: format === MP4 ? 'audio/mp4' : format === WEBM ? 'audio/webm' : 'audio/ogg',
      durationMs: Math.min(60000, Math.round(seconds * 1000)) }
  } finally {
    input.dispose()
  }
}

if (workerData === 'voice-parser') {
  parentPort.on('message', async bytes => {
    try { parentPort.postMessage(await inspect(bytes)) }
    catch { parentPort.postMessage(null) }
  })
}
