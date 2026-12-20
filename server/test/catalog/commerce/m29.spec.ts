import { describe, expect, it } from 'vitest'
import { commerceHarness, type Harness } from './_harness.js'

const pay = (h: Harness, over: Record<string, unknown> = {}) =>
  h.ok('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 3000, currency: 'USD', method: 'bank', simulate: 'succeed', ...over })

describe('M29 payments', () => {
  it('M29.A01 creates a request for the invoice balance by default', async () => {
    const h = commerceHarness()
    const out = await h.ok('M29.A01', { invoiceId: 'cm-inv-open' })
    expect(h.r.paymentRequests.getOrThrow(out.id)).toMatchObject({ amountCents: 5000, status: 'open', contactId: 'contact-sarah-okafor', currency: 'USD' })
    expect((await h.ok('M29.A01', { invoiceId: 'cm-inv-overdue', amountCents: 100 })).amountCents).toBe(100)
  })
  it('M29.A01 rejects amounts over the balance, non-open invoices and bad amounts', async () => {
    const h = commerceHarness()
    await h.reason('M29.A01', { invoiceId: 'cm-inv-open', amountCents: 5001 }, 'amount_exceeds_balance')
    await h.reason('M29.A01', { invoiceId: 'cm-inv-draft' }, 'invalid_state')
    await h.invalid('M29.A01', { invoiceId: 'cm-inv-open', amountCents: 0 }, 'amountCents')
  })

  it('M29.A02 returns the request with invoice number and payments', async () => {
    const out = await commerceHarness().ok('M29.A02', { paymentRequestId: 'cm-pr-open' })
    expect(out).toMatchObject({ invoiceNumber: 'INV-1002', status: 'open' })
    expect(out.payments).toEqual([{ id: 'cm-pay-failed', status: 'failed', amountCents: 5000 }])
  })
  it('M29.A02 rejects a missing id and an unknown request', async () => {
    const h = commerceHarness()
    await h.invalid('M29.A02', {}, 'paymentRequestId')
    await h.reason('M29.A02', { paymentRequestId: 'ghost' }, 'not_found')
  })

  it('M29.A03 cancels an open request', async () => {
    const h = commerceHarness()
    await h.ok('M29.A03', { paymentRequestId: 'cm-pr-open' })
    expect(h.r.paymentRequests.getOrThrow('cm-pr-open').status).toBe('cancelled')
  })
  it('M29.A03 rejects a request that is not open', async () => {
    const h = commerceHarness()
    await h.reason('M29.A03', { paymentRequestId: 'cm-pr-cancelled' }, 'invalid_state')
    await h.invalid('M29.A03', { paymentRequestId: '' }, 'paymentRequestId')
  })

  it('M29.A04 records a successful simulated payment and settles the request', async () => {
    const h = commerceHarness()
    const out = await pay(h, { amountCents: 5000, method: 'card', cardLast4: '4242', paymentRequestId: 'cm-pr-open' })
    expect(out).toMatchObject({ status: 'succeeded', replayed: false, cardLast4: '4242' })
    expect(h.r.payments.getOrThrow(out.id)).toMatchObject({ amountCents: 5000, failureCode: null })
    expect(h.r.paymentRequests.getOrThrow('cm-pr-open').status).toBe('paid')
  })
  it('M29.A04 records a simulated failure, replays idempotent calls and rejects bad input', async () => {
    const h = commerceHarness()
    const failed = await pay(h, { simulate: 'fail', failureCode: 'insufficient_funds', failureMessage: 'Simulated.' })
    expect(h.r.payments.getOrThrow(failed.id)).toMatchObject({ status: 'failed', failureCode: 'insufficient_funds' })
    const first = await pay(h, { idempotencyKey: 'k-1' })
    const again = await pay(h, { idempotencyKey: 'k-1' })
    expect(again).toMatchObject({ id: first.id, replayed: true })
    expect(h.r.payments.count({ idempotencyKey: 'k-1' })).toBe(1)
    await h.reason('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 999, currency: 'USD', method: 'bank', simulate: 'succeed', idempotencyKey: 'k-1' }, 'duplicate')
    await h.reason('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 5, currency: 'USD', method: 'bank', simulate: 'fail' }, 'invalid_input')
    await h.reason('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 5, currency: 'USD', method: 'bank', simulate: 'succeed', cardLast4: '1111' }, 'invalid_input')
    await h.invalid('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 5, currency: 'USD', method: 'crypto', simulate: 'succeed' }, 'method')
    await h.invalid('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 5, currency: 'USD', method: 'card', simulate: 'succeed', cardLast4: 'abcd' }, 'cardLast4')
    await h.reason('M29.A04', { contactId: 'contact-unique-omar', amountCents: 5, currency: 'USD', method: 'bank', simulate: 'succeed', paymentRequestId: 'cm-pr-open' }, 'invalid_state')
    await h.reason('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 5001, currency: 'USD', method: 'bank', simulate: 'succeed', paymentRequestId: 'cm-pr-open' }, 'amount_exceeds_balance')
    await h.reason('M29.A04', { contactId: 'ghost', amountCents: 5, currency: 'USD', method: 'bank', simulate: 'succeed' }, 'not_found')
  })

  it('M29.A05 returns allocations, remainder and refund totals', async () => {
    const out = await commerceHarness().ok('M29.A05', { paymentId: 'cm-pay-ok' })
    expect(out).toMatchObject({ allocatedCents: 5000, remainderCents: 0, refundedCents: 2000, refundableCents: 3000 })
    expect(out.allocations).toEqual([{ id: 'cm-alloc-paid', invoiceId: 'cm-inv-paid', amountCents: 5000 }])
  })
  it('M29.A05 rejects a missing id and an unknown payment', async () => {
    const h = commerceHarness()
    await h.invalid('M29.A05', {}, 'paymentId')
    await h.reason('M29.A05', { paymentId: 'ghost' }, 'not_found')
  })

  it('M29.A06 filters payments and returns an empty list for no match', async () => {
    const h = commerceHarness()
    expect((await h.ok('M29.A06', { contactId: 'contact-sarah-okafor' })).items.map((p: { id: string }) => p.id).sort()).toEqual(['cm-pay-failed', 'cm-pay-ok'])
    expect((await h.ok('M29.A06', { status: 'failed' })).total).toBe(1)
    expect(await h.ok('M29.A06', { contactId: 'contact-unique-omar', method: 'card' })).toEqual({ items: [], total: 0 })
  })
  it('M29.A06 rejects unknown methods', async () => {
    await commerceHarness().invalid('M29.A06', { method: 'barter' }, 'method')
  })

  it('M29.A07 allocates across two payments until the invoice is paid', async () => {
    const h = commerceHarness()
    const p1 = await pay(h, { amountCents: 3000 })
    const p2 = await pay(h, { amountCents: 2000 })
    const a1 = await h.ok('M29.A07', { paymentId: p1.id, invoiceId: 'cm-inv-open', amountCents: 3000 })
    expect(a1).toMatchObject({ invoiceStatus: 'open', invoiceBalanceCents: 2000, paymentRemainderCents: 0 })
    const a2 = await h.ok('M29.A07', { paymentId: p2.id, invoiceId: 'cm-inv-open', amountCents: 2000 })
    expect(a2).toMatchObject({ invoiceStatus: 'paid', invoiceBalanceCents: 0 })
    expect(h.r.invoices.getOrThrow('cm-inv-open').status).toBe('paid')
    expect(h.r.paymentAllocations.getOrThrow(a2.allocationId)).toMatchObject({ amountCents: 2000, removedAt: null })
  })
  it('M29.A07 cannot exceed the payment remainder or the invoice balance', async () => {
    const h = commerceHarness()
    const big = await pay(h, { amountCents: 9000 })
    await h.reason('M29.A07', { paymentId: big.id, invoiceId: 'cm-inv-open', amountCents: 5001 }, 'allocation_exceeds_invoice')
    await h.reason('M29.A07', { paymentId: 'cm-pay-partial', invoiceId: 'cm-inv-open', amountCents: 1 }, 'allocation_exceeds_payment')
    await h.reason('M29.A07', { paymentId: 'cm-pay-failed', invoiceId: 'cm-inv-open', amountCents: 1 }, 'invalid_state')
    await h.reason('M29.A07', { paymentId: big.id, invoiceId: 'cm-inv-draft', amountCents: 1 }, 'invalid_state')
    const eur = await pay(h, { currency: 'EUR' })
    await h.reason('M29.A07', { paymentId: eur.id, invoiceId: 'cm-inv-open', amountCents: 1 }, 'currency_mismatch')
    await h.invalid('M29.A07', { paymentId: big.id, invoiceId: 'cm-inv-open', amountCents: 0 }, 'amountCents')
  })

  it('M29.A08 removes an allocation and reopens a paid invoice', async () => {
    const h = commerceHarness()
    const out = await h.ok('M29.A08', { allocationId: 'cm-alloc-paid' })
    expect(out).toMatchObject({ invoiceStatus: 'open', invoiceBalanceCents: 5000 })
    expect(h.r.paymentAllocations.getOrThrow('cm-alloc-paid').removedAt).not.toBeNull()
    expect(h.r.invoices.getOrThrow('cm-inv-paid').status).toBe('open')
    expect((await h.ok('M29.A05', { paymentId: 'cm-pay-ok' })).remainderCents).toBe(5000)
  })
  it('M29.A08 rejects a second removal and unknown allocations', async () => {
    const h = commerceHarness()
    await h.ok('M29.A08', { allocationId: 'cm-alloc-overdue' })
    await h.reason('M29.A08', { allocationId: 'cm-alloc-overdue' }, 'invalid_state')
    await h.reason('M29.A08', { allocationId: 'ghost' }, 'not_found')
    await h.invalid('M29.A08', {}, 'allocationId')
  })

  it('M29.A09 creates a receipt once and returns it again', async () => {
    const h = commerceHarness()
    const first = await h.ok('M29.A09', { paymentId: 'cm-pay-partial' })
    expect(first).toMatchObject({ created: true, number: 'RCPT-0002' })
    expect(first.body).toContain('200.00 USD')
    expect(h.r.receipts.find({ paymentId: 'cm-pay-partial' })?.id).toBe(first.receiptId)
    expect(await h.ok('M29.A09', { paymentId: 'cm-pay-partial' })).toMatchObject({ created: false, receiptId: first.receiptId })
    expect(await h.ok('M29.A09', { paymentId: 'cm-pay-ok' })).toMatchObject({ created: false, number: 'RCPT-0001' })
  })
  it('M29.A09 rejects failed payments and unknown ids', async () => {
    const h = commerceHarness()
    await h.reason('M29.A09', { paymentId: 'cm-pay-failed' }, 'invalid_state')
    await h.reason('M29.A09', { paymentId: 'ghost' }, 'not_found')
    await h.invalid('M29.A09', {}, 'paymentId')
  })

  it('M29.A10 returns the failure code and message', async () => {
    const out = await commerceHarness().ok('M29.A10', { paymentId: 'cm-pay-failed' })
    expect(out).toMatchObject({ failureCode: 'card_declined', failureMessage: 'The card was declined (simulated).', cardLast4: '0002', paymentRequestId: 'cm-pr-open', laterSuccessId: null })
  })
  it('M29.A10 rejects payments that did not fail', async () => {
    const h = commerceHarness()
    await h.reason('M29.A10', { paymentId: 'cm-pay-ok' }, 'invalid_state')
    await h.invalid('M29.A10', { paymentId: null }, 'paymentId')
  })
})
