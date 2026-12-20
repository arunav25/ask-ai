import type { Repos } from '../repos/index.js'

/**
 * Commerce fixtures (M25 to M34). Fixed ids prefixed `cm-`, literal values only (no ids or clocks drawn at run time),
 * so the seeded state hash stays stable. Links go to existing contacts, companies and users.
 * Totals are written out by hand and checked against the pricing code in test/catalog/commerce/seed-commerce.spec.ts.
 */
const CHEN = 'contact-sarah-chen'
const OKAFOR = 'contact-sarah-okafor'
const OMAR = 'contact-unique-omar'
const ADDRESS = JSON.stringify({ line1: '1 Main St', city: 'Springfield', postalCode: '12345', country: 'US' })
const EMPTY = { issuedAt: null, voidedAt: null, subtotalCents: 0, taxCents: 0, discountCents: 0, region: null, quoteId: null, notes: null }

export function seedCommerce(r: Repos): void {
  // Products, variants, prices
  r.products.insert({ id: 'cm-prod-widget', name: 'Widget', description: 'A physical widget.', taxCategory: 'goods', status: 'active' })
  r.products.insert({ id: 'cm-prod-support', name: 'Support plan', description: 'Priority support.', taxCategory: 'services', status: 'active' })
  r.products.insert({ id: 'cm-prod-legacy', name: 'Legacy gadget', description: 'No longer sold.', taxCategory: 'goods', status: 'archived' })
  const variant = (id: string, productId: string, sku: string, name: string, onHand: number, reserved: number): void => {
    r.productVariants.insert({ id, productId, sku, name, onHand, reserved })
  }
  variant('cm-var-widget-s', 'cm-prod-widget', 'WID-S', 'Widget small', 50, 2)
  variant('cm-var-widget-l', 'cm-prod-widget', 'WID-L', 'Widget large', 10, 0)
  variant('cm-var-widget-xl', 'cm-prod-widget', 'WID-XL', 'Widget extra large (sold out)', 5, 5)
  variant('cm-var-support-seat', 'cm-prod-support', 'SUP-SEAT', 'Support seat', 999, 0)
  variant('cm-var-legacy', 'cm-prod-legacy', 'LEG-1', 'Legacy gadget', 3, 0)
  const price = (id: string, productId: string, label: string, currency: string, amountCents: number, interval: 'month' | 'year' | null, trialDays: number, isDefault: boolean, status: 'active' | 'archived'): void => {
    r.prices.insert({ id, productId, label, currency, amountCents, interval, trialDays, isDefault, status })
  }
  price('cm-price-widget', 'cm-prod-widget', 'Standard', 'USD', 2500, null, 0, true, 'active')
  price('cm-price-widget-eur', 'cm-prod-widget', 'Euro', 'EUR', 2300, null, 0, false, 'active')
  price('cm-price-widget-launch', 'cm-prod-widget', 'Launch', 'USD', 2000, null, 0, false, 'archived')
  price('cm-price-support-monthly', 'cm-prod-support', 'Monthly', 'USD', 4900, 'month', 0, true, 'active')
  price('cm-price-support-yearly', 'cm-prod-support', 'Yearly', 'USD', 49000, 'year', 14, false, 'active')
  price('cm-price-legacy', 'cm-prod-legacy', 'Standard', 'USD', 1500, null, 0, false, 'archived')

  // Tax rules and one exemption
  const rule = (id: string, region: string, category: string | null, rateBps: number, inclusive: boolean, active: boolean): void => {
    r.taxRules.insert({ id, region, category, rateBps, inclusive, active })
  }
  rule('cm-tax-us-ca-goods', 'US-CA', 'goods', 800, false, true)
  rule('cm-tax-us-ca', 'US-CA', null, 725, false, true)
  rule('cm-tax-de', 'DE', null, 1900, true, true)
  rule('cm-tax-any', '*', null, 500, false, true)
  rule('cm-tax-us-ny-off', 'US-NY', null, 888, false, false)
  r.taxExemptions.insert({ id: 'cm-exempt-omar', contactId: OMAR, reason: 'Resale certificate', certificateRef: 'CERT-OMAR-1', validTo: null })

  // Coupons
  const coupon = (id: string, code: string, description: string, kind: 'percent' | 'fixed', value: number, extra: { currency?: string; validFrom?: string; validTo?: string; max?: number; active?: boolean } = {}): void => {
    r.coupons.insert({
      id, code, description, kind, valueBps: kind === 'percent' ? value : 0, valueCents: kind === 'fixed' ? value : 0,
      currency: extra.currency ?? null, validFrom: extra.validFrom ?? null, validTo: extra.validTo ?? null,
      maxRedemptions: extra.max ?? null, active: extra.active ?? true,
    })
  }
  coupon('cm-coupon-save10', 'SAVE10', 'Ten percent off', 'percent', 1000)
  coupon('cm-coupon-fiveoff', 'FIVEOFF', 'Five dollars off', 'fixed', 500, { currency: 'USD' })
  coupon('cm-coupon-expired', 'OLD20', 'Expired promotion', 'percent', 2000, { validTo: '2025-12-31T00:00:00.000Z' })
  coupon('cm-coupon-limit', 'ONCE15', 'Single use', 'percent', 1500, { max: 1 })
  coupon('cm-coupon-widgets', 'WIDGET25', 'Widgets only', 'percent', 2500)
  coupon('cm-coupon-inactive', 'DEAD5', 'Switched off', 'percent', 500, { active: false })
  coupon('cm-coupon-future', 'SOON', 'Starts in February', 'percent', 1000, { validFrom: '2026-02-01T00:00:00.000Z' })
  r.couponProducts.insert({ id: 'cm-cp-widgets', couponId: 'cm-coupon-widgets', productId: 'cm-prod-widget' })

  // Quotes (invoice link is set after the invoice exists)
  const quote = (id: string, number: string, contactId: string, status: 'draft' | 'sent' | 'accepted' | 'converted' | 'expired', currency: string, region: string | null, expiresAt: string, t: { sub: number; disc?: number; tax: number; total: number; kind?: 'percent' | 'fixed'; value?: number }, sentAt: string | null, acceptedAt: string | null): void => {
    r.quotes.insert({
      id, number, contactId, status, currency, region, expiresAt, discountKind: t.kind ?? null, discountValue: t.value ?? 0,
      subtotalCents: t.sub, discountCents: t.disc ?? 0, taxCents: t.tax, totalCents: t.total, invoiceId: null, sentAt, acceptedAt,
    })
  }
  const qline = (id: string, quoteId: string, priceId: string, description: string, quantity: number, unitCents: number): void => {
    r.quoteLines.insert({ id, quoteId, priceId, description, quantity, unitCents })
  }
  quote('cm-quote-draft', 'Q-0001', CHEN, 'draft', 'USD', 'US-CA', '2026-02-04', { sub: 10000, tax: 800, total: 10800 }, null, null)
  qline('cm-ql-draft-1', 'cm-quote-draft', 'cm-price-widget', 'Widget', 4, 2500)
  quote('cm-quote-sent', 'Q-0002', OKAFOR, 'sent', 'EUR', 'DE', '2026-02-04', { sub: 4600, tax: 734, total: 4600 }, '2026-01-02T15:00:00.000Z', null)
  qline('cm-ql-sent-1', 'cm-quote-sent', 'cm-price-widget-eur', 'Widget', 2, 2300)
  quote('cm-quote-accepted', 'Q-0003', CHEN, 'accepted', 'USD', 'US-CA', '2026-02-04', { sub: 14700, disc: 1470, tax: 959, total: 14189, kind: 'percent', value: 1000 }, '2026-01-02T15:00:00.000Z', '2026-01-03T15:00:00.000Z')
  qline('cm-ql-accepted-1', 'cm-quote-accepted', 'cm-price-support-monthly', 'Support plan', 3, 4900)
  quote('cm-quote-converted', 'Q-0004', OMAR, 'converted', 'USD', 'US-CA', '2026-02-04', { sub: 2500, tax: 0, total: 2500 }, '2026-01-01T15:00:00.000Z', '2026-01-02T15:00:00.000Z')
  qline('cm-ql-converted-1', 'cm-quote-converted', 'cm-price-widget', 'Widget', 1, 2500)
  quote('cm-quote-expired', 'Q-0005', OKAFOR, 'expired', 'USD', null, '2025-12-20', { sub: 2500, tax: 0, total: 2500 }, '2025-12-10T15:00:00.000Z', null)
  qline('cm-ql-expired-1', 'cm-quote-expired', 'cm-price-widget', 'Widget', 1, 2500)

  // Invoices and lines. J6 invoices (inv-j6-*) are untouched.
  const invoice = (id: string, number: string, contactId: string, status: 'draft' | 'open' | 'paid', dueDate: string, t: { sub: number; tax: number; total: number; region?: string | null; quoteId?: string | null; issuedAt?: string | null }): void => {
    r.invoices.insert({
      ...EMPTY, id, number, contactId, companyId: null, status, dueDate, amountCents: t.total, currency: 'USD',
      subtotalCents: t.sub, taxCents: t.tax, region: t.region ?? null, quoteId: t.quoteId ?? null, issuedAt: t.issuedAt ?? null,
    })
  }
  const iline = (id: string, invoiceId: string, priceId: string, description: string, quantity: number, unitCents: number, taxCents: number): void => {
    r.invoiceLines.insert({ id, invoiceId, priceId, description, quantity, unitCents, taxCents })
  }
  invoice('cm-inv-draft', 'INV-1001', CHEN, 'draft', '2026-02-04', { sub: 4900, tax: 355, total: 5255, region: 'US-CA' })
  iline('cm-il-draft-1', 'cm-inv-draft', 'cm-price-support-monthly', 'Support plan', 1, 4900, 355)
  invoice('cm-inv-open', 'INV-1002', OKAFOR, 'open', '2026-02-10', { sub: 5000, tax: 0, total: 5000, issuedAt: '2026-01-02T15:00:00.000Z' })
  iline('cm-il-open-1', 'cm-inv-open', 'cm-price-widget', 'Widget', 2, 2500, 0)
  invoice('cm-inv-overdue', 'INV-1003', CHEN, 'open', '2025-12-26', { sub: 49000, tax: 0, total: 49000, issuedAt: '2025-12-10T15:00:00.000Z' })
  iline('cm-il-overdue-1', 'cm-inv-overdue', 'cm-price-support-yearly', 'Support plan (yearly)', 1, 49000, 0)
  invoice('cm-inv-from-quote', 'INV-1004', OMAR, 'draft', '2026-02-04', { sub: 2500, tax: 0, total: 2500, region: 'US-CA', quoteId: 'cm-quote-converted' })
  iline('cm-il-from-quote-1', 'cm-inv-from-quote', 'cm-price-widget', 'Widget', 1, 2500, 0)
  r.quotes.update('cm-quote-converted', 1, { invoiceId: 'cm-inv-from-quote' })
  invoice('cm-inv-paid', 'INV-1005', OKAFOR, 'paid', '2026-01-20', { sub: 5000, tax: 0, total: 5000, issuedAt: '2026-01-01T15:00:00.000Z' })
  iline('cm-il-paid-1', 'cm-inv-paid', 'cm-price-widget', 'Widget', 2, 2500, 0)

  // Payment requests, payments, allocations, receipt (all simulated local records)
  r.paymentRequests.insert({ id: 'cm-pr-open', invoiceId: 'cm-inv-open', contactId: OKAFOR, amountCents: 5000, currency: 'USD', status: 'open' })
  r.paymentRequests.insert({ id: 'cm-pr-cancelled', invoiceId: 'cm-inv-overdue', contactId: CHEN, amountCents: 10000, currency: 'USD', status: 'cancelled' })
  const pay = (id: string, contactId: string, amountCents: number, method: 'card' | 'bank' | 'cash', cardLast4: string | null, extra: { requestId?: string; failure?: [string, string] } = {}): void => {
    r.payments.insert({
      id, contactId, paymentRequestId: extra.requestId ?? null, amountCents, currency: 'USD', status: extra.failure ? 'failed' : 'succeeded',
      failureCode: extra.failure?.[0] ?? null, failureMessage: extra.failure?.[1] ?? null, method, cardLast4, idempotencyKey: null, paidAt: '2026-01-03T12:00:00.000Z',
    })
  }
  pay('cm-pay-ok', OKAFOR, 5000, 'card', '4242')
  pay('cm-pay-partial', CHEN, 20000, 'bank', null)
  pay('cm-pay-refunded', OMAR, 3000, 'cash', null)
  pay('cm-pay-failed', OKAFOR, 5000, 'card', '0002', { requestId: 'cm-pr-open', failure: ['card_declined', 'The card was declined (simulated).'] })
  r.paymentAllocations.insert({ id: 'cm-alloc-paid', paymentId: 'cm-pay-ok', invoiceId: 'cm-inv-paid', amountCents: 5000, removedAt: null })
  r.paymentAllocations.insert({ id: 'cm-alloc-overdue', paymentId: 'cm-pay-partial', invoiceId: 'cm-inv-overdue', amountCents: 20000, removedAt: null })
  r.receipts.insert({ id: 'cm-rcpt-ok', paymentId: 'cm-pay-ok', number: 'RCPT-0001', body: 'Receipt RCPT-0001: 5000 USD received from Sarah Okafor by card ending 4242.' })

  // Refunds
  const refund = (id: string, paymentId: string, amountCents: number, status: 'requested' | 'approved' | 'rejected' | 'executed', reason: string): void => {
    r.refunds.insert({
      id, paymentId, amountCents, status, reason,
      approvedBy: status === 'approved' || status === 'executed' ? 'u-rep-ana' : null,
      executedAt: status === 'executed' ? '2026-01-04T12:00:00.000Z' : null,
    })
  }
  refund('cm-refund-requested', 'cm-pay-partial', 1000, 'requested', 'Goodwill credit')
  refund('cm-refund-approved', 'cm-pay-partial', 500, 'approved', 'Billing error')
  refund('cm-refund-rejected', 'cm-pay-partial', 4000, 'rejected', 'Outside policy')
  refund('cm-refund-executed', 'cm-pay-ok', 2000, 'executed', 'One widget returned')
  refund('cm-refund-full', 'cm-pay-refunded', 3000, 'executed', 'Order cancelled')

  // Subscriptions
  const sub = (id: string, contactId: string, priceId: string, quantity: number, status: 'trialing' | 'active' | 'paused' | 'cancelled', x: { region?: string; trialEndsAt?: string; periodEnd: string; pausedAt?: string; cancelledAt?: string; couponId?: string }): void => {
    r.subscriptions.insert({
      id, contactId, priceId, quantity, status, region: x.region ?? null, trialEndsAt: x.trialEndsAt ?? null, currentPeriodEnd: x.periodEnd,
      pausedAt: x.pausedAt ?? null, cancelledAt: x.cancelledAt ?? null, couponId: x.couponId ?? null,
    })
  }
  sub('cm-sub-trialing', OKAFOR, 'cm-price-support-yearly', 1, 'trialing', { trialEndsAt: '2026-01-19', periodEnd: '2026-01-19' })
  sub('cm-sub-active', CHEN, 'cm-price-support-monthly', 3, 'active', { region: 'US-CA', periodEnd: '2026-02-01', couponId: 'cm-coupon-save10' })
  sub('cm-sub-paused', OMAR, 'cm-price-support-monthly', 1, 'paused', { periodEnd: '2026-01-20', pausedAt: '2026-01-04T12:00:00.000Z' })
  sub('cm-sub-cancelled', OKAFOR, 'cm-price-support-monthly', 1, 'cancelled', { periodEnd: '2025-12-31', cancelledAt: '2025-12-15T12:00:00.000Z' })

  // Orders and lines
  const order = (id: string, number: string, contactId: string, status: 'draft' | 'submitted' | 'cancelled' | 'fulfilled', region: string | null, t: { sub: number; disc?: number; tax: number; total: number }, x: { couponId?: string; shipping?: string; submittedAt?: string; fulfilledAt?: string } = {}): void => {
    r.orders.insert({
      id, number, contactId, status, currency: 'USD', region, couponId: x.couponId ?? null, shippingAddress: x.shipping ?? null,
      subtotalCents: t.sub, discountCents: t.disc ?? 0, taxCents: t.tax, totalCents: t.total, submittedAt: x.submittedAt ?? null, fulfilledAt: x.fulfilledAt ?? null,
    })
  }
  const oline = (id: string, orderId: string, variantId: string, quantity: number): void => {
    r.orderLines.insert({ id, orderId, variantId, priceId: 'cm-price-widget', quantity, unitCents: 2500 })
  }
  order('cm-order-draft', 'O-0001', CHEN, 'draft', 'US-CA', { sub: 5000, tax: 400, total: 5400 })
  oline('cm-ol-draft-1', 'cm-order-draft', 'cm-var-widget-l', 2)
  order('cm-order-submitted', 'O-0002', OMAR, 'submitted', 'US-CA', { sub: 5000, disc: 750, tax: 0, total: 4250 }, { couponId: 'cm-coupon-limit', shipping: ADDRESS, submittedAt: '2026-01-04T10:00:00.000Z' })
  oline('cm-ol-submitted-1', 'cm-order-submitted', 'cm-var-widget-s', 2)
  r.couponRedemptions.insert({ id: 'cm-redeem-1', couponId: 'cm-coupon-limit', orderId: 'cm-order-submitted', contactId: OMAR, redeemedAt: '2026-01-04T10:00:00.000Z' })
  order('cm-order-cancelled', 'O-0003', OKAFOR, 'cancelled', null, { sub: 2500, tax: 0, total: 2500 }, { submittedAt: '2026-01-02T10:00:00.000Z' })
  oline('cm-ol-cancelled-1', 'cm-order-cancelled', 'cm-var-widget-l', 1)
  order('cm-order-fulfilled', 'O-0004', CHEN, 'fulfilled', null, { sub: 2500, tax: 0, total: 2500 }, { shipping: ADDRESS, submittedAt: '2026-01-01T10:00:00.000Z', fulfilledAt: '2026-01-03T10:00:00.000Z' })
  oline('cm-ol-fulfilled-1', 'cm-order-fulfilled', 'cm-var-widget-l', 1)
}

export const COMMERCE_TABLES = [
  'products', 'product_variants', 'prices', 'quotes', 'quote_lines', 'invoice_lines', 'payment_requests', 'payments',
  'payment_allocations', 'receipts', 'subscriptions', 'coupons', 'coupon_products', 'coupon_redemptions', 'orders',
  'order_lines', 'refunds', 'tax_rules', 'tax_exemptions',
] as const
