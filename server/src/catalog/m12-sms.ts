import { z } from 'zod'
import { COMM_CHANNELS, SMS_STATUSES } from '../domain/comms.js'
import type { SmsMessage } from '../domain/comms.js'
import { defineAction, defineModule } from '../registry/index.js'
import { deliveryView } from './_comms/delivery.js'
import { SMS_BODY_MAX, cancelScheduled, draftMessage, getMessage, optOut, receiveInbound, scheduleMessage, sendMessage, variablesInput } from './_comms/messaging.js'
import { segmentSms } from './_comms/sms.js'
import { envelope, expectedVersion, id, isoInstant, page, pageInput, queryPage } from './_shared/core.js'
import { likeContains } from './_shared/page.js'

const status = z.enum(SMS_STATUSES)
const smsOut = z.object({
  id: z.string(), contactId: z.string(), conversationId: z.string().nullable(), templateId: z.string().nullable(), direction: z.enum(['inbound', 'outbound']), status,
  address: z.string().nullable(), body: z.string(), segments: z.number().int(), encoding: z.enum(['gsm7', 'ucs2']),
  scheduledAt: z.string().nullable(), sentAt: z.string().nullable(), failedReason: z.string().nullable(), version: z.number().int(),
})
const toSms = (m: SmsMessage) => ({
  id: m.id, contactId: m.contactId, conversationId: m.conversationId, templateId: m.templateId, direction: m.direction, status: m.status, address: m.address, body: m.body,
  segments: m.segments, encoding: m.encoding, scheduledAt: m.scheduledAt, sentAt: m.sentAt, failedReason: m.failedReason, version: m.version,
})
const sms = (m: unknown) => toSms(m as SmsMessage)
const ver = expectedVersion.optional()
const smsId = id
const body = z.string().min(1).max(SMS_BODY_MAX)
const needsContent = (v: { body?: string | undefined; templateId?: string | undefined }) => v.body !== undefined || v.templateId !== undefined

const draft = defineAction({
  id: 'M12.A01', moduleId: 'M12', name: 'Draft SMS',
  description: 'Store an SMS draft from a body or a template. Never sends. Fails if the contact opted out or has no phone.',
  input: z
    .object({ contactId: id, body: body.optional(), templateId: id.optional(), variables: variablesInput.optional(), conversationId: id.optional() })
    .strict()
    .refine(needsContent, { path: ['body'], message: 'Give a body or a templateId.' }),
  output: smsOut,
  effects: ['write'],
  execute: async (i, ctx) => sms(draftMessage(ctx, 'sms', i)),
})

const preview = defineAction({
  id: 'M12.A02', moduleId: 'M12', name: 'Preview SMS segmentation',
  description: 'Count the characters, encoding and segments of an SMS text. Stores nothing.',
  input: z.object({ body }).strict(),
  output: z.object({ encoding: z.enum(['gsm7', 'ucs2']), length: z.number().int(), segments: z.number().int(), perSegment: z.number().int(), charsLeft: z.number().int() }),
  effects: ['read'],
  execute: async (i) => segmentSms(i.body),
})

const send = defineAction({
  id: 'M12.A03', moduleId: 'M12', name: 'Send SMS',
  description: 'Send a stored SMS draft, or a new SMS to a contact. Simulated: only local records are written. Needs approval.',
  input: z
    .object({ smsId: smsId.optional(), contactId: id.optional(), body: body.optional(), templateId: id.optional(), variables: variablesInput.optional(), expectedVersion: ver })
    .strict()
    .refine((v) => (v.smsId !== undefined) !== (v.contactId !== undefined), { path: ['smsId'], message: 'Give either smsId or contactId.' })
    .refine((v) => v.smsId !== undefined || needsContent(v), { path: ['body'], message: 'Give a body or a templateId.' }),
  output: smsOut,
  effects: ['write', 'external'],
  execute: async (i, ctx) =>
    sms(sendMessage(ctx, 'sms', { id: i.smsId, expectedVersion: i.expectedVersion, inline: i.contactId ? { contactId: i.contactId, body: i.body, templateId: i.templateId, variables: i.variables } : undefined })),
})

const schedule = defineAction({
  id: 'M12.A04', moduleId: 'M12', name: 'Schedule SMS',
  description: 'Schedule an SMS draft for a future time. Nothing is dispatched automatically in this simulation. Needs approval.',
  input: z.object({ smsId, sendAt: isoInstant, expectedVersion: ver }).strict(),
  output: smsOut,
  effects: ['write', 'external'],
  execute: async (i, ctx) => sms(scheduleMessage(ctx, 'sms', { id: i.smsId, sendAt: i.sendAt, expectedVersion: i.expectedVersion })),
})

