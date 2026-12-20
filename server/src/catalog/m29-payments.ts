import { z } from 'zod'
import type { Payment, PaymentRequest } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { commerceAction, guard, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { invoiceBalance, paymentRemainder, refundableBalance } from './_commerce/pricing.js'
import { Currency, ExpectedVersion, Id, Name, PosCents } from './_commerce/schemas.js'
import { sameCurrency } from './_commerce/money.js'
import { money } from './_commerce/shared.js'
import { INVOICE_NEXT, canTransition } from './_commerce/states.js'
import type { Kit } from './_commerce/kit.js'

const Method = z.enum(['card', 'bank', 'cash'])
const RequestOut = z.object({
  id: z.string(),
  version: z.number().int(),
  invoiceId: z.string(),
  contactId: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.enum(['open', 'cancelled', 'paid']),
})
const PaymentOut = z.object({
  id: z.string(),
  version: z.number().int(),
  contactId: z.string(),
  paymentRequestId: z.string().nullable(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.enum(['succeeded', 'failed']),
  method: Method,
  cardLast4: z.string().nullable(),
  paidAt: z.string(),
})
const request = (p: PaymentRequest) => ({ id: p.id, version: p.version, invoiceId: p.invoiceId, contactId: p.contactId, amountCents: p.amountCents, currency: p.currency, status: p.status })
const payment = (p: Payment) => ({ id: p.id, version: p.version, contactId: p.contactId, paymentRequestId: p.paymentRequestId, amountCents: p.amountCents, currency: p.currency, status: p.status, method: p.method, cardLast4: p.cardLast4, paidAt: p.paidAt })

function succeeded(p: Payment): void {
  if (p.status !== 'succeeded') fail('invalid_state', 'The payment failed, so it cannot be used.', { entity: 'payment', id: p.id, status: p.status })
}
/** Settles the invoice when the balance reaches zero, or reopens it when the balance returns. */
function syncInvoiceStatus(k: Kit, invoiceId: string): string {
  const inv = k.r.invoices.getOrThrow(invoiceId)
  const { balanceCents } = invoiceBalance(k.r, inv)
  if (inv.status === 'open' && balanceCents === 0) return patch(k.r.invoices, inv.id, { status: 'paid' }).status
  if (inv.status === 'paid' && balanceCents > 0 && canTransition(INVOICE_NEXT, 'paid', 'open')) return patch(k.r.invoices, inv.id, { status: 'open' }).status
  return inv.status
}

export default defineModule({
  id: 'M29',
  name: 'Payments',
  description: 'Track payment attempts and invoice settlement.',
  actions: [
    commerceAction({
      id: 'M29.A01',
      name: 'Create payment request',
      description: 'Request payment for an open invoice. The amount defaults to the balance and cannot exceed it.',
      input: z.object({ invoiceId: Id, amountCents: PosCents.optional() }),
      output: RequestOut,
      effects: ['write'],
      run: (i, k) => {
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        if (inv.status !== 'open') fail('invalid_state', 'Only an open invoice can have a payment request.', { entity: 'invoice', status: inv.status })
        const { balanceCents } = invoiceBalance(k.r, inv)
        const amount = i.amountCents ?? balanceCents
        if (amount <= 0) fail('invalid_state', 'The invoice has no outstanding balance.', { entity: 'invoice', id: inv.id })
        if (amount > balanceCents) fail('amount_exceeds_balance', 'The amount is above the invoice balance.', { requested: amount, available: balanceCents })
        return request(k.r.paymentRequests.insert({ id: k.newId('pr'), invoiceId: inv.id, contactId: inv.contactId, amountCents: amount, currency: inv.currency, status: 'open' }))
      },
    }),
    commerceAction({
      id: 'M29.A02',
      name: 'Get payment request',
      description: 'Get a payment request with its invoice number and the payments made against it.',
      input: z.object({ paymentRequestId: Id }),
      output: RequestOut.extend({ invoiceNumber: z.string(), payments: z.array(z.object({ id: z.string(), status: z.string(), amountCents: z.number().int() })) }),
      effects: ['read'],
      run: (i, k) => {
        const pr = k.r.paymentRequests.getOrThrow(i.paymentRequestId)
        return {
          ...request(pr), invoiceNumber: k.r.invoices.getOrThrow(pr.invoiceId).number,
          payments: k.r.payments.list({ where: { paymentRequestId: pr.id }, orderBy: 'paidAt' }).map((p) => ({ id: p.id, status: p.status, amountCents: p.amountCents })),
        }
      },
    }),
    commerceAction({
      id: 'M29.A03',
      name: 'Cancel unpaid payment request',
      description: 'Cancel a payment request that is still open.',
      input: z.object({ paymentRequestId: Id, expectedVersion: ExpectedVersion }),
      output: RequestOut,
      effects: ['destructive'],
      run: (i, k) => {
        const pr = k.r.paymentRequests.getOrThrow(i.paymentRequestId)
        guard(pr, i.expectedVersion, 'payment_requests')
        if (pr.status !== 'open') fail('invalid_state', `A ${pr.status} payment request cannot be cancelled.`, { entity: 'payment_request', status: pr.status })
        return request(patch(k.r.paymentRequests, pr.id, { status: 'cancelled' }))
      },
    }),
    commerceAction({
      id: 'M29.A04',
      name: 'Record simulated payment',
      description: 'Record a simulated payment attempt as a local record. No money moves. The outcome is an explicit input.',
      input: z.object({
        contactId: Id, amountCents: PosCents, currency: Currency, method: Method, simulate: z.enum(['succeed', 'fail']),
        paymentRequestId: Id.optional(), idempotencyKey: z.string().min(1).max(64).optional(),
        failureCode: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/).optional(), failureMessage: Name.optional(), cardLast4: z.string().regex(/^\d{4}$/).optional(),
      }),
      output: PaymentOut.extend({ replayed: z.boolean() }),
      effects: ['write', 'external'],
      run: (i, k) => {
        if (i.idempotencyKey) {
          const prior = k.r.payments.find({ idempotencyKey: i.idempotencyKey })
          if (prior) {
            if (prior.contactId !== i.contactId || prior.amountCents !== i.amountCents || prior.currency !== i.currency) {
              fail('duplicate', 'The idempotency key was used for a different payment.', { paymentId: prior.id })
            }
            return { ...payment(prior), replayed: true }
          }
        }
        k.r.contacts.getOrThrow(i.contactId)
        if (i.simulate === 'fail' && !i.failureCode) fail('invalid_input', 'A failed payment needs a failureCode.', { path: 'failureCode' })
        if (i.simulate === 'succeed' && (i.failureCode || i.failureMessage)) fail('invalid_input', 'A successful payment has no failure details.', { path: 'failureCode' })
        if (i.cardLast4 && i.method !== 'card') fail('invalid_input', 'cardLast4 applies to card payments only.', { path: 'cardLast4' })
        let pr: PaymentRequest | undefined
        if (i.paymentRequestId) {
          pr = k.r.paymentRequests.getOrThrow(i.paymentRequestId)
          if (pr.status !== 'open') fail('invalid_state', `A ${pr.status} payment request cannot take a payment.`, { entity: 'payment_request', status: pr.status })
          if (pr.contactId !== i.contactId) fail('invalid_state', 'The payment request belongs to another contact.', { entity: 'payment_request', id: pr.id })
          sameCurrency(pr.currency, i.currency, 'payment request')
          if (i.amountCents > pr.amountCents) fail('amount_exceeds_balance', 'The amount is above the requested amount.', { requested: i.amountCents, available: pr.amountCents })
        }
        const ok = i.simulate === 'succeed'
        const row = k.r.payments.insert({
          id: k.newId('pay'), contactId: i.contactId, paymentRequestId: pr?.id ?? null, amountCents: i.amountCents, currency: i.currency, status: ok ? 'succeeded' : 'failed',
          failureCode: ok ? null : (i.failureCode ?? null), failureMessage: ok ? null : (i.failureMessage ?? null), method: i.method, cardLast4: i.cardLast4 ?? null,
          idempotencyKey: i.idempotencyKey ?? null, paidAt: k.nowIso,
        })
        if (ok && pr) patch(k.r.paymentRequests, pr.id, { status: 'paid' })
        return { ...payment(row), replayed: false }
      },
    }),
    commerceAction({
      id: 'M29.A05',
      name: 'Get payment details',
      description: 'Get a payment with allocations, unallocated remainder and refund totals.',
      input: z.object({ paymentId: Id }),
      output: PaymentOut.extend({
        allocatedCents: z.number().int(), remainderCents: z.number().int(), refundedCents: z.number().int(), refundableCents: z.number().int(),
        allocations: z.array(z.object({ id: z.string(), invoiceId: z.string(), amountCents: z.number().int() })),
      }),
      effects: ['read'],
      run: (i, k) => {
        const p = k.r.payments.getOrThrow(i.paymentId)
        const rem = paymentRemainder(k.r, p)
        const ref = refundableBalance(k.r, p)
        return {
          ...payment(p), allocatedCents: rem.allocatedCents, remainderCents: p.status === 'succeeded' ? rem.remainderCents : 0, refundedCents: ref.executedCents, refundableCents: ref.balanceCents,
          allocations: k.r.paymentAllocations.list({ where: { paymentId: p.id, removedAt: null }, orderBy: 'createdAt' }).map((a) => ({ id: a.id, invoiceId: a.invoiceId, amountCents: a.amountCents })),
        }
      },
    }),
    commerceAction({
      id: 'M29.A06',
      name: 'Search payments',
      description: 'Search payments by contact, status and method.',
      input: z.object({ contactId: Id.optional(), status: z.enum(['succeeded', 'failed']).optional(), method: Method.optional(), ...PageIn }),
      output: pageOut(PaymentOut),
      effects: ['read'],
      run: (i, k) => {
        const where = { ...(i.contactId && { contactId: i.contactId }), ...(i.status && { status: i.status }), ...(i.method && { method: i.method }) }
        const page = paginate(k.r.payments.list({ where, orderBy: 'paidAt' }), i)
        return { items: page.items.map(payment), total: page.total }
      },
    }),
    commerceAction({
      id: 'M29.A07',
      name: 'Allocate payment to invoice',
      description: 'Apply part of a succeeded payment to an open invoice. It cannot exceed the payment remainder or the invoice balance.',
      input: z.object({ paymentId: Id, invoiceId: Id, amountCents: PosCents }),
      output: z.object({ allocationId: z.string(), paymentId: z.string(), invoiceId: z.string(), invoiceStatus: z.string(), invoiceBalanceCents: z.number().int(), paymentRemainderCents: z.number().int() }),
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.payments.getOrThrow(i.paymentId)
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        succeeded(p)
        if (inv.status !== 'open') fail('invalid_state', 'Payments can be allocated to an open invoice only.', { entity: 'invoice', status: inv.status })
        sameCurrency(inv.currency, p.currency, 'invoice')
        const rem = paymentRemainder(k.r, p).remainderCents
        if (i.amountCents > rem) fail('allocation_exceeds_payment', 'The amount is above the unallocated part of the payment.', { requested: i.amountCents, available: rem })
        const bal = invoiceBalance(k.r, inv).balanceCents
        if (i.amountCents > bal) fail('allocation_exceeds_invoice', 'The amount is above the invoice balance.', { requested: i.amountCents, available: bal })
        const a = k.r.paymentAllocations.insert({ id: k.newId('alloc'), paymentId: p.id, invoiceId: inv.id, amountCents: i.amountCents, removedAt: null })
        const status = syncInvoiceStatus(k, inv.id)
        return {
          allocationId: a.id, paymentId: p.id, invoiceId: inv.id, invoiceStatus: status,
          invoiceBalanceCents: invoiceBalance(k.r, k.r.invoices.getOrThrow(inv.id)).balanceCents, paymentRemainderCents: paymentRemainder(k.r, p).remainderCents,
        }
      },
    }),
    commerceAction({
      id: 'M29.A08',
      name: 'Remove payment allocation',
      description: 'Remove an allocation. A paid invoice with a balance again reopens.',
      input: z.object({ allocationId: Id, expectedVersion: ExpectedVersion }),
      output: z.object({ allocationId: z.string(), removedAt: z.string(), invoiceId: z.string(), invoiceStatus: z.string(), invoiceBalanceCents: z.number().int() }),
      effects: ['destructive'],
      run: (i, k) => {
        const a = k.r.paymentAllocations.getOrThrow(i.allocationId)
        guard(a, i.expectedVersion, 'payment_allocations')
        if (a.removedAt) fail('invalid_state', 'The allocation was already removed.', { entity: 'payment_allocation', id: a.id })
        patch(k.r.paymentAllocations, a.id, { removedAt: k.nowIso })
        const status = syncInvoiceStatus(k, a.invoiceId)
        return { allocationId: a.id, removedAt: k.nowIso, invoiceId: a.invoiceId, invoiceStatus: status, invoiceBalanceCents: invoiceBalance(k.r, k.r.invoices.getOrThrow(a.invoiceId)).balanceCents }
      },
    }),
    commerceAction({
      id: 'M29.A09',
      name: 'Generate payment receipt',
      description: 'Create the receipt document for a succeeded payment. A repeat call returns the same receipt.',
      input: z.object({ paymentId: Id }),
      output: z.object({ receiptId: z.string(), number: z.string(), paymentId: z.string(), body: z.string(), created: z.boolean() }),
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.payments.getOrThrow(i.paymentId)
        succeeded(p)
        const existing = k.r.receipts.find({ paymentId: p.id })
        if (existing) return { receiptId: existing.id, number: existing.number, paymentId: p.id, body: existing.body, created: false }
        const c = k.r.contacts.getOrThrow(p.contactId)
        const number = `RCPT-${String(k.r.receipts.count() + 1).padStart(4, '0')}`
        const how = p.method === 'card' && p.cardLast4 ? `by card ending ${p.cardLast4}` : `by ${p.method}`
        const row = k.r.receipts.insert({ id: k.newId('rcpt'), paymentId: p.id, number, body: `Receipt ${number}: ${money(p.amountCents, p.currency)} received from ${c.firstName} ${c.lastName} ${how}.` })
        return { receiptId: row.id, number: row.number, paymentId: p.id, body: row.body, created: true }
      },
    }),
    commerceAction({
      id: 'M29.A10',
      name: 'Get payment failure details',
      description: 'Get the failure code and message of a failed payment.',
      input: z.object({ paymentId: Id }),
      output: z.object({ paymentId: z.string(), failureCode: z.string(), failureMessage: z.string().nullable(), method: Method, cardLast4: z.string().nullable(), attemptedAt: z.string(), paymentRequestId: z.string().nullable(), laterSuccessId: z.string().nullable() }),
      effects: ['read'],
      run: (i, k) => {
        const p = k.r.payments.getOrThrow(i.paymentId)
        if (p.status !== 'failed' || !p.failureCode) fail('invalid_state', 'The payment did not fail.', { entity: 'payment', id: p.id, status: p.status })
        const later = p.paymentRequestId ? k.r.payments.list({ where: { paymentRequestId: p.paymentRequestId, status: 'succeeded' } })[0] : undefined
        return { paymentId: p.id, failureCode: p.failureCode, failureMessage: p.failureMessage, method: p.method, cardLast4: p.cardLast4, attemptedAt: p.paidAt, paymentRequestId: p.paymentRequestId, laterSuccessId: later?.id ?? null }
      },
    }),
  ],
})
