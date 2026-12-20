import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { type ActorResolver } from '../../agent/confirmService.js'
import { type TurnHandle, type TurnRegistry, isTerminal } from '../../chat/turnRegistry.js'
import { AppError } from '../../errors.js'
import { type SseHooks, openSse } from '../sse.js'

const turnIdSchema = z.string().uuid()

/** Streams a turn as SSE and releases the stream slot when the client leaves. The turn itself keeps running. */
export function pipeTurn(req: FastifyRequest, reply: FastifyReply, handle: TurnHandle, a: { after: number; release: () => void; heartbeatMs: number; hooks?: SseHooks }): void {
  const sse = openSse(req, reply, { heartbeatMs: a.heartbeatMs, hooks: a.hooks })
  let off: () => void = () => {}
  const done = (): void => {
    off()
    a.release()
  }
  sse.onClose(done)
  off = handle.subscribe(a.after, (e) => {
    sse.write(e)
    if (isTerminal(e)) sse.end()
  })
  if (sse.closed) done()
}

export function turnsRoute(app: FastifyInstance, turns: TurnRegistry, actorOf: ActorResolver, o: { heartbeatMs: number; hooks?: SseHooks }): void {
  const parseId = (id: string): string => {
    const p = turnIdSchema.safeParse(id)
    if (!p.success) throw new AppError('validation_error', 'Invalid turn id', 400, [{ path: 'turnId', message: 'Invalid id' }])
    return p.data
  }

  app.get<{ Params: { turnId: string } }>('/api/turns/:turnId', async (req) => turns.status({ actor: actorOf(req), turnId: parseId(req.params.turnId) }))

  app.get<{ Params: { turnId: string }; Querystring: { after?: string } }>('/api/turns/:turnId/events', async (req, reply) => {
    const turnId = parseId(req.params.turnId)
    const raw = req.query.after ?? (req.headers['last-event-id'] as string | undefined) ?? '0'
    if (!/^\d{1,9}$/.test(raw)) throw new AppError('validation_error', 'Invalid after', 400, [{ path: 'after', message: 'Must be a non-negative integer' }])
    const actor = actorOf(req)
    const handle = turns.attach({ actor, turnId })
    const release = turns.acquire(actor)
    pipeTurn(req, reply, handle, { after: Number(raw), release, heartbeatMs: o.heartbeatMs, hooks: o.hooks })
  })
}