const cancel = defineAction({
  id: 'M12.A05', moduleId: 'M12', name: 'Cancel scheduled SMS',
  description: 'Cancel a scheduled SMS so it is not sent. Only scheduled messages can be cancelled.',
  input: z.object({ smsId, expectedVersion: ver }).strict(),
  output: smsOut,
  effects: ['write', 'destructive'],
  execute: async (i, ctx) => sms(cancelScheduled(ctx, 'sms', { id: i.smsId, expectedVersion: i.expectedVersion })),
})

const get = defineAction({
  id: 'M12.A06', moduleId: 'M12', name: 'Get SMS details',
  description: 'Get one SMS record with its status, segments and times.',
  input: z.object({ smsId }).strict(),
  output: smsOut,
  effects: ['read'],
  execute: async (i, ctx) => sms(getMessage(ctx, 'sms', i.smsId)),
})

const search = defineAction({
  id: 'M12.A07', moduleId: 'M12', name: 'Search SMS messages',
  description: 'Find SMS records by contact, status, direction, text or time range. Newest first.',
  input: z.object({ contactId: id.optional(), status: status.optional(), direction: z.enum(['inbound', 'outbound']).optional(), text: z.string().trim().min(1).max(100).optional(), from: isoInstant.optional(), to: isoInstant.optional(), ...pageInput }).strict(),
  output: envelope(smsOut),
  effects: ['read'],
  execute: async (i, ctx) => {
    const at = 'COALESCE(sent_at, scheduled_at, created_at)'
    const { rows, total } = queryPage<SmsMessage>(
      ctx, 'sms_messages',
      [
        i.contactId ? ['contact_id = ?', i.contactId] : undefined, i.status ? ['status = ?', i.status] : undefined, i.direction ? ['direction = ?', i.direction] : undefined,
        i.text ? ["body LIKE ? ESCAPE '\\'", likeContains(i.text)] : undefined, i.from ? [`${at} >= ?`, i.from] : undefined, i.to ? [`${at} < ?`, i.to] : undefined,
      ],
      `${at} DESC, id`, i,
    )
    return page(rows.map(toSms), total, i)
  },
})

const delivery = defineAction({
  id: 'M12.A08', moduleId: 'M12', name: 'Get SMS delivery status',
  description: 'Get the simulated delivery state of an SMS: queued, delivered, failed, scheduled or cancelled. Changes nothing.',
  input: z.object({ smsId }).strict(),
  output: z.object({ id: z.string(), status, state: z.enum(['draft', 'scheduled', 'queued', 'delivered', 'received', 'failed', 'cancelled']), at: z.string().nullable(), reason: z.string().nullable() }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const m = getMessage(ctx, 'sms', i.smsId) as SmsMessage
    return { id: m.id, status: m.status, ...deliveryView(m, 'sms', ctx.clock.now()) }
  },
})

const inbound = defineAction({
  id: 'M12.A09', moduleId: 'M12', name: 'Receive simulated inbound SMS',
  description: 'Record an SMS from a contact in an open conversation and mark it unread. STOP also records an opt-out.',
  input: z.object({ contactId: id, body }).strict(),
  output: z.object({ smsId: z.string(), conversationId: z.string(), optedOut: z.boolean() }),
  effects: ['write'],
  execute: async (i, ctx) => {
    const r = receiveInbound(ctx, 'sms', i)
    return { smsId: r.message.id, conversationId: r.conversationId, optedOut: r.optedOut }
  },
})

const optout = defineAction({
  id: 'M12.A10', moduleId: 'M12', name: 'Record SMS opt-out',
  description: 'Record that a contact opted out of SMS. Later SMS sends and drafts for them are refused.',
  input: z.object({ contactId: id, source: z.string().trim().min(1).max(60).default('agent') }).strict(),
  output: z.object({ contactId: z.string(), channel: z.enum(COMM_CHANNELS), optedOutAt: z.string(), alreadyOptedOut: z.boolean() }),
  effects: ['write'],
  execute: async (i, ctx) => optOut(ctx, 'sms', i),
})

export default defineModule({
  id: 'M12', name: 'SMS', description: 'SMS drafts, scheduling, simulated sending, delivery status, inbound messages and opt-outs.',
  actions: [draft, preview, send, schedule, cancel, get, search, delivery, inbound, optout],
})
