import { z } from 'zod'
import { REQUEST_CHANNELS, REVIEW_REQUEST_STATUSES, RESPONSE_STATUSES, type ReviewRequest, ratingSummary } from '../domain/batchG.js'
import { defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, iso, kit, like, listOut, need, pageIn, pageQuery, patch, preview, tx, ver } from './_kit.js'

const M = 'M45'
const rating = z.number().int().min(1).max(5)
const requestOut = z.object({
  id: z.string(), version: z.number().int(), contactId: z.string(), channel: z.enum(REQUEST_CHANNELS), status: z.enum(REVIEW_REQUEST_STATUSES),
  message: z.string(), sentAt: z.string().nullable(),
})
const toRequest = (q: ReviewRequest) => ({ id: q.id, version: q.version, contactId: q.contactId, channel: q.channel, status: q.status, message: q.message, sentAt: q.sentAt })
const reviewOut = z.object({
  id: z.string(), version: z.number().int(), contactId: z.string(), reviewRequestId: z.string().nullable(), rating: z.number().int(),
  text: z.string(), source: z.string(), reviewedAt: z.string(),
})
const responseOut = z.object({ id: z.string(), version: z.number().int(), reviewId: z.string(), body: z.string(), status: z.enum(RESPONSE_STATUSES), publishedAt: z.string().nullable() })
type RespRow = { id: string; version: number; reviewId: string; body: string; status: 'draft' | 'published'; publishedAt: string | null }
const toResponse = (p: RespRow) => ({ id: p.id, version: p.version, reviewId: p.reviewId, body: p.body, status: p.status, publishedAt: p.publishedAt })

