import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { ChatService } from '../../chat/chatService.js'
import { type ActorResolver, defaultActorResolver } from '../../agent/confirmService.js'
import type { TurnRegistry } from '../../chat/turnRegistry.js'
import { AppError } from '../../errors.js'
import type { SseHooks } from '../sse.js'
import { pipeTurn } from './turns.js'

const idSchema = z.string().max(64).regex(/^[A-Za-z0-9_-]+$/)

export function chatRoute(
  app: FastifyInstance,
  chat: ChatService,
  maxChars: number,
  actorOf: ActorResolver = defaultActorResolver,
  stream?: { turns: TurnRegistry; heartbeatMs: number; hooks?: SseHooks },
): void {
  const schema = z
    .object({ message: z.string().trim().min(1).max(maxChars), conversationId: idSchema.optional() })
    .strict()

  app.post('/api/chat', async (req) => {
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      throw new AppError('validation_error', 'Invalid request body', 400, details)
    }
    const r = await chat.turn({ ...parsed.data, signal: undefined, actor: actorOf(req) })
    const pub = (m: typeof r.userMessage) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt })
    return {
      conversationId: r.conversationId,
      userMessage: pub(r.userMessage),
      assistantMessage: pub(r.assistantMessage),
      usage: r.usage,
      latencyMs: r.latencyMs,
      run: r.run,
    }
  })

  if (!stream) return
  const streamSchema = z
    .object({ message: z.string().trim().min(1).max(maxChars), conversationId: idSchema.optional(), turnId: z.string().uuid() })
    .strict()
  /** Same turn as POST /api/chat, but streamed as step events. The turn id makes a repeat safe. */
  app.post('/api/chat/stream', async (req, reply) => {
    const parsed = streamSchema.safeParse(req.body)
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      throw new AppError('validation_error', 'Invalid request body', 400, details)
    }
    const actor = actorOf(req)
    const release = stream.turns.acquire(actor)
    try {
      const handle = stream.turns.start({ actor, ...parsed.data })
      pipeTurn(req, reply, handle, { after: 0, release, heartbeatMs: stream.heartbeatMs, hooks: stream.hooks })
    } catch (e) {
      release()
      throw e
    }
  })
}
