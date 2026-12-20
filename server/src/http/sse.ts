import type { FastifyReply, FastifyRequest } from 'fastify'
import type { TurnEvent } from '../chat/turnRegistry.js'

/** Test hook. Returning 'drop' closes the socket before the event is written. Inert by default. */
export interface SseHooks {
  beforeWrite?(ctx: { req: FastifyRequest; seq: number }): 'drop' | undefined
}

/** The only place that formats SSE frames. */
export function openSse(req: FastifyRequest, reply: FastifyReply, o: { heartbeatMs: number; hooks?: SseHooks }) {
  reply.hijack()
  const raw = reply.raw
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'keep-alive',
  })
  raw.write(': open\n\n')
  const state = { closed: false }
  const stop = (): void => {
    state.closed = true
    clearInterval(timer)
  }
  const timer = setInterval(() => {
    if (!state.closed) raw.write(': hb\n\n')
  }, o.heartbeatMs)
  timer.unref()
  raw.on('close', stop)
  raw.on('error', stop)
  return {
    get closed(): boolean {
      return state.closed
    },
    write(e: TurnEvent): void {
      if (state.closed) return
      if (o.hooks?.beforeWrite?.({ req, seq: e.seq }) === 'drop') {
        stop()
        // Let the frames already written reach the client, then cut the socket without an end marker.
        setTimeout(() => raw.destroy(), 50).unref()
        return
      }
      raw.write(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    },
    end(): void {
      if (state.closed) return
      stop()
      raw.end()
    },
    onClose(fn: () => void): void {
      raw.on('close', fn)
    },
  }
}