export default defineModule({
  id: M,
  name: 'Reviews',
  description: 'Collect and respond to customer reviews.',
  actions: [
    defineAction({
      id: 'M45.A01', moduleId: M, name: 'Create review request',
      description: 'Create a draft review request for a contact on the email or sms channel.',
      input: z.strictObject({ contactId: id, channel: z.enum(REQUEST_CHANNELS), message: z.string().max(1000).optional() }),
      output: requestOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.contacts, input.contactId, 'contactId')
          if (c.archived) throw invalid('contact_archived', 'An archived contact cannot be asked for a review.')
          return toRequest(r.reviewRequests.insert({ contactId: c.id, channel: input.channel, status: 'draft', message: input.message ?? '', sentAt: null }))
        })
      },
    }),
    defineAction({
      id: 'M45.A02', moduleId: M, name: 'Send review request',
      description: 'Send a draft review request to the contact. The send is simulated and only recorded locally.',
      input: z.strictObject({ requestId: id, expectedVersion: ver }),
      output: requestOut,
      // external: a customer-facing message. Simulated here, it only updates the request row.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso: nowIso } = kit(ctx)
        return tx(ctx, () => {
          const q = need(r.reviewRequests, input.requestId, 'requestId')
          checkVersion(q, input.expectedVersion)
          if (q.status !== 'draft') throw invalid('not_draft', 'Only a draft request can be sent.', { status: q.status })
          const c = need(r.contacts, q.contactId, 'contactId')
          const address = q.channel === 'email' ? c.email : c.phone
          if (!address) throw invalid('missing_address', `The contact has no ${q.channel === 'email' ? 'email address' : 'phone number'}.`)
          return toRequest(patch(r.reviewRequests, q, input.expectedVersion, { status: 'sent', sentAt: nowIso() }))
        })
      },
    }),
    defineAction({
      id: 'M45.A03', moduleId: M, name: 'Cancel unsent review request',
      description: 'Cancel a draft review request that has not been sent.',
      input: z.strictObject({ requestId: id, expectedVersion: ver }),
      output: requestOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const q = need(r.reviewRequests, input.requestId, 'requestId')
          checkVersion(q, input.expectedVersion)
          if (q.status === 'cancelled') return toRequest(q)
          if (q.status === 'sent') throw invalid('already_sent', 'A sent request cannot be cancelled.')
          return toRequest(patch(r.reviewRequests, q, input.expectedVersion, { status: 'cancelled' }))
        })
      },
    }),
    defineAction({
      id: 'M45.A04', moduleId: M, name: 'List review requests',
      description: 'List review requests filtered by status or contact, with the contact name.',
      input: z.strictObject({ status: z.enum(REVIEW_REQUEST_STATUSES).optional(), contactId: id.optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), contactId: z.string(), contactName: z.string(), channel: z.enum(REQUEST_CHANNELS), status: z.enum(REVIEW_REQUEST_STATUSES), sentAt: z.string().nullable() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: string[] = []
        if (input.status) { where.push('t.status = ?'); params.push(input.status) }
        if (input.contactId) { where.push('t.contact_id = ?'); params.push(input.contactId) }
        return pageQuery(ctx, {
          select: "t.id AS id, t.version AS version, t.contact_id AS contactId, c.first_name || ' ' || c.last_name AS contactName, t.channel AS channel, t.status AS status, t.sent_at AS sentAt",
          from: 'review_requests t JOIN contacts c ON c.id = t.contact_id', where, params, order: 't.created_at, t.id', limit: input.limit, offset: input.offset,
        })
      },
    }),
    defineAction({
      id: 'M45.A05', moduleId: M, name: 'Record simulated customer review',
      description: 'Record a simulated customer review with a 1 to 5 rating, optionally linked to a sent review request.',
      input: z.strictObject({ contactId: id, rating, text: z.string().trim().min(1).max(2000), requestId: id.optional(), source: z.string().trim().min(1).max(50).optional() }),
      output: reviewOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r, iso: nowIso } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.contacts, input.contactId, 'contactId')
          if (input.requestId) {
            const q = need(r.reviewRequests, input.requestId, 'requestId')
            if (q.contactId !== c.id) throw invalid('request_contact_mismatch', 'The request belongs to another contact.')
            if (q.status !== 'sent') throw invalid('request_not_sent', 'The request has not been sent.')
          }
          const v = r.reviews.insert({ contactId: c.id, reviewRequestId: input.requestId ?? null, rating: input.rating, text: input.text, source: input.source ?? 'simulated', reviewedAt: nowIso() })
          return { id: v.id, version: v.version, contactId: v.contactId, reviewRequestId: v.reviewRequestId, rating: v.rating, text: v.text, source: v.source, reviewedAt: v.reviewedAt }
        })
      },
    }),
    defineAction({
      id: 'M45.A06', moduleId: M, name: 'Search reviews',
      description: 'Search customer reviews by text, rating range, contact and response state, returning text previews.',
      input: z.strictObject({ query: z.string().trim().min(1).max(100).optional(), minRating: rating.optional(), maxRating: rating.optional(), contactId: id.optional(), hasResponse: z.boolean().optional(), ...pageIn }),
      output: listOut(z.object({ id: z.string(), version: z.number().int(), contactId: z.string(), rating: z.number().int(), textPreview: z.string(), reviewedAt: z.string(), hasResponse: z.boolean() })),
      effects: ['read'],
      async execute(input, ctx) {
        const where: string[] = []
        const params: Array<string | number> = []
        if (input.query) { where.push("t.text LIKE ? ESCAPE '\\'"); params.push(like(input.query)) }
        if (input.minRating !== undefined) { where.push('t.rating >= ?'); params.push(input.minRating) }
        if (input.maxRating !== undefined) { where.push('t.rating <= ?'); params.push(input.maxRating) }
        if (input.contactId) { where.push('t.contact_id = ?'); params.push(input.contactId) }
        if (input.hasResponse !== undefined) where.push(`${input.hasResponse ? '' : 'NOT '}EXISTS (SELECT 1 FROM review_responses x WHERE x.review_id = t.id)`)
        const page = pageQuery<{ id: string; version: number; contactId: string; rating: number; text: string; reviewedAt: string; hasResponse: number }>(ctx, {
          select: 't.id AS id, t.version AS version, t.contact_id AS contactId, t.rating AS rating, t.text AS text, t.reviewed_at AS reviewedAt, EXISTS (SELECT 1 FROM review_responses x WHERE x.review_id = t.id) AS hasResponse',
          from: 'reviews t', where, params, order: 't.reviewed_at DESC, t.id', limit: input.limit, offset: input.offset,
        })
        return { ...page, items: page.items.map(({ text, hasResponse, ...rest }) => ({ ...rest, textPreview: preview(text), hasResponse: hasResponse === 1 })) }
      },
    }),
    defineAction({
      id: 'M45.A07', moduleId: M, name: 'Get review details',
      description: 'Get one customer review with the contact name and its response, if any.',
      input: z.strictObject({ reviewId: id }),
      output: reviewOut.extend({ contactName: z.string(), response: responseOut.nullable() }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const v = need(r.reviews, input.reviewId, 'reviewId')
        const c = need(r.contacts, v.contactId, 'contactId')
        const resp = r.reviewResponses.find({ reviewId: v.id })
        return {
          id: v.id, version: v.version, contactId: v.contactId, reviewRequestId: v.reviewRequestId, rating: v.rating, text: v.text, source: v.source, reviewedAt: v.reviewedAt,
          contactName: `${c.firstName} ${c.lastName}`, response: resp ? toResponse(resp) : null,
        }
      },
    }),
    defineAction({
      id: 'M45.A08', moduleId: M, name: 'Draft review response',
      description: 'Create or update the draft response to a review. A published response cannot be changed.',
      input: z.strictObject({ reviewId: id, body: z.string().trim().min(1).max(2000), expectedVersion: ver.describe('Version of the existing response, if any') }),
      output: responseOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const v = need(r.reviews, input.reviewId, 'reviewId')
          const existing = r.reviewResponses.find({ reviewId: v.id })
          if (!existing) return toResponse(r.reviewResponses.insert({ reviewId: v.id, body: input.body, status: 'draft', publishedAt: null }))
          checkVersion(existing, input.expectedVersion)
          if (existing.status === 'published') throw invalid('already_published', 'The response is already published.')
          return toResponse(patch(r.reviewResponses, existing, input.expectedVersion, { body: input.body }))
        })
      },
    }),
    defineAction({
      id: 'M45.A09', moduleId: M, name: 'Publish review response',
      description: 'Publish the drafted response to a review so the customer can see it.',
      input: z.strictObject({ reviewId: id }),
      output: responseOut,
      // external: a public, customer-facing reply.
      effects: ['external'],
      async execute(input, ctx) {
        const { r, iso: nowIso } = kit(ctx)
        return tx(ctx, () => {
          const v = need(r.reviews, input.reviewId, 'reviewId')
          const resp = r.reviewResponses.find({ reviewId: v.id })
          if (!resp) throw invalid('no_draft', 'Draft a response first.')
          if (resp.status === 'published') throw invalid('already_published', 'The response is already published.')
          return toResponse(patch(r.reviewResponses, resp, undefined, { status: 'published', publishedAt: nowIso() }))
        })
      },
    }),
    defineAction({
      id: 'M45.A10', moduleId: M, name: 'Get review rating summary',
      description: 'Get the review count, average rating and 1 to 5 distribution for a half-open time window.',
      input: z.strictObject({ since: iso.optional().describe('inclusive ISO-8601 UTC'), until: iso.optional().describe('exclusive ISO-8601 UTC') }),
      output: z.object({ count: z.number().int(), average: z.number().nullable(), distribution: z.object({ '1': z.number().int(), '2': z.number().int(), '3': z.number().int(), '4': z.number().int(), '5': z.number().int() }) }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const inWindow = (t: string): boolean => (!input.since || Date.parse(t) >= Date.parse(input.since)) && (!input.until || Date.parse(t) < Date.parse(input.until))
        return ratingSummary(r.reviews.list().filter((v) => inWindow(v.reviewedAt)).map((v) => v.rating))
      },
    }),
  ],
})
