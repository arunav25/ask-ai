import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { type ActorResolver, type ConfirmService } from '../../agent/confirmService.js'
import { AppError } from '../../errors.js'
import type { RunControl } from '../../agent/recovery/runControl.js'
import type { ConversationRepo } from '../../storage/conversationRepo.js'

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const body = z
  .object({ conversationId: z.string().regex(ID_RE), token: z.string().regex(/^[A-Za-z0-9_-]{43,64}$/) })
  .strict()

const pub = (m: { id: string; role: string; content: string; createdAt: string }) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt })

/** Approve and decline. The actor comes from the server, never from the body. */
export function confirmationsRoute(app: FastifyInstance, confirm: ConfirmService, repo: ConversationRepo, actorOf: ActorResolver, control?: RunControl): void {
  const parse = (req: { params: unknown; body: unknown }) => {
    const id = (req.params as { id: string }).id
    const parsed = body.safeParse(req.body)
    if (!ID_RE.test(id) || !parsed.success) {
      const details = parsed.success ? [{ path: 'id', message: 'Invalid id' }] : parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      throw new AppError('validation_error', 'Invalid request', 400, details)
    }
    return { id, ...parsed.data }
  }

  app.post<{ Params: { id: string } }>('/api/confirmations/:id/approve', async (req) => {
    const r = await confirm.approve({ ...parse(req), actor: actorOf(req) })
    return { run: r.run, assistantMessage: pub(r.assistantMessage), replayed: r.replayed }
  })
  app.post<{ Params: { id: string } }>('/api/confirmations/:id/decline', async (req) => {
    const r = await confirm.decline({ ...parse(req), actor: actorOf(req) })
    return { run: r.run, assistantMessage: pub(r.assistantMessage) }
  })
  const ref = z.object({ conversationId: z.string().regex(ID_RE) }).strict()
  const refOf = (req: { params: unknown; body: unknown; query?: unknown }, from: 'body' | 'query') => {
    const id = (req.params as { id: string }).id
    const parsed = ref.safeParse(from === 'body' ? req.body : req.query)
    if (!ID_RE.test(id) || !parsed.success) throw new AppError('validation_error', 'Invalid request', 400, [{ path: 'conversationId', message: 'Invalid id' }])
    return { id, conversationId: parsed.data.conversationId }
  }
  app.post<{ Params: { id: string } }>('/api/confirmations/:id/retry-failed', async (req) => {
    const r = await confirm.retryFailed({ ...refOf(req, 'body'), actor: actorOf(req) })
    return { run: r.run, assistantMessage: pub(r.assistantMessage), retried: r.retried }
  })
  app.post<{ Params: { id: string } }>('/api/confirmations/:id/resume', async (req) => {
    const r = await confirm.resume({ ...refOf(req, 'body'), actor: actorOf(req) })
    return { run: r.run, assistantMessage: pub(r.assistantMessage) }
  })
  app.get<{ Params: { id: string } }>('/api/confirmations/:id/run', async (req) => confirm.status({ ...refOf(req, 'query'), actor: actorOf(req) }))
  /** Stops the run that is executing in this conversation. Safe to repeat. */
  app.post<{ Params: { id: string } }>('/api/conversations/:id/cancel', async (req) => {
    const { id } = req.params
    if (!ID_RE.test(id) || !repo.getFor(id, actorOf(req).id)) throw new AppError('not_found', 'Conversation not found', 404)
    return { cancelled: control?.abort(id) ?? false }
  })
  // Deliberate side effect on GET: the token rotates, so no recoverable token is stored.
  app.get<{ Params: { id: string } }>('/api/conversations/:id/confirmation', async (req) => {
    const { id } = req.params
    if (!ID_RE.test(id) || !repo.getFor(id, actorOf(req).id)) throw new AppError('not_found', 'Conversation not found', 404)
    return { confirmation: confirm.restore({ conversationId: id, actor: actorOf(req) }) }
  })
}
