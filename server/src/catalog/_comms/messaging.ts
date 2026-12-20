import { z } from 'zod'
import type { CommChannel, SmsMessage } from '../../domain/comms.js'
import type { Email, MessageTemplate } from '../../domain/types.js'
import type { ExecutionContext } from '../../registry/index.js'
import type { Repos } from '../../storage/repos/index.js'
import { assertTransition, checkVersion, fail, mapStorageErrors, must, nowIso, repos } from '../_shared/core.js'
import { buildRenderContext, mergeData } from './context.js'
import { ensureConversation, appendMessage } from './conversation.js'
import { simulateSend } from './delivery.js'
import { assertCanContact, liveContact, recordOptOut } from './optout.js'
import { type Scalar, optionalNames, renderStrict } from './render.js'
import { segmentSms } from './sms.js'
import { parseVars } from './templates.js'

export const SMS_BODY_MAX = 1600
export const EMAIL_BODY_MAX = 5000
export const SUBJECT_MAX = 200
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'])

export const variablesInput = z
  .record(z.string().max(80), z.union([z.string().max(500), z.number(), z.boolean()]))
  .refine((v) => Object.keys(v).length <= 30, 'At most 30 variables.')

export interface DraftInput {
  contactId: string
  templateId?: string | undefined
  subject?: string | undefined
  body?: string | undefined
  variables?: Record<string, Scalar> | undefined
  conversationId?: string | undefined
  kind?: 'reminder' | 'general' | undefined
  invoiceId?: string | undefined
}
type Msg = SmsMessage | Email

interface Store {
  get(id: string): Msg | undefined
  insert(v: Record<string, unknown>): Msg
  update(id: string, version: number, patch: Record<string, unknown>): Msg
}
const store = (r: Repos, ch: CommChannel): Store => (ch === 'sms' ? r.smsMessages : r.emails) as unknown as Store
const mustMsg = (r: Repos, ch: CommChannel, msgId: string): Msg => store(r, ch).get(msgId) ?? fail('not_found', `${ch === 'sms' ? 'SMS' : 'email'} not found.`, { entity: ch, id: msgId })

const run = <T>(ctx: ExecutionContext, fn: (r: Repos, now: string) => T): T => mapStorageErrors(() => repos(ctx).transaction(() => fn(repos(ctx), nowIso(ctx))))
const fieldFail = (key: string, code: string, message: string): never => fail('validation_failed', message, { fieldErrors: [{ key, code, message }] })

interface Composed { subject: string | null; body: string; templateId: string | null; invoiceId: string | null; contactId: string; address: string }

/** Resolves recipient, template and variables. Unresolved variables fail by name. Never writes. */
export function compose(r: Repos, ch: CommChannel, i: DraftInput): Composed {
  const contact = liveContact(r, i.contactId)
  const address = assertCanContact(contact, ch)
  let template: MessageTemplate | undefined
  if (i.templateId) {
    template = must(r.templates, i.templateId, 'template')
    if (template.archivedAt) fail('precondition_failed', 'The template is archived.', { missing: ['active_template'], templateId: template.id })
    if (template.kind !== ch) fieldFail('templateId', 'template_kind', `A ${template.kind} template cannot be used for ${ch}.`)
  }
  const ctxData = buildRenderContext(r, { contactId: contact.id, invoiceId: i.invoiceId })
  const data = mergeData(ctxData.data, i.variables)
  const optional = template ? optionalNames(parseVars(template.variablesJson)) : new Set<string>()
  const body = i.body ?? (template ? renderStrict(template.body, data, optional) : fieldFail('body', 'required', 'Give a body or a templateId.'))
  const subject = ch === 'sms' ? null : (i.subject ?? (template?.subject ? renderStrict(template.subject, data, optional) : null))
  if (ch === 'email' && !subject?.trim()) fieldFail('subject', 'required', 'An email needs a subject.')
  if (subject && subject.length > SUBJECT_MAX) fieldFail('subject', 'too_long', `The subject is over ${SUBJECT_MAX} characters.`)
  const max = ch === 'sms' ? SMS_BODY_MAX : EMAIL_BODY_MAX
  if (body.length > max) fieldFail('body', 'too_long', `The body is over ${max} characters.`)
  if (!body.trim()) fieldFail('body', 'required', 'The body is empty.')
  return { subject, body, templateId: template?.id ?? null, invoiceId: i.invoiceId ?? null, contactId: contact.id, address }
}

function insertDraft(r: Repos, ch: CommChannel, i: DraftInput): Msg {
  const c = compose(r, ch, i)
  if (i.conversationId) {
    const conv = must(r.crmConversations, i.conversationId, 'conversation')
    if (conv.contactId !== c.contactId || conv.channel !== ch) fieldFail('conversationId', 'wrong_conversation', 'The conversation belongs to another contact or channel.')
  }
  const s = store(r, ch)
  if (ch === 'sms') {
    const seg = segmentSms(c.body)
    return s.insert({ contactId: c.contactId, conversationId: i.conversationId ?? null, templateId: c.templateId, direction: 'outbound', status: 'draft', address: c.address, body: c.body, segments: seg.segments, encoding: seg.encoding, scheduledAt: null, sentAt: null, failedReason: null })
  }
  const kind = i.kind ?? 'general'
  if (kind === 'reminder') {
    if (!c.invoiceId) fieldFail('invoiceId', 'required', 'A reminder needs an invoiceId.')
    const existing = r.emails.find({ invoiceId: c.invoiceId, kind: 'reminder', status: 'draft', direction: 'outbound' })
    if (existing) fail('conflict', `An open reminder draft already exists for this invoice (id: ${existing.id}).`, { existingId: existing.id })
  }
  return s.insert({ contactId: c.contactId, templateId: c.templateId, invoiceId: c.invoiceId, kind, status: 'draft', subject: c.subject, body: c.body, sentAt: null, direction: 'outbound', address: c.address, conversationId: i.conversationId ?? null, scheduledAt: null, failedReason: null })
}

