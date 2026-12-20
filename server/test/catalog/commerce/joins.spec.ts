import { describe, expect, it } from 'vitest'
import { loadDescriptors } from '../../../src/registry/loader.js'
import { compareCatalog } from '../../../src/registry/catalogCheck.js'
import { readTodoCatalog } from '../../../src/registry/todoCatalog.js'
import { commerceHarness } from './_harness.js'

describe('commerce cross-module joins', () => {
  it('quote to invoice to payment to refund, end to end', async () => {
    const h = commerceHarness()
    const quote = await h.ok('M27.A01', { contactId: 'contact-sarah-chen', currency: 'USD', expiresAt: '2026-02-01', region: 'US-CA', lines: [{ priceId: 'cm-price-widget', quantity: 4 }] })
    expect(quote.totalCents).toBe(10800)
    await h.ok('M27.A08', { quoteId: quote.id })
    await h.ok('M27.A09', { quoteId: quote.id })
    const conv = await h.ok('M27.A10', { quoteId: quote.id })
    expect(conv.totalCents).toBe(quote.totalCents)
    await h.ok('M28.A07', { invoiceId: conv.invoiceId })
    const pay = await h.ok('M29.A04', { contactId: 'contact-sarah-chen', amountCents: 10800, currency: 'USD', method: 'card', cardLast4: '4242', simulate: 'succeed' })
    const alloc = await h.ok('M29.A07', { paymentId: pay.id, invoiceId: conv.invoiceId, amountCents: 10800 })
    expect(alloc.invoiceStatus).toBe('paid')
    expect(h.r.invoices.getOrThrow(conv.invoiceId).status).toBe('paid')
    const refund = await h.ok('M33.A01', { paymentId: pay.id, amountCents: 800, reason: 'Tax adjustment' })
    await h.ok('M33.A07', { refundId: refund.id })
    expect(await h.ok('M33.A09', { refundId: refund.id })).toMatchObject({ status: 'executed', replayed: false })
    expect(await h.ok('M33.A06', { paymentId: pay.id })).toMatchObject({ executedCents: 800, balanceCents: 10000 })
    expect(await h.ok('M29.A05', { paymentId: pay.id })).toMatchObject({ refundedCents: 800, allocatedCents: 10800 })
    await h.reason('M33.A01', { paymentId: pay.id, amountCents: 10001, reason: 'Too much' }, 'amount_exceeds_balance')
  })

  it('order with coupon and tax rule, then inventory moves on submit, cancel and fulfil', async () => {
    const h = commerceHarness()
    const o = await h.ok('M32.A01', { contactId: 'contact-sarah-chen', currency: 'USD', region: 'US-CA' })
    await h.ok('M32.A04', { orderId: o.id, variantId: 'cm-var-widget-l', priceId: 'cm-price-widget', quantity: 4 })
    const withCoupon = await h.ok('M32.A07', { orderId: o.id, couponCode: 'WIDGET25' })
    // 10000 - 25% = 7500, goods tax 8% = 600
    expect(withCoupon).toMatchObject({ subtotalCents: 10000, discountCents: 2500, taxCents: 600, totalCents: 8100 })
    expect((await h.ok('M34.A09', { region: 'US-CA', lines: [{ productId: 'cm-prod-widget', amountCents: 7500 }] })).totalTaxCents).toBe(600)
    await h.ok('M32.A08', { orderId: o.id })
    expect((await h.ok('M25.A10', { variantId: 'cm-var-widget-l' })).items[0]).toMatchObject({ reserved: 4, available: 6 })
    await h.ok('M32.A09', { orderId: o.id })
    expect((await h.ok('M25.A10', { variantId: 'cm-var-widget-l' })).items[0]).toMatchObject({ reserved: 0, available: 10 })
    const o2 = await h.ok('M32.A01', { contactId: 'contact-sarah-chen', currency: 'USD' })
    await h.ok('M32.A04', { orderId: o2.id, variantId: 'cm-var-widget-l', priceId: 'cm-price-widget', quantity: 3 })
    await h.ok('M32.A08', { orderId: o2.id })
    await h.ok('M32.A10', { orderId: o2.id })
    expect((await h.ok('M25.A10', { variantId: 'cm-var-widget-l' })).items[0]).toMatchObject({ onHand: 7, reserved: 0 })
  })

  it('exempt customers pay no tax on orders and quotes', async () => {
    const h = commerceHarness()
    const o = await h.ok('M32.A01', { contactId: 'contact-unique-omar', currency: 'USD', region: 'US-CA' })
    expect(await h.ok('M32.A04', { orderId: o.id, variantId: 'cm-var-widget-l', priceId: 'cm-price-widget', quantity: 2 })).toMatchObject({ taxCents: 0, totalCents: 5000 })
    await h.ok('M34.A08', { contactId: 'contact-unique-omar', reason: 'Expired', validTo: '2025-12-31' })
    expect((await h.ok('M32.A05', { orderId: o.id, lineId: (await h.ok('M32.A02', { orderId: o.id })).lines[0].id, quantity: 2 })).taxCents).toBe(400)
  })

  it('inclusive tax keeps the gross total on a quote', async () => {
    const h = commerceHarness()
    const q = await h.ok('M27.A01', { contactId: 'contact-sarah-okafor', currency: 'EUR', expiresAt: '2026-02-01', region: 'DE', lines: [{ priceId: 'cm-price-widget-eur', quantity: 2 }] })
    expect(q).toMatchObject({ subtotalCents: 4600, taxCents: 734, totalCents: 4600 })
  })

  it('invoices carry discount, tax and the overdue list matches the J6 fixtures', async () => {
    const h = commerceHarness()
    const j6 = await h.ok('M28.A10', { moreThanDays: 15, limit: 50 })
    expect(j6.total).toBe(h.r.queries.overdueInvoices({ moreThanDays: 15, now: new Date('2026-01-05T09:00:00.000Z') }).length)
    const reminded = await h.ok('M28.A08', { invoiceId: 'inv-j6-d20-never-reminded' })
    expect(reminded.balanceCents).toBe(122_000)
    expect(h.r.queries.customerRemindedBetween('contact-cust-d20-never-reminded', { start: '2026-01-05T00:00:00.000Z', end: '2026-01-06T00:00:00.000Z' })).toBe(true)
  })

  it('subscription preview reads price, coupon and tax rules together', async () => {
    const h = commerceHarness()
    await h.ok('M34.A04', { taxRuleId: 'cm-tax-us-ca', rateBps: 1000 })
    expect(await h.ok('M30.A10', { subscriptionId: 'cm-sub-active' })).toMatchObject({ subtotalCents: 14700, discountCents: 1470, taxCents: 1323, totalCents: 14553 })
    await h.ok('M31.A10', { couponId: 'cm-coupon-save10' })
    expect(await h.ok('M30.A10', { subscriptionId: 'cm-sub-active' })).toMatchObject({ discountCents: 0, taxCents: 1470, totalCents: 16170 })
  })
})

