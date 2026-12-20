export interface SseFrame {
  id?: string
  event: string
  data: string
}

/**
 * Parses a Server-Sent Events body. fetch with a ReadableStream is used because EventSource cannot POST.
 * Comment lines (heartbeats) are skipped. A frame is complete at a blank line.
 */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let cur: { id?: string; event: string; data: string[] } = { event: 'message', data: [] }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buffer.search(/\r\n|\n|\r/)) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + (buffer.startsWith('\r\n', nl) ? 2 : 1))
        if (line === '') {
          if (cur.data.length) yield { ...(cur.id === undefined ? {} : { id: cur.id }), event: cur.event, data: cur.data.join('\n') }
          cur = { event: 'message', data: [] }
        } else if (!line.startsWith(':')) {
          const i = line.indexOf(':')
          const field = i < 0 ? line : line.slice(0, i)
          const val = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '')
          if (field === 'id') cur.id = val
          else if (field === 'event') cur.event = val
          else if (field === 'data') cur.data.push(val)
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}
