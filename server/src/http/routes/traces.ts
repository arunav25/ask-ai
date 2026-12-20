import type { FastifyInstance } from 'fastify'
import type { TraceRepo } from '../../agent/trace.js'
import type { ActorResolver } from '../../agent/confirmService.js'
import { AppError } from '../../errors.js'
import type { ConversationRepo } from '../../storage/conversationRepo.js'

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** Read only. The trace holds masked args and no prompts. Same trust level as the conversation route. */
export function tracesRoute(app: FastifyInstance, repo: ConversationRepo, traces: TraceRepo, actorOf: ActorResolver): void {
  app.get<{ Params: { id: string } }>('/api/conversations/:id/traces', async (req) => {
    const { id } = req.params
    if (!ID_RE.test(id) || !repo.getFor(id, actorOf(req).id)) throw new AppError('not_found', 'Conversation not found', 404)
    return { conversationId: id, traces: traces.list(id, 50) }
  })
}
