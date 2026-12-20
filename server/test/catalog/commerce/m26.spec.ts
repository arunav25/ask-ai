import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

describe('M26 prices', () => {
  it('M26.A01 creates a recurring price and keeps one default', async () => {
    const h = commerceHarness()
    const out = await h.ok('M26.A01', { productId: 'cm-prod-support', label: 'Weekly', currency: 'USD', amountCents: 1200, interval: 'month', trialDays: 3 })
    expect(h.r.prices.getOrThrow(out.id)).toMatchObject({ amountCents: 1200, trialDays: 3, status: 'active', isDefault: false })
    const made = await h.ok('M26.A01', { productId: 'cm-prod-support', label: 'Pro', currency: 'EUR', amountCents: 9900, makeDefault: true })
    expect(made.isDefault).toBe(true)
    expect(h.r.prices.list({ where: { productId: 'cm-prod-support', isDefault: true } }).map((p) => p.id)).toEqual([made.id])
  })
  it('M26.A01 rejects bad input and archived products', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A01', { productId: 'cm-prod-support', label: 'x', currency: 'USD', amountCents: -1 }, 'amountCents')
    await h.invalid('M26.A01', { productId: 'cm-prod-support', label: 'x', currency: 'JPY', amountCents: 1 }, 'currency')
    await h.reason('M26.A01', { productId: 'cm-prod-support', label: 'x', currency: 'USD', amountCents: 1, trialDays: 5 }, 'invalid_input')
    await h.reason('M26.A01', { productId: 'cm-prod-legacy', label: 'x', currency: 'USD', amountCents: 1 }, 'archived')
    await h.reason('M26.A01', { productId: 'ghost', label: 'x', currency: 'USD', amountCents: 1 }, 'not_found')
  })

  it('M26.A02 returns price, product name and live subscriptions', async () => {
    const h = commerceHarness()
    expect(await h.ok('M26.A02', { priceId: 'cm-price-support-yearly' })).toMatchObject({ productName: 'Support plan', liveSubscriptions: 1, trialDays: 14, interval: 'year' })
    expect((await h.ok('M26.A02', { priceId: 'cm-price-support-monthly' })).liveSubscriptions).toBe(2)
  })
  it('M26.A02 rejects a missing id and an unknown price', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A02', {}, 'priceId')
    await h.reason('M26.A02', { priceId: 'ghost' }, 'not_found')
  })

  it('M26.A03 lists active prices, archived on request, and an empty list is not an error', async () => {
    const h = commerceHarness()
    expect((await h.ok('M26.A03', { productId: 'cm-prod-widget' })).total).toBe(2)
    expect((await h.ok('M26.A03', { productId: 'cm-prod-widget', includeArchived: true })).total).toBe(3)
    const p = await h.ok('M25.A01', { name: 'Empty' })
    expect(await h.ok('M26.A03', { productId: p.id })).toEqual({ items: [], total: 0 })
  })
  it('M26.A03 rejects a bad page size and an unknown product', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A03', { productId: 'cm-prod-widget', limit: 0 }, 'limit')
    await h.reason('M26.A03', { productId: 'ghost' }, 'not_found')
  })

  it('M26.A04 renames a price', async () => {
    const h = commerceHarness()
    await h.ok('M26.A04', { priceId: 'cm-price-widget', label: 'Retail' })
    expect(h.r.prices.getOrThrow('cm-price-widget')).toMatchObject({ label: 'Retail', version: 2 })
  })
  it('M26.A04 rejects an empty label, archived prices and stale versions', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A04', { priceId: 'cm-price-widget', label: '' }, 'label')
    await h.reason('M26.A04', { priceId: 'cm-price-legacy', label: 'x' }, 'archived')
    await h.reason('M26.A04', { priceId: 'cm-price-widget', label: 'x', expectedVersion: 3 }, 'version_conflict')
  })

  it('M26.A05 sets the amount without touching existing quote lines', async () => {
    const h = commerceHarness()
    await h.ok('M26.A05', { priceId: 'cm-price-widget', amountCents: 3000 })
    expect(h.r.prices.getOrThrow('cm-price-widget').amountCents).toBe(3000)
    expect(h.r.quoteLines.getOrThrow('cm-ql-draft-1').unitCents).toBe(2500)
  })
  it('M26.A05 rejects negative or fractional amounts and archived prices', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A05', { priceId: 'cm-price-widget', amountCents: -5 }, 'amountCents')
    await h.invalid('M26.A05', { priceId: 'cm-price-widget', amountCents: 10.5 }, 'amountCents')
    await h.reason('M26.A05', { priceId: 'cm-price-legacy', amountCents: 5 }, 'archived')
  })

  it('M26.A06 sets the currency of an unused price', async () => {
    const h = commerceHarness()
    await h.ok('M26.A06', { priceId: 'cm-price-widget-eur', currency: 'GBP' })
    expect(h.r.prices.getOrThrow('cm-price-widget-eur').currency).toBe('GBP')
  })
  it('M26.A06 rejects unsupported currencies and prices with live subscriptions', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A06', { priceId: 'cm-price-widget-eur', currency: 'JPY' }, 'currency')
    await h.reason('M26.A06', { priceId: 'cm-price-support-monthly', currency: 'EUR' }, 'invalid_state')
  })

  it('M26.A07 sets and clears the interval', async () => {
    const h = commerceHarness()
    await h.ok('M26.A07', { priceId: 'cm-price-widget-eur', interval: 'month' })
    expect(h.r.prices.getOrThrow('cm-price-widget-eur').interval).toBe('month')
    await h.ok('M26.A07', { priceId: 'cm-price-widget-eur', interval: null })
    expect(h.r.prices.getOrThrow('cm-price-widget-eur').interval).toBeNull()
  })
  it('M26.A07 rejects unknown intervals and one-time prices that still have a trial or subscribers', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A07', { priceId: 'cm-price-widget-eur', interval: 'week' }, 'interval')
    await h.reason('M26.A07', { priceId: 'cm-price-support-yearly', interval: null }, 'invalid_state')
    await h.reason('M26.A07', { priceId: 'cm-price-support-monthly', interval: null }, 'invalid_state')
  })

  it('M26.A08 sets and clears a trial', async () => {
    const h = commerceHarness()
    await h.ok('M26.A08', { priceId: 'cm-price-support-monthly', trialDays: 7 })
    expect(h.r.prices.getOrThrow('cm-price-support-monthly').trialDays).toBe(7)
    await h.ok('M26.A08', { priceId: 'cm-price-support-monthly', trialDays: 0 })
    expect(h.r.prices.getOrThrow('cm-price-support-monthly').trialDays).toBe(0)
  })
  it('M26.A08 rejects out-of-range trials and one-time prices', async () => {
    const h = commerceHarness()
    await h.invalid('M26.A08', { priceId: 'cm-price-support-monthly', trialDays: 400 }, 'trialDays')
    await h.reason('M26.A08', { priceId: 'cm-price-widget', trialDays: 3 }, 'not_recurring')
  })

  it('M26.A09 moves the default and returns the previous one', async () => {
    const h = commerceHarness()
    const out = await h.ok('M26.A09', { priceId: 'cm-price-widget-eur' })
    expect(out).toMatchObject({ isDefault: true, previousDefaultId: 'cm-price-widget' })
    expect(h.r.prices.list({ where: { productId: 'cm-prod-widget', isDefault: true } }).map((p) => p.id)).toEqual(['cm-price-widget-eur'])
  })
  it('M26.A09 rejects archived prices and missing ids', async () => {
    const h = commerceHarness()
    await h.reason('M26.A09', { priceId: 'cm-price-widget-launch' }, 'archived')
    await h.invalid('M26.A09', { priceId: 5 }, 'priceId')
  })

  it('M26.A10 archives a non-default price', async () => {
    const h = commerceHarness()
    expect(await h.ok('M26.A10', { priceId: 'cm-price-widget-eur' })).toMatchObject({ status: 'archived', isDefault: false })
    expect(h.r.prices.getOrThrow('cm-price-widget-eur').status).toBe('archived')
  })
  it('M26.A10 is blocked for a default with siblings and for live subscriptions', async () => {
    const h = commerceHarness()
    await h.reason('M26.A10', { priceId: 'cm-price-widget' }, 'invalid_state')
    await h.reason('M26.A10', { priceId: 'cm-price-support-yearly' }, 'invalid_state')
    await h.invalid('M26.A10', {}, 'priceId')
  })
})
