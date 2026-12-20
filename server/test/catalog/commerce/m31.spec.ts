import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

const widgetLines = [{ productId: 'cm-prod-widget', subtotalCents: 5000 }]

describe('M31 coupons', () => {
  it('M31.A01 creates a percent and a fixed coupon', async () => {
    const h = commerceHarness()
    const pct = await h.ok('M31.A01', { code: 'SPRING5', kind: 'percent', value: 500, maxRedemptions: 10 })
    expect(h.r.coupons.getOrThrow(pct.id)).toMatchObject({ code: 'SPRING5', valueBps: 500, valueCents: 0, maxRedemptions: 10, active: true })
    const fixed = await h.ok('M31.A01', { code: 'TEN-OFF', kind: 'fixed', value: 1000, currency: 'USD' })
    expect(h.r.coupons.getOrThrow(fixed.id)).toMatchObject({ valueCents: 1000, currency: 'USD' })
  })
  it('M31.A01 rejects bad codes, values, windows and duplicates', async () => {
    const h = commerceHarness()
    await h.invalid('M31.A01', { code: 'lower', kind: 'percent', value: 500 }, 'code')
    await h.invalid('M31.A01', { code: 'GOOD1', kind: 'percent', value: 500, validFrom: 'yesterday' }, 'validFrom')
    await h.reason('M31.A01', { code: 'GOOD1', kind: 'percent', value: 10001 }, 'invalid_input')
    await h.reason('M31.A01', { code: 'GOOD1', kind: 'fixed', value: 100 }, 'invalid_input')
    await h.reason('M31.A01', { code: 'GOOD1', kind: 'percent', value: 100, validFrom: '2026-02-01T00:00:00.000Z', validTo: '2026-01-01T00:00:00.000Z' }, 'invalid_input')
    await h.reason('M31.A01', { code: 'SAVE10', kind: 'percent', value: 100 }, 'duplicate')
  })

  it('M31.A02 returns a coupon by id or code with restrictions and redemptions', async () => {
    const h = commerceHarness()
    expect(await h.ok('M31.A02', { code: 'ONCE15' })).toMatchObject({ redemptions: 1, maxRedemptions: 1, value: 1500 })
    expect(await h.ok('M31.A02', { couponId: 'cm-coupon-widgets' })).toMatchObject({ productIds: ['cm-prod-widget'] })
  })
  it('M31.A02 needs exactly one selector and reports unknown coupons', async () => {
    const h = commerceHarness()
    await h.reason('M31.A02', {}, 'invalid_input')
    await h.reason('M31.A02', { code: 'NOPE99' }, 'not_found')
    await h.reason('M31.A02', { couponId: 'ghost' }, 'not_found')
    await h.invalid('M31.A02', { code: 'bad code' }, 'code')
  })

  it('M31.A03 searches by code text and active flag', async () => {
    const h = commerceHarness()
    expect((await h.ok('M31.A03', { query: 'save' })).items.map((c: { code: string }) => c.code)).toEqual(['SAVE10'])
    expect((await h.ok('M31.A03', { active: false })).items.map((c: { code: string }) => c.code)).toEqual(['DEAD5'])
    expect(await h.ok('M31.A03', { query: 'zzz' })).toEqual({ items: [], total: 0 })
  })
  it('M31.A03 rejects a bad page size', async () => {
    await commerceHarness().invalid('M31.A03', { limit: 0 }, 'limit')
  })

  it('M31.A04 sets and clears the description', async () => {
    const h = commerceHarness()
    await h.ok('M31.A04', { couponId: 'cm-coupon-save10', description: 'New text' })
    expect(h.r.coupons.getOrThrow('cm-coupon-save10').description).toBe('New text')
    await h.ok('M31.A04', { couponId: 'cm-coupon-save10', description: null })
    expect(h.r.coupons.getOrThrow('cm-coupon-save10').description).toBeNull()
  })
  it('M31.A04 rejects an empty description and stale versions', async () => {
    const h = commerceHarness()
    await h.invalid('M31.A04', { couponId: 'cm-coupon-save10', description: '' }, 'description')
    await h.reason('M31.A04', { couponId: 'cm-coupon-save10', description: 'x', expectedVersion: 4 }, 'version_conflict')
  })

  it('M31.A05 sets the value in basis points or cents by kind', async () => {
    const h = commerceHarness()
    await h.ok('M31.A05', { couponId: 'cm-coupon-save10', value: 2000 })
    await h.ok('M31.A05', { couponId: 'cm-coupon-fiveoff', value: 750 })
    expect(h.r.coupons.getOrThrow('cm-coupon-save10').valueBps).toBe(2000)
    expect(h.r.coupons.getOrThrow('cm-coupon-fiveoff').valueCents).toBe(750)
  })
  it('M31.A05 rejects zero and percentages above 100%', async () => {
    const h = commerceHarness()
    await h.invalid('M31.A05', { couponId: 'cm-coupon-save10', value: 0 }, 'value')
    await h.reason('M31.A05', { couponId: 'cm-coupon-save10', value: 10001 }, 'invalid_input')
  })

  it('M31.A06 sets the validity window', async () => {
    const h = commerceHarness()
    await h.ok('M31.A06', { couponId: 'cm-coupon-save10', validFrom: '2026-01-01T00:00:00.000Z', validTo: '2026-12-31T00:00:00.000Z' })
    expect(h.r.coupons.getOrThrow('cm-coupon-save10')).toMatchObject({ validFrom: '2026-01-01T00:00:00.000Z', validTo: '2026-12-31T00:00:00.000Z' })
  })
  it('M31.A06 rejects reversed windows and bad instants', async () => {
    const h = commerceHarness()
    await h.reason('M31.A06', { couponId: 'cm-coupon-save10', validFrom: '2026-02-01T00:00:00.000Z', validTo: '2026-02-01T00:00:00.000Z' }, 'invalid_input')
    await h.invalid('M31.A06', { couponId: 'cm-coupon-save10', validFrom: null, validTo: '2026-02-01' }, 'validTo')
  })

  it('M31.A07 sets and clears the redemption limit', async () => {
    const h = commerceHarness()
    expect(await h.ok('M31.A07', { couponId: 'cm-coupon-limit', maxRedemptions: 5 })).toMatchObject({ maxRedemptions: 5, redemptions: 1 })
    await h.ok('M31.A07', { couponId: 'cm-coupon-limit', maxRedemptions: null })
    expect(h.r.coupons.getOrThrow('cm-coupon-limit').maxRedemptions).toBeNull()
  })
  it('M31.A07 rejects zero and limits below current redemptions', async () => {
    const h = commerceHarness()
    await h.invalid('M31.A07', { couponId: 'cm-coupon-limit', maxRedemptions: 0 }, 'maxRedemptions')
    await h.ok('M31.A07', { couponId: 'cm-coupon-limit', maxRedemptions: 5 })
    const order = await h.ok('M32.A01', { contactId: 'contact-unique-omar', currency: 'USD' })
    await h.ok('M32.A04', { orderId: order.id, variantId: 'cm-var-widget-l', priceId: 'cm-price-widget', quantity: 1 })
    await h.ok('M32.A07', { orderId: order.id, couponCode: 'ONCE15' })
    await h.ok('M32.A08', { orderId: order.id })
    await h.reason('M31.A07', { couponId: 'cm-coupon-limit', maxRedemptions: 1 }, 'invalid_state')
  })

  it('M31.A08 replaces the product restriction and can clear it', async () => {
    const h = commerceHarness()
    expect(await h.ok('M31.A08', { couponId: 'cm-coupon-save10', productIds: ['cm-prod-support', 'cm-prod-support'] })).toMatchObject({ productIds: ['cm-prod-support'] })
    expect(h.r.couponProducts.list({ where: { couponId: 'cm-coupon-save10' } }).map((x) => x.productId)).toEqual(['cm-prod-support'])
    await h.ok('M31.A08', { couponId: 'cm-coupon-widgets', productIds: [] })
    expect(h.r.couponProducts.count({ couponId: 'cm-coupon-widgets' })).toBe(0)
  })
  it('M31.A08 rejects unknown products and malformed lists', async () => {
    const h = commerceHarness()
    await h.reason('M31.A08', { couponId: 'cm-coupon-save10', productIds: ['ghost'] }, 'not_found')
    await h.invalid('M31.A08', { couponId: 'cm-coupon-save10', productIds: 'cm-prod-widget' }, 'productIds')
  })

  it('M31.A09 validates without writing and gives reason codes', async () => {
    const h = commerceHarness()
    const before = h.hash()
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-save10', currency: 'USD', lines: widgetLines })).toMatchObject({ valid: true, discountCents: 500 })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-expired', currency: 'USD', lines: widgetLines })).toMatchObject({ valid: false, reason: 'expired' })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-limit', currency: 'USD', lines: widgetLines })).toMatchObject({ valid: false, reason: 'limit_reached' })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-widgets', currency: 'USD', lines: [{ productId: 'cm-prod-support', subtotalCents: 4900 }] })).toMatchObject({ valid: false, reason: 'product_not_eligible' })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-widgets', currency: 'USD', lines: [...widgetLines, { productId: 'cm-prod-support', subtotalCents: 4900 }] })).toMatchObject({ valid: true, discountCents: 1250 })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-future', currency: 'USD', lines: widgetLines })).toMatchObject({ valid: false, reason: 'not_started' })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-inactive', currency: 'USD', lines: widgetLines })).toMatchObject({ valid: false, reason: 'inactive' })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-fiveoff', currency: 'EUR', lines: widgetLines })).toMatchObject({ valid: false, reason: 'currency_mismatch' })
    expect(h.hash()).toBe(before)
  })
  it('M31.A09 treats the validity window as half-open at the exact instants and rejects empty lines', async () => {
    const h = commerceHarness()
    const now = '2026-01-05T09:00:00.000Z'
    await h.ok('M31.A06', { couponId: 'cm-coupon-save10', validFrom: now, validTo: '2026-02-01T00:00:00.000Z' })
    expect((await h.ok('M31.A09', { couponId: 'cm-coupon-save10', currency: 'USD', lines: widgetLines })).valid).toBe(true)
    await h.ok('M31.A06', { couponId: 'cm-coupon-save10', validFrom: '2025-01-01T00:00:00.000Z', validTo: now })
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-save10', currency: 'USD', lines: widgetLines })).toMatchObject({ valid: false, reason: 'expired' })
    await h.invalid('M31.A09', { couponId: 'cm-coupon-save10', currency: 'USD', lines: [] }, 'lines')
    await h.reason('M31.A09', { couponId: 'cm-coupon-save10', currency: 'USD', lines: [{ productId: 'ghost', subtotalCents: 1 }] }, 'not_found')
  })

  it('M31.A10 deactivates a coupon', async () => {
    const h = commerceHarness()
    await h.ok('M31.A10', { couponId: 'cm-coupon-save10' })
    expect(h.r.coupons.getOrThrow('cm-coupon-save10').active).toBe(false)
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-save10', currency: 'USD', lines: widgetLines })).toMatchObject({ valid: false, reason: 'inactive' })
  })
  it('M31.A10 rejects a coupon that is already inactive', async () => {
    const h = commerceHarness()
    await h.reason('M31.A10', { couponId: 'cm-coupon-inactive' }, 'invalid_state')
    await h.invalid('M31.A10', {}, 'couponId')
  })
})
