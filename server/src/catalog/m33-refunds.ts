import { z } from 'zod'
import type { Payment, Refund } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { type Kit, commerceAction, guard, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { refundableBalance } from './_commerce/pricing.js'
import { ExpectedVersion, Id, PosCents, Text } from './_commerce/schemas.js'
import { REFUND_NEXT, assertTransition } from './_commerce/states.js'

const Status = z.enum(['requested', 'approved', 'rejected', 'executed'])
const RefundOut = z.object({
  id: z.string(),
  version: z.number().int(),
  paymentId: z.string(),
  amountCents: z.number().int(),
  status: Status,
  reason: z.string(),
  approvedBy: z.string().nullable(),
  executedAt: z.string().nullable(),
})
const refund = (x: Refund) => ({ id: x.id, version: x.version, paymentId: x.paymentId, amountCents: x.amountCents, status: x.status, reason: x.reason, approvedBy: x.approvedBy, executedAt: x.executedAt })

/** The one place that enforces "a refund cannot exceed its payment". Other refunds that are not rejected hold part of it. */
function assertWithinBalance(k: Kit, p: Payment, amountCents: number, selfId?: string): void {
  if (p.status !== 'succeeded') fail('invalid_state', 'Only a succeeded payment can be refunded.', { entity: 'payment', id: p.id, status: p.status })
  const { balanceCents } = refundableBalance(k.r, p, selfId)
  if (amountCents > balanceCents) fail('amount_exceeds_balance', 'The refund is above the refundable balance of the payment.', { requested: amountCents, available: balanceCents })
}
function open(x: Refund): void {
  if (x.status !== 'requested' && x.status !== 'approved') fail('invalid_state', `A ${x.status} refund cannot be changed.`, { entity: 'refund', id: x.id, status: x.status })
}

export default defineModule({
  id: 'M33',
  name: 'Refunds',
  description: 'Manage refund requests against recorded payments.',
  actions: [
    commerceAction({
      id: 'M33.A01',
      name: 'Create refund request',
      description: 'Request a refund of a succeeded payment. The total of live refunds cannot exceed the payment.',
      input: z.object({ paymentId: Id, amountCents: PosCents, reason: Text }),
      output: RefundOut,
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.payments.getOrThrow(i.paymentId)
        assertWithinBalance(k, p, i.amountCents)
        return refund(k.r.refunds.insert({ id: k.newId('refund'), paymentId: p.id, amountCents: i.amountCents, status: 'requested', reason: i.reason, approvedBy: null, executedAt: null }))
      },
    }),
    commerceAction({
      id: 'M33.A02',
      name: 'Get refund request',
      description: 'Get a refund request by id.',
      input: z.object({ refundId: Id }),
      output: RefundOut,
      effects: ['read'],
      run: (i, k) => refund(k.r.refunds.getOrThrow(i.refundId)),
    }),
    commerceAction({
      id: 'M33.A03',
      name: 'Search refund requests',
      description: 'Search refund requests by payment and status.',
      input: z.object({ paymentId: Id.optional(), status: Status.optional(), ...PageIn }),
      output: pageOut(RefundOut),
      effects: ['read'],
      run: (i, k) => {
        const where = { ...(i.paymentId && { paymentId: i.paymentId }), ...(i.status && { status: i.status }) }
        const page = paginate(k.r.refunds.list({ where, orderBy: 'createdAt' }), i)
        return { items: page.items.map(refund), total: page.total }
      },
    }),
    commerceAction({
      id: 'M33.A04',
      name: 'Set refund reason',
      description: 'Change the reason of a requested or approved refund.',
      input: z.object({ refundId: Id, reason: Text, expectedVersion: ExpectedVersion }),
      output: RefundOut,
      effects: ['write'],
      run: (i, k) => {
        const x = k.r.refunds.getOrThrow(i.refundId)
        guard(x, i.expectedVersion, 'refunds')
        open(x)
        return refund(patch(k.r.refunds, x.id, { reason: i.reason }))
      },
    }),
    commerceAction({
      id: 'M33.A05',
      name: 'Set partial refund amount',
      description: 'Change the amount of a requested or approved refund within the refundable balance.',
      input: z.object({ refundId: Id, amountCents: PosCents, expectedVersion: ExpectedVersion }),
      output: RefundOut,
      effects: ['write'],
      run: (i, k) => {
        const x = k.r.refunds.getOrThrow(i.refundId)
        guard(x, i.expectedVersion, 'refunds')
        open(x)
        assertWithinBalance(k, k.r.payments.getOrThrow(x.paymentId), i.amountCents, x.id)
        return refund(patch(k.r.refunds, x.id, { amountCents: i.amountCents }))
      },
    }),
    commerceAction({
      id: 'M33.A06',
      name: 'Check refundable balance',
      description: 'Get what can still be refunded on a payment. Rejected refunds do not count.',
      input: z.object({ paymentId: Id }),
      output: z.object({ paymentId: z.string(), paymentStatus: z.enum(['succeeded', 'failed']), amountCents: z.number().int(), committedCents: z.number().int(), executedCents: z.number().int(), balanceCents: z.number().int() }),
      effects: ['read'],
      run: (i, k) => {
        const p = k.r.payments.getOrThrow(i.paymentId)
        const b = refundableBalance(k.r, p)
        return { paymentId: p.id, paymentStatus: p.status, amountCents: b.amountCents, committedCents: b.committedCents, executedCents: b.executedCents, balanceCents: b.balanceCents }
      },
    }),
    commerceAction({
      id: 'M33.A07',
      name: 'Approve refund request',
      description: 'Approve a requested refund. The acting user is recorded as approver.',
      input: z.object({ refundId: Id, expectedVersion: ExpectedVersion }),
      output: RefundOut,
      effects: ['write'],
      run: (i, k) => {
        const x = k.r.refunds.getOrThrow(i.refundId)
        guard(x, i.expectedVersion, 'refunds')
        assertTransition(REFUND_NEXT, x.status, 'approved', 'refund')
        assertWithinBalance(k, k.r.payments.getOrThrow(x.paymentId), x.amountCents, x.id)
        const approver = k.ctx.actor.kind === 'user' ? k.r.users.get(k.ctx.actor.id)?.id ?? null : null
        return refund(patch(k.r.refunds, x.id, { status: 'approved', approvedBy: approver }))
      },
    }),
    commerceAction({
      id: 'M33.A08',
      name: 'Reject refund request',
      description: 'Reject a requested or approved refund and release its share of the payment.',
      input: z.object({ refundId: Id, expectedVersion: ExpectedVersion }),
      output: RefundOut,
      effects: ['destructive'],
      run: (i, k) => {
        const x = k.r.refunds.getOrThrow(i.refundId)
        guard(x, i.expectedVersion, 'refunds')
        assertTransition(REFUND_NEXT, x.status, 'rejected', 'refund')
        return refund(patch(k.r.refunds, x.id, { status: 'rejected' }))
      },
    }),
    commerceAction({
      id: 'M33.A09',
      name: 'Execute simulated refund',
      description: 'Execute an approved refund as a local record. No money moves. Repeating it changes nothing.',
      input: z.object({ refundId: Id, expectedVersion: ExpectedVersion }),
      output: z.object({ refundId: z.string(), version: z.number().int(), status: z.literal('executed'), amountCents: z.number().int(), executedAt: z.string(), replayed: z.boolean() }),
      effects: ['write', 'external'],
      run: (i, k) => {
        const x = k.r.refunds.getOrThrow(i.refundId)
        if (x.status === 'executed' && x.executedAt) return { refundId: x.id, version: x.version, status: 'executed' as const, amountCents: x.amountCents, executedAt: x.executedAt, replayed: true }
        guard(x, i.expectedVersion, 'refunds')
        if (x.status !== 'approved') fail('not_approved', 'Only an approved refund can be executed.', { status: x.status })
        assertWithinBalance(k, k.r.payments.getOrThrow(x.paymentId), x.amountCents, x.id)
        const done = patch(k.r.refunds, x.id, { status: 'executed', executedAt: k.nowIso })
        return { refundId: done.id, version: done.version, status: 'executed' as const, amountCents: done.amountCents, executedAt: k.nowIso, replayed: false }
      },
    }),
    commerceAction({
      id: 'M33.A10',
      name: 'Get refund execution status',
      description: 'Get whether a refund was executed and whether it can still be executed.',
      input: z.object({ refundId: Id }),
      output: z.object({ refundId: z.string(), status: Status, executed: z.boolean(), executedAt: z.string().nullable(), amountCents: z.number().int(), paymentId: z.string(), canExecute: z.boolean(), refundableBalanceCents: z.number().int() }),
      effects: ['read'],
      run: (i, k) => {
        const x = k.r.refunds.getOrThrow(i.refundId)
        const p = k.r.payments.getOrThrow(x.paymentId)
        const b = refundableBalance(k.r, p, x.id)
        return { refundId: x.id, status: x.status, executed: x.status === 'executed', executedAt: x.executedAt, amountCents: x.amountCents, paymentId: p.id, canExecute: x.status === 'approved' && x.amountCents <= b.balanceCents, refundableBalanceCents: b.balanceCents }
      },
    }),
  ],
})
