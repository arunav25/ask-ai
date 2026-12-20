import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { type ActorResolver } from '../../agent/confirmService.js'
import { AppError } from '../../errors.js'
import { type ConversationRepo, decodeCursor } from '../../storage/conversationRepo.js'

const MAX_MESSAGES = 200
/** Runs are sent for the most recent assistant messages only. Older ones are text. */
const RUNS_FOR_LAST = 40
const listQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(30), cursor: z.string().max(200).optional() })

export function conversationsRoute(app: FastifyInstance, repo: ConversationRepo, actorOf: ActorResolver): void {
  app.get('/api/conversations', async (req) => {
    const q = listQuery.safeParse(req.query)
    if (!q.success) throw new AppError('validation_error', 'Invalid query', 400, q.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })))
    const cursor = q.data.cursor === undefined ? undefined : decodeCursor(q.data.cursor)
    if (q.data.cursor !== undefined && !cursor) throw new AppError('validation_error', 'Invalid cursor', 400, [{ path: 'cursor', message: 'Invalid cursor' }])
    return repo.list(actorOf(req).id, { limit: q.data.limit, cursor })
  })

  app.get<{ Params: { id: string } }>('/api/conversations/:id', async (req) => {
    const id = req.params.id
    const conv = /^[A-Za-z0-9_-]{1,64}$/.test(id) ? repo.getFor(id, actorOf(req).id) : undefined
    if (!conv) throw new AppError('not_found', 'Conversation not found', 404)
    const total = repo.count(id)
    return {
      id: conv.id,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      truncated: total > MAX_MESSAGES,
      messages: repo.messagesWithRuns(id, { limit: MAX_MESSAGES, runsForLast: RUNS_FOR_LAST }).map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        createdAt: m.createdAt,
        ...(m.role === 'assistant' ? { run: m.run, ...(m.runOmitted ? { runOmitted: true } : {}) } : {}),
      })),
    }
  })
}