describe('commerce failure modes', () => {
  it('a stale expectedVersion gives a typed version conflict and a second writer loses', async () => {
    const h = commerceHarness()
    const read = await h.ok('M25.A02', { productId: 'cm-prod-widget' })
    await h.ok('M25.A04', { productId: 'cm-prod-widget', name: 'First writer', expectedVersion: read.version })
    const e = await h.reason('M25.A04', { productId: 'cm-prod-widget', name: 'Second writer', expectedVersion: read.version }, 'version_conflict')
    expect(e.message).toMatch(/changed/)
    expect(h.r.products.getOrThrow('cm-prod-widget').name).toBe('First writer')
  })

  it('ids from another workspace are not found, and writes there change nothing', async () => {
    const h = commerceHarness()
    const before = h.hash()
    const read = await h.asWorkspace('other', 'M25.A02', { productId: 'cm-prod-widget' })
    expect(read.ok).toBe(false)
    if (!read.ok) expect(read.error.reason).toBe('not_found')
    const write = await h.asWorkspace('other', 'M29.A01', { invoiceId: 'cm-inv-open' })
    expect(write.ok).toBe(false)
    const mine = await h.asWorkspace('other', 'M25.A03', {})
    expect(mine.ok && mine.output).toMatchObject({ items: [], total: 0 })
    // only the workspace row itself was added
    expect(h.r.paymentRequests.count()).toBe(2)
    expect(h.hash()).not.toBe(before)
  })

  it('a failing multi-step action rolls everything back', async () => {
    const h = commerceHarness()
    const before = h.hash()
    await h.ok('M32.A04', { orderId: 'cm-order-draft', variantId: 'cm-var-widget-xl', priceId: 'cm-price-widget', quantity: 1 })
    const mid = h.hash()
    expect(mid).not.toBe(before)
    await h.reason('M32.A08', { orderId: 'cm-order-draft' }, 'insufficient_inventory')
    expect(h.hash()).toBe(mid)
  })

  it('outputs and inputs carry no card data beyond the last four digits', async () => {
    const h = commerceHarness()
    await h.invalid('M29.A04', { contactId: 'contact-sarah-okafor', amountCents: 5, currency: 'USD', method: 'card', simulate: 'succeed', cardLast4: '4242424242424242' }, 'cardLast4')
  })
})

describe('catalog check', () => {
  it('registers all 100 commerce ids with the TODO names and no oversized schema', async () => {
    const todo = readTodoCatalog()
    const report = compareCatalog(todo, await loadDescriptors(), 'partial')
    const mine = report.modules.filter((m) => /^M(2[5-9]|3[0-4])$/.test(m.id))
    expect(mine).toHaveLength(10)
    for (const m of mine) expect(m).toMatchObject({ expected: 10, implemented: 10, missing: [] })
    expect(report.nameMismatches).toEqual([])
    expect(report.duplicates).toEqual([])
    expect(report.errors).toEqual([])
    expect(report.oversizedSchemas.filter((s) => /^M(2[5-9]|3[0-4])\./.test(s.id))).toEqual([])
  })
})
