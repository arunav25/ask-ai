import { z } from 'zod'
import { COMM_CHANNELS } from '../domain/comms.js'
import { EMAIL_KINDS, EMAIL_STATUSES } from '../domain/types.js'
import type { Email } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/index.js'
import { buildRenderContext, mergeData } from './_comms/context.js'
import { deliveryView } from './_comms/delivery.js'
import { EMAIL_BODY_MAX, SUBJECT_MAX, cancelScheduled, draftMessage, getMessage, optOut, receiveInbound, scheduleMessage, sendMessage, variablesInput } from './_comms/messaging.js'
import { optionalNames, render } from './_comms/render.js'
import { parseVars } from './_comms/templates.js'
import { envelope, expectedVersion, fail, id, isoInstant, must, page, pageInput, queryPage, repos } from './_shared/core.js'
import { likeContains } from './_shared/page.js'

const status = z.enum(EMAIL_STATUSES)
const kind = z.enum(EMAIL_KINDS)
const emailOut = z.object({
  id: z.string(), contactId: z.string(), conversationId: z.string().nullable(), templateId: z.string().nullable(), invoiceId: z.string().nullable(), kind,
  direction: z.enum(['inbound', 'outbound']), status, subject: z.string(), body: z.string(), address: z.string().nullable(),
  scheduledAt: z.string().nullable(), sentAt: z.string().nullable(), failedReason: z.string().nullable(), version: z.number().int(),
})
const toEmail = (m: Email) => ({
  id: m.id, contactId: m.contactId, conversationId: m.conversationId, templateId: m.templateId, invoiceId: m.invoiceId, kind: m.kind, direction: m.direction, status: m.status,
  subject: m.subject, body: m.body, address: m.address, scheduledAt: m.scheduledAt, sentAt: m.sentAt, failedReason: m.failedReason, version: m.version,
})
const email = (m: unknown) => toEmail(m as Email)
const ver = expectedVersion.optional()
const emailId = id
const subject = z.string().trim().min(1).max(SUBJECT_MAX)
const body = z.string().min(1).max(EMAIL_BODY_MAX)
const needsContent = (v: { body?: string | undefined; templateId?: string | undefined }) => v.body !== undefined || v.templateId !== undefined

const draft = defineAction({
  id: 'M13.A01', moduleId: 'M13', name: 'Draft email',
  description: 'Store an email draft from a body or a template. Never sends. A second open reminder draft for one invoice is refused.',
  input: z
    .object({
      contactId: id, templateId: id.optional(), subject: subject.optional(), body: body.optional(), variables: variablesInput.optional(), kind: kind.default('general'),
      invoiceId: id.optional(), conversationId: id.optional(),
    })
    .strict()
    .refine(needsContent, { path: ['body'], message: 'Give a body or a templateId.' }),
  output: emailOut,
  effects: ['write'],
  execute: async (i, ctx) => email(draftMessage(ctx, 'email', i)),
})

