import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

describe('M33 refunds', () => {
  it('M33.A01 creates a requested refund within the balance', async () => {
    const h = commerceHarness()
    const out = await h.ok('M33.A01', { paymentId: 'cm-pay-ok', amountCents: 3000, reason: 'Defective' })
    expect(h.r.refunds.getOrThrow(out.id)).toMatchObject({ status: 'requested', amountCents: 3000, executedAt: null, approvedBy: null })
    expect((await h.ok('M33.A06', { paymentId: 'cm-pay-ok' })).balanceCents).toBe(0)
  })
  it('M33.A01 cannot exceed the payment, alone or across refunds', async () => {
    const h = commerceHarness()
    await h.reason('M33.A01', { paymentId: 'cm-pay-ok', amountCents: 3001, reason: 'Too much' }, 'amount_exceeds_balance')
    await h.reason('M33.A01', { paymentId: 'cm-pay-partial', amountCents: 18501, reason: 'Cumulative' }, 'amount_exceeds_balance')
    await h.ok('M33.A01', { paymentId: 'cm-pay-partial', amountCents: 18500, reason: 'Exactly the rest' })
    await h.reason('M33.A01', { paymentId: 'cm-pay-partial', amountCents: 1, reason: 'One more' }, 'amount_exceeds_balance')
    await h.reason('M33.A01', { paymentId: 'cm-pay-refunded', amountCents: 1, reason: 'Fully refunded' }, 'amount_exceeds_balance')
    await h.reason('M33.A01', { paymentId: 'cm-pay-failed', amountCents: 1, reason: 'Never paid' }, 'invalid_state')
    await h.invalid('M33.A01', { paymentId: 'cm-pay-ok', amountCents: 100, reason: '' }, 'reason')
    await h.invalid('M33.A01', { paymentId: 'cm-pay-ok', amountCents: 0, reason: 'x' }, 'amountCents')
    await h.reason('M33.A01', { paymentId: 'ghost', amountCents: 1, reason: 'x' }, 'not_found')
  })

  it('M33.A02 returns a refund request', async () => {
    expect(await commerceHarness().ok('M33.A02', { refundId: 'cm-refund-approved' })).toMatchObject({ status: 'approved', amountCents: 500, approvedBy: 'u-rep-ana', paymentId: 'cm-pay-partial' })
  })
  it('M33.A02 rejects a missing id and an unknown refund', async () => {
    const h = commerceHarness()
    await h.invalid('M33.A02', {}, 'refundId')
    await h.reason('M33.A02', { refundId: 'ghost' }, 'not_found')
  })

  it('M33.A03 filters refunds and an empty result is not an error', async () => {
    const h = commerceHarness()
    expect((await h.ok('M33.A03', { paymentId: 'cm-pay-partial' })).total).toBe(3)
    expect((await h.ok('M33.A03', { status: 'executed' })).items.map((r: { id: string }) => r.id).sort()).toEqual(['cm-refund-executed', 'cm-refund-full'])
    expect(await h.ok('M33.A03', { paymentId: 'cm-pay-failed' })).toEqual({ items: [], total: 0 })
  })
  it('M33.A03 rejects an unknown status', async () => {
    await commerceHarness().invalid('M33.A03', { status: 'maybe' }, 'status')
  })

  it('M33.A04 changes the reason of an open refund', async () => {
    const h = commerceHarness()
    await h.ok('M33.A04', { refundId: 'cm-refund-requested', reason: 'Customer asked' })
    expect(h.r.refunds.getOrThrow('cm-refund-requested').reason).toBe('Customer asked')
  })
  it('M33.A04 rejects empty reasons and closed refunds', async () => {
    const h = commerceHarness()
    await h.invalid('M33.A04', { refundId: 'cm-refund-requested', reason: '' }, 'reason')
    await h.reason('M33.A04', { refundId: 'cm-refund-executed', reason: 'x' }, 'invalid_state')
  })

  it('M33.A05 changes the amount within the balance and excludes itself from the check', async () => {
    const h = commerceHarness()
    await h.ok('M33.A05', { refundId: 'cm-refund-requested', amountCents: 19500 })
    expect(h.r.refunds.getOrThrow('cm-refund-requested').amountCents).toBe(19500)
  })
  it('M33.A05 cannot exceed the refundable balance, and rejects closed refunds', async () => {
    const h = commerceHarness()
    await h.reason('M33.A05', { refundId: 'cm-refund-requested', amountCents: 19501 }, 'amount_exceeds_balance')
    await h.reason('M33.A05', { refundId: 'cm-refund-rejected', amountCents: 1 }, 'invalid_state')
    await h.invalid('M33.A05', { refundId: 'cm-refund-requested', amountCents: -1 }, 'amountCents')
  })

  it('M33.A06 reports balances and ignores rejected refunds', async () => {
    const h = commerceHarness()
    expect(await h.ok('M33.A06', { paymentId: 'cm-pay-ok' })).toMatchObject({ amountCents: 5000, committedCents: 2000, executedCents: 2000, balanceCents: 3000 })
    expect(await h.ok('M33.A06', { paymentId: 'cm-pay-partial' })).toMatchObject({ committedCents: 1500, executedCents: 0, balanceCents: 18500 })
    expect((await h.ok('M33.A06', { paymentId: 'cm-pay-refunded' })).balanceCents).toBe(0)
    expect(await h.ok('M33.A06', { paymentId: 'cm-pay-failed' })).toMatchObject({ paymentStatus: 'failed', balanceCents: 0 })
  })
  it('M33.A06 rejects a missing id and an unknown payment', async () => {
    const h = commerceHarness()
    await h.invalid('M33.A06', {}, 'paymentId')
    await h.reason('M33.A06', { paymentId: 'ghost' }, 'not_found')
  })

  it('M33.A07 approves a requested refund', async () => {
    const h = commerceHarness()
    await h.ok('M33.A07', { refundId: 'cm-refund-requested' })
    expect(h.r.refunds.getOrThrow('cm-refund-requested').status).toBe('approved')
  })
  it('M33.A07 rejects refunds that are not requested', async () => {
    const h = commerceHarness()
    await h.reason('M33.A07', { refundId: 'cm-refund-approved' }, 'invalid_state')
    await h.reason('M33.A07', { refundId: 'cm-refund-rejected' }, 'invalid_state')
    await h.invalid('M33.A07', { refundId: 5 }, 'refundId')
  })

  it('M33.A08 marks a refund rejected and frees its share of the payment', async () => {
    const h = commerceHarness()
    await h.ok('M33.A08', { refundId: 'cm-refund-requested' })
    expect(h.r.refunds.getOrThrow('cm-refund-requested').status).toBe('rejected')
    expect((await h.ok('M33.A06', { paymentId: 'cm-pay-partial' })).balanceCents).toBe(19500)
  })
  it('M33.A08 rejects executed or already rejected refunds', async () => {
    const h = commerceHarness()
    await h.reason('M33.A08', { refundId: 'cm-refund-executed' }, 'invalid_state')
    await h.reason('M33.A08', { refundId: 'cm-refund-rejected' }, 'invalid_state')
    await h.invalid('M33.A08', {}, 'refundId')
  })

  it('M33.A09 executes an approved refund once, as a local record only', async () => {
    const h = commerceHarness()
    const first = await h.ok('M33.A09', { refundId: 'cm-refund-approved' })
    expect(first).toMatchObject({ status: 'executed', replayed: false, amountCents: 500 })
    expect(h.r.refunds.getOrThrow('cm-refund-approved')).toMatchObject({ status: 'executed', executedAt: '2026-01-05T09:00:00.000Z' })
    const after = h.hash()
    expect(await h.ok('M33.A09', { refundId: 'cm-refund-approved' })).toMatchObject({ replayed: true, version: first.version })
    expect(h.hash()).toBe(after)
  })
  it('M33.A09 needs approval and re-checks the balance at execute time', async () => {
    const h = commerceHarness()
    await h.reason('M33.A09', { refundId: 'cm-refund-requested' }, 'not_approved')
    await h.reason('M33.A09', { refundId: 'cm-refund-rejected' }, 'not_approved')
    // A refund slipped in by another path pushes the total over the payment.
    h.r.refunds.insert({ paymentId: 'cm-pay-partial', amountCents: 19000, status: 'requested', reason: 'Injected', approvedBy: null, executedAt: null })
    await h.reason('M33.A09', { refundId: 'cm-refund-approved' }, 'amount_exceeds_balance')
    await h.invalid('M33.A09', { refundId: '' }, 'refundId')
  })

  it('M33.A10 reports execution status and whether it can still run', async () => {
    const h = commerceHarness()
    expect(await h.ok('M33.A10', { refundId: 'cm-refund-executed' })).toMatchObject({ executed: true, canExecute: false, status: 'executed' })
    expect(await h.ok('M33.A10', { refundId: 'cm-refund-approved' })).toMatchObject({ executed: false, canExecute: true, refundableBalanceCents: 19000 })
    expect(await h.ok('M33.A10', { refundId: 'cm-refund-requested' })).toMatchObject({ canExecute: false })
  })
  it('M33.A10 rejects a missing id and an unknown refund', async () => {
    const h = commerceHarness()
    await h.invalid('M33.A10', {}, 'refundId')
    await h.reason('M33.A10', { refundId: 'ghost' }, 'not_found')
  })
})
