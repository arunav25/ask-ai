import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

const address = { line1: '9 Elm St', city: 'Portland', postalCode: '97201', country: 'US' }

describe('M32 orders', () => {
  it('M32.A01 creates an empty draft order', async () => {
    const h = commerceHarness()
    const out = await h.ok('M32.A01', { contactId: 'contact-sarah-chen', currency: 'USD', region: 'US-CA' })
    expect(out).toMatchObject({ status: 'draft', number: 'O-0005', totalCents: 0 })
    expect(h.r.orders.getOrThrow(out.id)).toMatchObject({ contactId: 'contact-sarah-chen', region: 'US-CA' })
  })
  it('M32.A01 rejects unsupported currencies and unknown contacts', async () => {
    const h = commerceHarness()
    await h.invalid('M32.A01', { contactId: 'contact-sarah-chen', currency: 'JPY' }, 'currency')
    await h.reason('M32.A01', { contactId: 'ghost', currency: 'USD' }, 'not_found')
  })

  it('M32.A02 returns lines, address and coupon code', async () => {
    const out = await commerceHarness().ok('M32.A02', { orderId: 'cm-order-submitted' })
    expect(out).toMatchObject({ couponCode: 'ONCE15', status: 'submitted', totalCents: 4250, shippingAddress: { city: 'Springfield', country: 'US' } })
    expect(out.lines).toHaveLength(1)
  })
  it('M32.A02 rejects a missing id and an unknown order', async () => {
    const h = commerceHarness()
    await h.invalid('M32.A02', {}, 'orderId')
    await h.reason('M32.A02', { orderId: 'ghost' }, 'not_found')
  })

  it('M32.A03 filters orders and an empty result is not an error', async () => {
    const h = commerceHarness()
    expect((await h.ok('M32.A03', { status: 'submitted' })).items.map((o: { id: string }) => o.id)).toEqual(['cm-order-submitted'])
    expect((await h.ok('M32.A03', { contactId: 'contact-sarah-chen' })).total).toBe(2)
    expect(await h.ok('M32.A03', { contactId: 'contact-unique-omar', status: 'fulfilled' })).toEqual({ items: [], total: 0 })
  })
  it('M32.A03 rejects an unknown status', async () => {
    await commerceHarness().invalid('M32.A03', { status: 'lost' }, 'status')
  })

  it('M32.A04 adds a line and recomputes tax', async () => {
    const h = commerceHarness()
    const out = await h.ok('M32.A04', { orderId: 'cm-order-draft', variantId: 'cm-var-widget-s', priceId: 'cm-price-widget', quantity: 1 })
    expect(out).toMatchObject({ subtotalCents: 7500, taxCents: 600, totalCents: 8100 })
    expect(h.r.orderLines.getOrThrow(out.lineId)).toMatchObject({ unitCents: 2500, quantity: 1 })
    expect(h.r.orders.getOrThrow('cm-order-draft').totalCents).toBe(8100)
  })
  it('M32.A04 rejects mismatched prices, duplicates, archived prices and closed orders', async () => {
    const h = commerceHarness()
    await h.invalid('M32.A04', { orderId: 'cm-order-draft', variantId: 'cm-var-widget-s', priceId: 'cm-price-widget', quantity: 0 }, 'quantity')
    await h.reason('M32.A04', { orderId: 'cm-order-draft', variantId: 'cm-var-support-seat', priceId: 'cm-price-widget', quantity: 1 }, 'invalid_input')
    await h.reason('M32.A04', { orderId: 'cm-order-draft', variantId: 'cm-var-widget-l', priceId: 'cm-price-widget', quantity: 1 }, 'duplicate')
    await h.reason('M32.A04', { orderId: 'cm-order-draft', variantId: 'cm-var-widget-s', priceId: 'cm-price-widget-launch', quantity: 1 }, 'archived')
    await h.reason('M32.A04', { orderId: 'cm-order-submitted', variantId: 'cm-var-widget-l', priceId: 'cm-price-widget', quantity: 1 }, 'invalid_state')
  })

  it('M32.A05 updates a quantity and recomputes', async () => {
    const h = commerceHarness()
    const out = await h.ok('M32.A05', { orderId: 'cm-order-draft', lineId: 'cm-ol-draft-1', quantity: 3 })
    expect(out).toMatchObject({ subtotalCents: 7500, totalCents: 8100, line: { quantity: 3 } })
    expect(h.r.orderLines.getOrThrow('cm-ol-draft-1').quantity).toBe(3)
  })
  it('M32.A05 rejects zero, foreign lines and submitted orders', async () => {
    const h = commerceHarness()
    await h.invalid('M32.A05', { orderId: 'cm-order-draft', lineId: 'cm-ol-draft-1', quantity: 0 }, 'quantity')
    await h.reason('M32.A05', { orderId: 'cm-order-draft', lineId: 'cm-ol-submitted-1', quantity: 1 }, 'not_found')
    await h.reason('M32.A05', { orderId: 'cm-order-submitted', lineId: 'cm-ol-submitted-1', quantity: 1 }, 'invalid_state')
  })

  it('M32.A06 stores the shipping address', async () => {
    const h = commerceHarness()
    await h.ok('M32.A06', { orderId: 'cm-order-draft', address })
    expect(JSON.parse(h.r.orders.getOrThrow('cm-order-draft').shippingAddress ?? '{}')).toMatchObject({ city: 'Portland' })
    expect((await h.ok('M32.A02', { orderId: 'cm-order-draft' })).shippingAddress).toMatchObject({ postalCode: '97201' })
  })
  it('M32.A06 rejects bad country codes and closed orders', async () => {
    const h = commerceHarness()
    await h.invalid('M32.A06', { orderId: 'cm-order-draft', address: { ...address, country: 'usa' } }, 'address.country')
    await h.reason('M32.A06', { orderId: 'cm-order-fulfilled', address }, 'invalid_state')
  })

  it('M32.A07 applies a percent coupon and recomputes discount and tax', async () => {
    const h = commerceHarness()
    const out = await h.ok('M32.A07', { orderId: 'cm-order-draft', couponCode: 'SAVE10' })
    expect(out).toMatchObject({ couponCode: 'SAVE10', discountCents: 500, taxCents: 360, totalCents: 4860 })
    expect(h.r.orders.getOrThrow('cm-order-draft').couponId).toBe('cm-coupon-save10')
  })
  it('M32.A07 rejects expired, exhausted and unknown coupons', async () => {
    const h = commerceHarness()
    await h.reason('M32.A07', { orderId: 'cm-order-draft', couponCode: 'OLD20' }, 'coupon_invalid')
    await h.reason('M32.A07', { orderId: 'cm-order-draft', couponCode: 'ONCE15' }, 'coupon_invalid')
    await h.reason('M32.A07', { orderId: 'cm-order-draft', couponCode: 'NOPE99' }, 'not_found')
    await h.invalid('M32.A07', { orderId: 'cm-order-draft', couponCode: 'x' }, 'couponCode')
  })

  it('M32.A08 reserves stock and records the redemption', async () => {
    const h = commerceHarness()
    await h.ok('M32.A07', { orderId: 'cm-order-draft', couponCode: 'SAVE10' })
    const out = await h.ok('M32.A08', { orderId: 'cm-order-draft' })
    expect(out).toMatchObject({ status: 'submitted', reservedUnits: 2, submittedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.r.productVariants.getOrThrow('cm-var-widget-l')).toMatchObject({ onHand: 10, reserved: 2 })
    expect(h.r.couponRedemptions.find({ couponId: 'cm-coupon-save10', orderId: 'cm-order-draft' })).toBeTruthy()
  })
  it('M32.A08 fails whole when stock is short, and rejects empty and non-draft orders', async () => {
    const h = commerceHarness()
    await h.ok('M32.A04', { orderId: 'cm-order-draft', variantId: 'cm-var-widget-xl', priceId: 'cm-price-widget', quantity: 1 })
    await h.reason('M32.A08', { orderId: 'cm-order-draft' }, 'insufficient_inventory')
    expect(h.r.productVariants.getOrThrow('cm-var-widget-l').reserved).toBe(0)
    expect(h.r.orders.getOrThrow('cm-order-draft').status).toBe('draft')
    const empty = await h.ok('M32.A01', { contactId: 'contact-sarah-chen', currency: 'USD' })
    await h.reason('M32.A08', { orderId: empty.id }, 'invalid_state')
    await h.reason('M32.A08', { orderId: 'cm-order-submitted' }, 'invalid_state')
    await h.invalid('M32.A08', { orderId: 3 }, 'orderId')
  })

  it('M32.A09 cancels a submitted order and releases stock and the coupon use', async () => {
    const h = commerceHarness()
    const out = await h.ok('M32.A09', { orderId: 'cm-order-submitted' })
    expect(out).toMatchObject({ status: 'cancelled', releasedUnits: 2 })
    expect(h.r.productVariants.getOrThrow('cm-var-widget-s').reserved).toBe(0)
    expect(await h.ok('M31.A09', { couponId: 'cm-coupon-limit', currency: 'USD', lines: [{ productId: 'cm-prod-widget', subtotalCents: 5000 }] })).toMatchObject({ valid: true })
  })
  it('M32.A09 rejects fulfilled and already cancelled orders', async () => {
    const h = commerceHarness()
    await h.reason('M32.A09', { orderId: 'cm-order-fulfilled' }, 'invalid_state')
    await h.reason('M32.A09', { orderId: 'cm-order-cancelled' }, 'invalid_state')
    await h.invalid('M32.A09', {}, 'orderId')
  })

  it('M32.A10 fulfils a submitted order and consumes stock', async () => {
    const h = commerceHarness()
    await h.ok('M32.A10', { orderId: 'cm-order-submitted' })
    expect(h.r.productVariants.getOrThrow('cm-var-widget-s')).toMatchObject({ onHand: 48, reserved: 0 })
    expect(h.r.orders.getOrThrow('cm-order-submitted')).toMatchObject({ status: 'fulfilled', fulfilledAt: '2026-01-05T09:00:00.000Z' })
  })
  it('M32.A10 rejects drafts and repeats', async () => {
    const h = commerceHarness()
    await h.reason('M32.A10', { orderId: 'cm-order-draft' }, 'invalid_state')
    await h.reason('M32.A10', { orderId: 'cm-order-fulfilled' }, 'invalid_state')
    await h.invalid('M32.A10', { orderId: '' }, 'orderId')
  })
})