const preview = defineAction({
  id: 'M13.A02', moduleId: 'M13', name: 'Preview email',
  description: 'Render the subject and body from a template or given text, and list missing variables. Stores nothing.',
  input: z
    .object({ templateId: id.optional(), subject: subject.optional(), body: body.optional(), contactId: id.optional(), invoiceId: id.optional(), variables: variablesInput.optional() })
    .strict()
    .refine(needsContent, { path: ['templateId'], message: 'Give a templateId or a body.' }),
  output: z.object({ subject: z.string().nullable(), body: z.string(), missing: z.array(z.string()) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const t = i.templateId ? must(r.templates, i.templateId, 'template') : undefined
    if (t && t.kind !== 'email') fail('validation_failed', 'The template is not an email template.', { fieldErrors: [{ key: 'templateId', code: 'template_kind' }] })
    const data = mergeData(buildRenderContext(r, { contactId: i.contactId, invoiceId: i.invoiceId }).data, i.variables)
    const optional = t ? optionalNames(parseVars(t.variablesJson)) : new Set<string>()
    const s = i.subject ?? t?.subject ?? null
    const rs = s === null ? undefined : render(s, data, optional)
    const rb = render(i.body ?? t?.body ?? '', data, optional)
    return { subject: rs?.text ?? null, body: rb.text, missing: [...new Set([...(rs?.missing ?? []), ...rb.missing])] }
  },
})

const send = defineAction({
  id: 'M13.A03', moduleId: 'M13', name: 'Send email',
  description: 'Send a stored email draft, or a new email to a contact. Simulated: only local records are written. Needs approval.',
  input: z
    .object({
      emailId: emailId.optional(), contactId: id.optional(), templateId: id.optional(), subject: subject.optional(), body: body.optional(), variables: variablesInput.optional(),
      kind: kind.default('general'), invoiceId: id.optional(), expectedVersion: ver,
    })
    .strict()
    .refine((v) => (v.emailId !== undefined) !== (v.contactId !== undefined), { path: ['emailId'], message: 'Give either emailId or contactId.' })
    .refine((v) => v.emailId !== undefined || needsContent(v), { path: ['body'], message: 'Give a body or a templateId.' }),
  output: emailOut,
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    email(
      sendMessage(ctx, 'email', {
        id: i.emailId, expectedVersion: i.expectedVersion,
        inline: i.contactId ? { contactId: i.contactId, templateId: i.templateId, subject: i.subject, body: i.body, variables: i.variables, kind: i.kind, invoiceId: i.invoiceId } : undefined,
      }),
    ),
})

const schedule = defineAction({
  id: 'M13.A04', moduleId: 'M13', name: 'Schedule email',
  description: 'Schedule an email draft for a future time. Nothing is dispatched automatically in this simulation. Needs approval.',
  input: z.object({ emailId, sendAt: isoInstant, expectedVersion: ver }).strict(),
  output: emailOut,
  effects: ['write', 'external'],
  execute: async (i, ctx) => email(scheduleMessage(ctx, 'email', { id: i.emailId, sendAt: i.sendAt, expectedVersion: i.expectedVersion })),
})

const cancel = defineAction({
  id: 'M13.A05', moduleId: 'M13', name: 'Cancel scheduled email',
  description: 'Cancel a scheduled or draft email so it is not sent. Sent and received messages cannot be cancelled.',
  input: z.object({ emailId, expectedVersion: ver }).strict(),
  output: emailOut,
  effects: ['write', 'destructive'],
  execute: async (i, ctx) => email(cancelScheduled(ctx, 'email', { id: i.emailId, expectedVersion: i.expectedVersion, includeDrafts: true })),
})

const get = defineAction({
  id: 'M13.A06', moduleId: 'M13', name: 'Get email details',
  description: 'Get one email record with its status, subject, body and times.',
  input: z.object({ emailId }).strict(),
  output: emailOut,
  effects: ['read'],
  execute: async (i, ctx) => email(getMessage(ctx, 'email', i.emailId)),
})

const search = defineAction({
  id: 'M13.A07', moduleId: 'M13', name: 'Search email messages',
  description: 'Find email records by contact, kind, status, invoice, text or time range. Also checks who already got a reminder. Newest first.',
  input: z.object({
    contactId: id.optional(), kind: kind.optional(), status: status.optional(), direction: z.enum(['inbound', 'outbound']).optional(), invoiceId: id.optional(),
    text: z.string().trim().min(1).max(100).optional(), from: isoInstant.optional(), to: isoInstant.optional(), ...pageInput,
  }).strict(),
  output: envelope(emailOut),
  effects: ['read'],
  execute: async (i, ctx) => {
    const at = 'COALESCE(sent_at, scheduled_at, created_at)'
    const like = i.text ? likeContains(i.text) : ''
    const { rows, total } = queryPage<Email>(
      ctx, 'emails',
      [
        i.contactId ? ['contact_id = ?', i.contactId] : undefined, i.kind ? ['kind = ?', i.kind] : undefined, i.status ? ['status = ?', i.status] : undefined,
        i.direction ? ['direction = ?', i.direction] : undefined, i.invoiceId ? ['invoice_id = ?', i.invoiceId] : undefined,
        i.text ? ["(subject LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')", like, like] : undefined,
        i.from ? [`${at} >= ?`, i.from] : undefined, i.to ? [`${at} < ?`, i.to] : undefined,
      ],
      `${at} DESC, id`, i,
    )
    return page(rows.map(toEmail), total, i)
  },
})

const delivery = defineAction({
  id: 'M13.A08', moduleId: 'M13', name: 'Get email delivery status',
  description: 'Get the simulated delivery state of an email: queued, delivered, failed, scheduled or cancelled. Changes nothing.',
  input: z.object({ emailId }).strict(),
  output: z.object({ id: z.string(), status, state: z.enum(['draft', 'scheduled', 'queued', 'delivered', 'received', 'failed', 'cancelled']), at: z.string().nullable(), reason: z.string().nullable() }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const m = getMessage(ctx, 'email', i.emailId) as Email
    return { id: m.id, status: m.status, ...deliveryView(m, 'email', ctx.clock.now()) }
  },
})

const inbound = defineAction({
  id: 'M13.A09', moduleId: 'M13', name: 'Receive simulated inbound email',
  description: 'Record an email from a contact in an open conversation and mark it unread.',
  input: z.object({ contactId: id, subject: subject.optional(), body }).strict(),
  output: z.object({ emailId: z.string(), conversationId: z.string() }),
  effects: ['write'],
  execute: async (i, ctx) => {
    const r = receiveInbound(ctx, 'email', i)
    return { emailId: r.message.id, conversationId: r.conversationId }
  },
})

const unsubscribe = defineAction({
  id: 'M13.A10', moduleId: 'M13', name: 'Record email unsubscribe',
  description: 'Record that a contact unsubscribed from email. Later email sends and drafts for them are refused.',
  input: z.object({ contactId: id, source: z.string().trim().min(1).max(60).default('agent') }).strict(),
  output: z.object({ contactId: z.string(), channel: z.enum(COMM_CHANNELS), optedOutAt: z.string(), alreadyOptedOut: z.boolean() }),
  effects: ['write'],
  execute: async (i, ctx) => optOut(ctx, 'email', i),
})

export default defineModule({
  id: 'M13', name: 'Email', description: 'Email drafts, previews, scheduling, simulated sending, delivery status, inbound messages and unsubscribes.',
  actions: [draft, preview, send, schedule, cancel, get, search, delivery, inbound, unsubscribe],
})
