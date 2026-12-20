import { z } from 'zod'
import { slaStatus, TICKET_TRANSITIONS } from '../domain/support.js'
import { TICKET_PRIORITIES, TICKET_STATUSES, type Ticket } from '../domain/types.js'
import { type HCtx, expectedVersion, fail, likeTerm, pageInput, requirePermission, writeAudit } from './kit.js'

const status = z.enum(TICKET_STATUSES)
const priority = z.enum(TICKET_PRIORITIES)
const id = z.string().min(1).max(64)

export const ticketOut = z.object({
  id: z.string(),
  number: z.string(),
  subject: z.string(),
  description: z.string(),
  contactId: z.string().nullable(),
  requesterEmail: z.string().nullable(),
  ownerId: z.string().nullable(),
  priority,
  status,
  firstResponseAt: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  version: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
const toTicket = (t: Ticket): z.infer<typeof ticketOut> => ({
  id: t.id,
  number: t.number,
  subject: t.subject,
  description: t.description,
  contactId: t.contactId,
  requesterEmail: t.requesterEmail,
  ownerId: t.ownerId,
  priority: t.priority,
  status: t.status,
  firstResponseAt: t.firstResponseAt,
  resolvedAt: t.resolvedAt,
  version: t.version,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
})

const body = z.string().trim().min(1).max(4000)
const idem = z.string().min(1).max(100).optional()

function openTicket(h: HCtx, ticketId: string, opts: { allowClosed?: boolean } = {}): Ticket {
  const t = h.repos.tickets.get(ticketId)
  if (!t) fail('not_found', `Ticket ${ticketId} was not found.`, { entity: 'ticket', id: ticketId })
  if (t.status === 'closed' && !opts.allowClosed) fail('invalid_state', 'The ticket is closed.', { status: t.status })
  return t
}

function activeUser(h: HCtx, userId: string) {
  const u = h.repos.users.get(userId)
  if (!u) fail('not_found', `User ${userId} was not found.`, { entity: 'user', id: userId })
  if (!u.active) fail('invalid_state', 'The user is inactive.', { entity: 'user', id: userId })
  return u
}

// M47.A01
export const createInput = z.object({
  subject: z.string().trim().min(1).max(200),
  description: body,
  requesterContactId: id.optional(),
  requesterEmail: z.email().optional(),
  priority: priority.default('normal'),
  idempotencyKey: idem,
})
export const createOutput = ticketOut.extend({ deduplicated: z.boolean() })
export function createTicket(i: z.output<typeof createInput>, h: HCtx): z.infer<typeof createOutput> {
  requirePermission(h, 'tickets.write')
  if (i.idempotencyKey) {
    const prior = h.repos.tickets.find({ idempotencyKey: i.idempotencyKey })
    if (prior) {
      if (prior.subject !== i.subject || prior.description !== i.description) {
        fail('idempotency_mismatch', 'The idempotency key was used for a different ticket.', { ticketId: prior.id })
      }
      return { ...toTicket(prior), deduplicated: true }
    }
  }
  let email = i.requesterEmail ?? null
  if (i.requesterContactId) {
    const c = h.repos.contacts.get(i.requesterContactId)
    if (!c) fail('not_found', `Contact ${i.requesterContactId} was not found.`, { entity: 'contact', id: i.requesterContactId })
    email = email ?? c.email
  } else if (!email) {
    fail('invalid_field', 'Give requesterContactId or requesterEmail.', { path: 'requesterContactId' })
  }
  const n =
    h.ctx.storage.get<{ n: number }>(
      "SELECT COALESCE(MAX(CAST(SUBSTR(number, 5) AS INTEGER)), 0) + 1 AS n FROM tickets WHERE workspace_id = ?",
      h.ctx.workspace.id,
    )?.n ?? 1
  const t = h.repos.tickets.insert({
    number: `TCK-${String(n).padStart(4, '0')}`,
    subject: i.subject,
    description: i.description,
    contactId: i.requesterContactId ?? null,
    requesterEmail: email,
    ownerId: null,
    priority: i.priority,
    status: 'open',
    firstResponseAt: null,
    resolvedAt: null,
    idempotencyKey: i.idempotencyKey ?? null,
  })
  writeAudit(h, { entityType: 'ticket', entityId: t.id, summary: { number: t.number, priority: t.priority } })
  return { ...toTicket(t), deduplicated: false }
}

// M47.A02
export const getInput = z.object({ ticketId: id })
export const getOutput = ticketOut.extend({ noteCount: z.number(), replyCount: z.number() })
export function getTicket(i: z.output<typeof getInput>, h: HCtx): z.infer<typeof getOutput> {
  requirePermission(h, 'tickets.read')
  const t = openTicket(h, i.ticketId, { allowClosed: true })
  return {
    ...toTicket(t),
    noteCount: h.repos.ticketNotes.count({ ticketId: t.id }),
    replyCount: h.repos.ticketReplies.count({ ticketId: t.id }),
  }
}

// M47.A03
export const searchInput = z.object({
  status: status.optional(),
  priority: priority.optional(),
  ownerId: id.optional(),
  contactId: id.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  ...pageInput,
})
export const searchOutput = z.object({
  items: z.array(
    z.object({ id: z.string(), number: z.string(), subject: z.string(), priority, status, ownerId: z.string().nullable(), contactId: z.string().nullable(), createdAt: z.string() }),
  ),
  total: z.number(),
})
export function searchTickets(i: z.output<typeof searchInput>, h: HCtx): z.infer<typeof searchOutput> {
  requirePermission(h, 'tickets.read')
  const where = ['workspace_id = ?']
  const params: (string | number)[] = [h.ctx.workspace.id]
  for (const [col, v] of [['status', i.status], ['priority', i.priority], ['owner_id', i.ownerId], ['contact_id', i.contactId]] as const) {
    if (v !== undefined) {
      where.push(`${col} = ?`)
      params.push(v)
    }
  }
  if (i.q) {
    where.push("(subject LIKE ? ESCAPE '\\' OR number LIKE ? ESCAPE '\\')")
    params.push(likeTerm(i.q), likeTerm(i.q))
  }
  const w = where.join(' AND ')
  const total = h.ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM tickets WHERE ${w}`, ...params)?.n ?? 0
  const rows = h.ctx.storage.all<Record<string, string | null>>(
    `SELECT * FROM tickets WHERE ${w} ORDER BY created_at, id LIMIT ? OFFSET ?`,
    ...params,
    i.limit,
    i.offset,
  )
  return {
    total,
    items: rows.map((r) => ({
      id: r.id as string,
      number: r.number as string,
      subject: r.subject as string,
      priority: r.priority as z.infer<typeof priority>,
      status: r.status as z.infer<typeof status>,
      ownerId: r.owner_id ?? null,
      contactId: r.contact_id ?? null,
      createdAt: r.created_at as string,
    })),
  }
}

// M47.A04
export const assignInput = z.object({ ticketId: id, ownerId: id, expectedVersion })
export function assignOwner(i: z.output<typeof assignInput>, h: HCtx): z.infer<typeof ticketOut> {
  requirePermission(h, 'tickets.write')
  const t = openTicket(h, i.ticketId)
  activeUser(h, i.ownerId)
  const u = h.repos.tickets.update(t.id, i.expectedVersion, { ownerId: i.ownerId })
  writeAudit(h, { entityType: 'ticket', entityId: t.id, targetUserId: i.ownerId, summary: { from: t.ownerId, to: i.ownerId } })
  return toTicket(u)
}

// M47.A05
export const priorityInput = z.object({ ticketId: id, priority, expectedVersion })
export function setPriority(i: z.output<typeof priorityInput>, h: HCtx): z.infer<typeof ticketOut> {
  requirePermission(h, 'tickets.write')
  const t = openTicket(h, i.ticketId)
  const u = h.repos.tickets.update(t.id, i.expectedVersion, { priority: i.priority })
  writeAudit(h, { entityType: 'ticket', entityId: t.id, summary: { from: t.priority, to: i.priority } })
  return toTicket(u)
}

// M47.A06
export const statusInput = z.object({ ticketId: id, status, expectedVersion })
export function setStatus(i: z.output<typeof statusInput>, h: HCtx): z.infer<typeof ticketOut> {
  requirePermission(h, 'tickets.write')
  const t = openTicket(h, i.ticketId, { allowClosed: true })
  const allowed = TICKET_TRANSITIONS[t.status]
  if (!allowed.includes(i.status)) {
    fail('invalid_transition', `Cannot move a ticket from ${t.status} to ${i.status}.`, { from: t.status, to: i.status, allowed: [...allowed] })
  }
  const resolvedAt = i.status === 'resolved' ? h.now().toISOString() : i.status === 'closed' ? t.resolvedAt : null
  const u = h.repos.tickets.update(t.id, i.expectedVersion, { status: i.status, resolvedAt })
  writeAudit(h, { entityType: 'ticket', entityId: t.id, summary: { from: t.status, to: i.status } })
  return toTicket(u)
}

// M47.A07
export const noteInput = z.object({ ticketId: id, body })
export const noteOutput = z.object({ id: z.string(), ticketId: z.string(), authorId: z.string().nullable(), body: z.string(), createdAt: z.string() })
export function addNote(i: z.output<typeof noteInput>, h: HCtx): z.infer<typeof noteOutput> {
  requirePermission(h, 'tickets.write')
  const t = openTicket(h, i.ticketId, { allowClosed: true })
  const author = h.ctx.actor.kind === 'user' && h.repos.users.get(h.ctx.actor.id) ? h.ctx.actor.id : null
  const n = h.repos.ticketNotes.insert({ ticketId: t.id, authorId: author, body: i.body })
  writeAudit(h, { entityType: 'ticket_note', entityId: n.id, summary: { ticketId: t.id } })
  return { id: n.id, ticketId: n.ticketId, authorId: n.authorId, body: n.body, createdAt: n.createdAt }
}

// M47.A08
export const replyInput = z.object({ ticketId: id, body, idempotencyKey: idem })
export const replyOutput = z.object({
  id: z.string(),
  ticketId: z.string(),
  toEmail: z.string(),
  body: z.string(),
  status: z.literal('simulated'),
  deduplicated: z.boolean(),
})
export function replyToRequester(i: z.output<typeof replyInput>, h: HCtx): z.infer<typeof replyOutput> {
  requirePermission(h, 'tickets.write')
  const t = openTicket(h, i.ticketId)
  if (i.idempotencyKey) {
    const prior = h.repos.ticketReplies.find({ ticketId: t.id, idempotencyKey: i.idempotencyKey })
    if (prior) {
      if (prior.body !== i.body) fail('idempotency_mismatch', 'The idempotency key was used for a different reply.', { replyId: prior.id })
      return { id: prior.id, ticketId: t.id, toEmail: prior.toEmail, body: prior.body, status: 'simulated', deduplicated: true }
    }
  }
  const contact = t.contactId ? h.repos.contacts.get(t.contactId) : undefined
  const to = contact?.email ?? t.requesterEmail
  if (!to) fail('no_requester_email', 'The requester has no email address.', { ticketId: t.id })
  // Simulated: a local record only. Nothing is sent and the emails table is untouched.
  const r = h.repos.ticketReplies.insert({ ticketId: t.id, toEmail: to, body: i.body, status: 'simulated', idempotencyKey: i.idempotencyKey ?? null })
  if (t.firstResponseAt === null) h.repos.tickets.update(t.id, t.version, { firstResponseAt: h.now().toISOString() })
  writeAudit(h, { entityType: 'ticket_reply', entityId: r.id, summary: { ticketId: t.id } })
  return { id: r.id, ticketId: t.id, toEmail: to, body: r.body, status: 'simulated', deduplicated: false }
}

// M47.A09
export const linkInput = z.object({ ticketId: id, contactId: id, expectedVersion })
export function linkContact(i: z.output<typeof linkInput>, h: HCtx): z.infer<typeof ticketOut> {
  requirePermission(h, 'tickets.write')
  const t = openTicket(h, i.ticketId)
  const c = h.repos.contacts.get(i.contactId)
  if (!c) fail('not_found', `Contact ${i.contactId} was not found.`, { entity: 'contact', id: i.contactId })
  const u = h.repos.tickets.update(t.id, i.expectedVersion, { contactId: c.id, requesterEmail: t.requesterEmail ?? c.email })
  writeAudit(h, { entityType: 'ticket', entityId: t.id, summary: { contactId: c.id } })
  return toTicket(u)
}

// M47.A10
export const slaInput = z.object({ ticketId: id })
const clockOut = z.object({ dueAt: z.string(), state: z.enum(['on_track', 'at_risk', 'breached', 'met']) })
export const slaOutput = z.object({
  ticketId: z.string(),
  priority,
  status,
  firstResponse: clockOut,
  resolution: clockOut,
  overall: z.enum(['on_track', 'at_risk', 'breached', 'met']),
})
export function getSla(i: z.output<typeof slaInput>, h: HCtx): z.infer<typeof slaOutput> {
  requirePermission(h, 'tickets.read')
  const t = openTicket(h, i.ticketId, { allowClosed: true })
  return { ticketId: t.id, priority: t.priority, status: t.status, ...slaStatus(t, h.now()) }
}
