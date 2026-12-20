import type { FastifyInstance } from 'fastify'
import { AppError } from '../../errors.js'
import type { ConversationRepo } from '../../storage/conversationRepo.js'

const MAX_MESSAGES = 200

export function conversationsRoute(app: FastifyInstance, repo: ConversationRepo): void {
  app.get<{ Params: { id: string } }>('/api/conversations/:id', async (req) => {
    const id = req.params.id
    const conv = /^[A-Za-z0-9_-]{1,64}$/.test(id) ? repo.get(id) : undefined
    if (!conv) throw new AppError('not_found', 'Conversation not found', 404)
    const total = repo.count(id)
    return {
      id: conv.id,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      truncated: total > MAX_MESSAGES,
      messages: repo.messages(id, { limit: MAX_MESSAGES }).map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        createdAt: m.createdAt,
      })),
    }
  })
}
