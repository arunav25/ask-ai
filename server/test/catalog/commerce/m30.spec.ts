import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

describe('M30 subscriptions', () => {
  it('M30.A01 starts a trial for a trial price and an active period otherwise', async () => {
    const h = commerceHarness()
    const trial = await h.ok('M30.A01', { contactId: 'contact-sarah-okafor', priceId: 'cm-price-support-yearly', quantity: 2 })
    expect(trial).toMatchObject({ status: 'trialing', trialEndsAt: '2026-01-19', currentPeriodEnd: '2026-01-19', quantity: 2 })
    const plain = await h.ok('M30.A01', { contactId: 'contact-sarah-okafor', priceId: 'cm-price-support-monthly' })
    expect(h.r.subscriptions.getOrThrow(plain.id)).toMatchObject({ status: 'active', currentPeriodEnd: '2026-02-05', trialEndsAt: null })
  })
  it('M30.A01 rejects one-time prices, unusable coupons and bad quantities', async () => {
    const h = commerceHarness()
    await h.reason('M30.A01', { contactId: 'contact-sarah-okafor', priceId: 'cm-price-widget' }, 'not_recurring')
    await h.reason('M30.A01', { contactId: 'contact-sarah-okafor', priceId: 'cm-price-support-monthly', couponId: 'cm-coupon-expired' }, 'coupon_invalid')
    await h.invalid('M30.A01', { contactId: 'contact-sarah-okafor', priceId: 'cm-price-support-monthly', quantity: 0 }, 'quantity')
    await h.reason('M30.A01', { contactId: 'ghost', priceId: 'cm-price-support-monthly' }, 'not_found')
  })

  it('M30.A02 returns price and contact details', async () => {
    expect(await commerceHarness().ok('M30.A02', { subscriptionId: 'cm-sub-active' })).toMatchObject({ contactName: 'Sarah Chen', priceLabel: 'Monthly', unitCents: 4900, interval: 'month', quantity: 3 })
  })
  it('M30.A02 rejects a missing id and an unknown subscription', async () => {
    const h = commerceHarness()
    await h.invalid('M30.A02', {}, 'subscriptionId')
    await h.reason('M30.A02', { subscriptionId: 'ghost' }, 'not_found')
  })

  it('M30.A03 filters and an empty result is not an error', async () => {
    const h = commerceHarness()
    expect((await h.ok('M30.A03', { status: 'paused' })).items.map((s: { id: string }) => s.id)).toEqual(['cm-sub-paused'])
    expect((await h.ok('M30.A03', { priceId: 'cm-price-support-monthly' })).total).toBe(3)
    expect(await h.ok('M30.A03', { contactId: 'contact-sarah-chen', status: 'paused' })).toEqual({ items: [], total: 0 })
  })
  it('M30.A03 rejects an unknown status', async () => {
    await commerceHarness().invalid('M30.A03', { status: 'frozen' }, 'status')
  })

  it('M30.A04 changes the plan', async () => {
    const h = commerceHarness()
    await h.ok('M30.A04', { subscriptionId: 'cm-sub-active', priceId: 'cm-price-support-yearly' })
    expect(h.r.subscriptions.getOrThrow('cm-sub-active').priceId).toBe('cm-price-support-yearly')
  })
  it('M30.A04 rejects the same plan, one-time prices and cancelled subscriptions', async () => {
    const h = commerceHarness()
    await h.reason('M30.A04', { subscriptionId: 'cm-sub-active', priceId: 'cm-price-support-monthly' }, 'invalid_state')
    await h.reason('M30.A04', { subscriptionId: 'cm-sub-active', priceId: 'cm-price-widget' }, 'not_recurring')
    await h.reason('M30.A04', { subscriptionId: 'cm-sub-cancelled', priceId: 'cm-price-support-yearly' }, 'invalid_state')
    await h.invalid('M30.A04', { subscriptionId: 'cm-sub-active' }, 'priceId')
  })

  it('M30.A05 updates the quantity', async () => {
    const h = commerceHarness()
    await h.ok('M30.A05', { subscriptionId: 'cm-sub-active', quantity: 5 })
    expect(h.r.subscriptions.getOrThrow('cm-sub-active').quantity).toBe(5)
  })
  it('M30.A05 rejects zero, and cancelled subscriptions', async () => {
    const h = commerceHarness()
    await h.invalid('M30.A05', { subscriptionId: 'cm-sub-active', quantity: 0 }, 'quantity')
    await h.reason('M30.A05', { subscriptionId: 'cm-sub-cancelled', quantity: 2 }, 'invalid_state')
  })

  it('M30.A06 moves the trial end and the period end together', async () => {
    const h = commerceHarness()
    await h.ok('M30.A06', { subscriptionId: 'cm-sub-trialing', trialEndsAt: '2026-01-30' })
    expect(h.r.subscriptions.getOrThrow('cm-sub-trialing')).toMatchObject({ trialEndsAt: '2026-01-30', currentPeriodEnd: '2026-01-30' })
  })
  it('M30.A06 rejects past dates and subscriptions that are not trialing', async () => {
    const h = commerceHarness()
    await h.reason('M30.A06', { subscriptionId: 'cm-sub-trialing', trialEndsAt: '2026-01-01' }, 'invalid_input')
    await h.reason('M30.A06', { subscriptionId: 'cm-sub-active', trialEndsAt: '2026-01-30' }, 'invalid_state')
    await h.invalid('M30.A06', { subscriptionId: 'cm-sub-trialing', trialEndsAt: 'soon' }, 'trialEndsAt')
  })

  it('M30.A07 pauses an active subscription', async () => {
    const h = commerceHarness()
    await h.ok('M30.A07', { subscriptionId: 'cm-sub-active' })
    expect(h.r.subscriptions.getOrThrow('cm-sub-active')).toMatchObject({ status: 'paused', pausedAt: '2026-01-05T09:00:00.000Z' })
  })
  it('M30.A07 rejects paused and cancelled subscriptions', async () => {
    const h = commerceHarness()
    await h.reason('M30.A07', { subscriptionId: 'cm-sub-paused' }, 'invalid_state')
    await h.reason('M30.A07', { subscriptionId: 'cm-sub-cancelled' }, 'invalid_state')
    await h.invalid('M30.A07', {}, 'subscriptionId')
  })

  it('M30.A08 resumes a paused subscription with a fresh period', async () => {
    const h = commerceHarness()
    await h.ok('M30.A08', { subscriptionId: 'cm-sub-paused' })
    expect(h.r.subscriptions.getOrThrow('cm-sub-paused')).toMatchObject({ status: 'active', pausedAt: null, currentPeriodEnd: '2026-02-05' })
  })
  it('M30.A08 rejects subscriptions that are not paused', async () => {
    const h = commerceHarness()
    await h.reason('M30.A08', { subscriptionId: 'cm-sub-active' }, 'invalid_state')
    await h.reason('M30.A08', { subscriptionId: 'cm-sub-cancelled' }, 'invalid_state')
    await h.invalid('M30.A08', { subscriptionId: 1 }, 'subscriptionId')
  })

  it('M30.A09 cancels a subscription for good', async () => {
    const h = commerceHarness()
    await h.ok('M30.A09', { subscriptionId: 'cm-sub-active' })
    expect(h.r.subscriptions.getOrThrow('cm-sub-active')).toMatchObject({ status: 'cancelled', cancelledAt: '2026-01-05T09:00:00.000Z' })
    await h.reason('M30.A09', { subscriptionId: 'cm-sub-active' }, 'invalid_state')
    await h.reason('M30.A08', { subscriptionId: 'cm-sub-active' }, 'invalid_state')
  })
  it('M30.A09 rejects unknown and malformed ids', async () => {
    const h = commerceHarness()
    await h.reason('M30.A09', { subscriptionId: 'ghost' }, 'not_found')
    await h.invalid('M30.A09', { subscriptionId: '' }, 'subscriptionId')
  })

  it('M30.A10 previews the next invoice with coupon and tax and writes nothing', async () => {
    const h = commerceHarness()
    const before = h.hash()
    const out = await h.ok('M30.A10', { subscriptionId: 'cm-sub-active' })
    expect(out).toMatchObject({ billable: true, subtotalCents: 14700, discountCents: 1470, taxCents: 959, totalCents: 14189, invoiceDate: '2026-02-01', nextPeriodEnd: '2026-03-01' })
    expect(h.hash()).toBe(before)
  })
  it('M30.A10 marks paused and cancelled subscriptions as not billable, and rejects bad ids', async () => {
    const h = commerceHarness()
    expect(await h.ok('M30.A10', { subscriptionId: 'cm-sub-paused' })).toMatchObject({ billable: false, reason: 'paused', totalCents: 0 })
    expect(await h.ok('M30.A10', { subscriptionId: 'cm-sub-cancelled' })).toMatchObject({ billable: false, reason: 'cancelled' })
    expect(await h.ok('M30.A10', { subscriptionId: 'cm-sub-trialing' })).toMatchObject({ billable: true, inTrial: true })
    await h.reason('M30.A10', { subscriptionId: 'ghost' }, 'not_found')
    await h.invalid('M30.A10', {}, 'subscriptionId')
  })
})
