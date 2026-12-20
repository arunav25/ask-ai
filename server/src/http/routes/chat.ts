import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { ChatService } from '../../chat/chatService.js'
import { AppError } from '../../errors.js'

const idSchema = z.string().max(64).regex(/^[A-Za-z0-9_-]+$/)

export function chatRoute(app: FastifyInstance, chat: ChatService, maxChars: number): void {
  const schema = z
    .object({ message: z.string().trim().min(1).max(maxChars), conversationId: idSchema.optional() })
    .strict()

  app.post('/api/chat', async (req) => {
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      throw new AppError('validation_error', 'Invalid request body', 400, details)
    }
    const r = await chat.turn({ ...parsed.data, signal: undefined })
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
}
