// Only these event-bound operations are exposed. No chat history or arbitrary recipient.
export function gateway(cfg) {
  async function request(id, operation, data) {
    if (id !== null && (!Number.isSafeInteger(id) || id <= 0)) throw Error('Invalid event')
    const path = '/api/bot/events' + (id === null ? '' : '/' + id + '/' + operation)
    const res = await fetch(new URL(path, cfg.server), {
      method: data ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        authorization: 'Bearer ' + cfg.token(),
        ...(data ? { 'content-type': 'application/json' } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) {
      await res.body?.cancel()
      if (id !== null && [404, 410].includes(res.status)) return null
      if (operation === 'progress' && res.status === 409) return null
      throw Error('Bot API status ' + res.status)
    }
    if (operation === 'screenshot') {
      if (res.headers.get('content-type')?.split(';')[0] !== 'image/webp') throw Error('Invalid media')
      const bytes = Buffer.from(await res.arrayBuffer())
      if (
        bytes.length > 4 * 1024 * 1024 ||
        bytes.toString('ascii', 0, 4) !== 'RIFF' ||
        bytes.toString('ascii', 8, 12) !== 'WEBP'
      )
        throw Error('Invalid screenshot')
      return bytes
    }
    const json = await res.json()
    if (id !== null && json.ok !== true) throw Error('Delivery unconfirmed')
    return json
  }
  return {
    async events() {
      const result = await request(null)
      if (!Array.isArray(result.events) || result.events.length > 20) throw Error('Invalid event list')
      return result.events
    },
    answer: (id, text) => (text ? request(id, 'reply', { text }) : request(id, 'ack', {})),
    progress: (id, updateId, text) => request(id, 'progress', { text, updateId }),
    screenshot: (id) => request(id, 'screenshot'),
  }
}