/** Stores a draft. Never sends, never touches the conversation timeline. */
export const draftMessage = (ctx: ExecutionContext, ch: CommChannel, i: DraftInput): Msg => run(ctx, (r) => insertDraft(r, ch, i))

export function sendMessage(ctx: ExecutionContext, ch: CommChannel, i: { id?: string | undefined; inline?: DraftInput | undefined; expectedVersion?: number | undefined }): Msg {
  return run(ctx, (r, now) => {
    const s = store(r, ch)
    let row: Msg
    if (i.id) {
      row = mustMsg(r, ch, i.id)
      checkVersion(row, i.expectedVersion, ch)
    } else row = insertDraft(r, ch, i.inline as DraftInput)
    if (row.direction !== 'outbound') fail('invalid_state', 'Only an outbound message can be sent.', { entity: ch, id: row.id })
    assertTransition(ch === 'sms' ? 'SMS' : 'Email', row.status, ['draft', 'scheduled'], 'send it')
    const address = assertCanContact(liveContact(r, row.contactId), ch)
    const sim = simulateSend(ch, address)
    if (!sim.ok) return s.update(row.id, row.version, { status: 'failed', failedReason: sim.reason, address })
    let conv = row.conversationId ? r.crmConversations.get(row.conversationId) : undefined
    if (!conv || conv.status === 'closed') conv = ensureConversation(r, row.contactId, ch)
    const sent = s.update(row.id, row.version, { status: 'sent', sentAt: now, address, conversationId: conv.id })
    const subject = (sent as Email).subject
    appendMessage(r, conv.id, { direction: 'outbound', kind: 'message', body: ch === 'email' ? `${subject}\n\n${sent.body}` : sent.body, at: now })
    return sent
  })
}

export function scheduleMessage(ctx: ExecutionContext, ch: CommChannel, i: { id: string; sendAt: string; expectedVersion?: number | undefined }): Msg {
  return run(ctx, (r, now) => {
    const row = mustMsg(r, ch, i.id)
    checkVersion(row, i.expectedVersion, ch)
    assertTransition(ch === 'sms' ? 'SMS' : 'Email', row.status, ['draft'], 'schedule it')
    if (Date.parse(i.sendAt) <= Date.parse(now)) fail('precondition_failed', 'The send time must be in the future.', { missing: ['future_send_time'] })
    assertCanContact(liveContact(r, row.contactId), ch)
    return store(r, ch).update(row.id, row.version, { status: 'scheduled', scheduledAt: i.sendAt })
  })
}

export function cancelScheduled(ctx: ExecutionContext, ch: CommChannel, i: { id: string; expectedVersion?: number | undefined; includeDrafts?: boolean }): Msg {
  return run(ctx, (r) => {
    const row = mustMsg(r, ch, i.id)
    checkVersion(row, i.expectedVersion, ch)
    assertTransition(ch === 'sms' ? 'SMS' : 'Email', row.status, i.includeDrafts ? ['draft', 'scheduled'] : ['scheduled'], 'cancel it')
    return store(r, ch).update(row.id, row.version, { status: 'cancelled' })
  })
}

export const getMessage = (ctx: ExecutionContext, ch: CommChannel, msgId: string): Msg => mustMsg(repos(ctx), ch, msgId)

export function receiveInbound(ctx: ExecutionContext, ch: CommChannel, i: { contactId: string; subject?: string | undefined; body: string }): { message: Msg; conversationId: string; optedOut: boolean } {
  return run(ctx, (r, now) => {
    const contact = liveContact(r, i.contactId)
    const conv = ensureConversation(r, contact.id, ch)
    const s = store(r, ch)
    let message: Msg
    if (ch === 'sms') {
      const seg = segmentSms(i.body)
      message = s.insert({ contactId: contact.id, conversationId: conv.id, templateId: null, direction: 'inbound', status: 'received', address: contact.phone, body: i.body, segments: seg.segments, encoding: seg.encoding, scheduledAt: null, sentAt: now, failedReason: null })
    } else {
      message = s.insert({ contactId: contact.id, templateId: null, invoiceId: null, kind: 'general', status: 'received', subject: i.subject?.trim() || '(no subject)', body: i.body, sentAt: now, direction: 'inbound', address: contact.email, conversationId: conv.id, scheduledAt: null, failedReason: null })
    }
    appendMessage(r, conv.id, { direction: 'inbound', kind: 'message', body: ch === 'email' ? `${(message as Email).subject}\n\n${i.body}` : i.body, at: now })
    const optedOut = ch === 'sms' && STOP_WORDS.has(i.body.trim().toUpperCase())
    if (optedOut) recordOptOut(r, now, contact.id, 'sms', 'inbound_stop')
    return { message, conversationId: conv.id, optedOut }
  })
}

export function optOut(ctx: ExecutionContext, ch: CommChannel, i: { contactId: string; source: string }) {
  return run(ctx, (r, now) => ({ contactId: i.contactId, channel: ch, ...recordOptOut(r, now, i.contactId, ch, i.source) }))
}

export type { Msg }
