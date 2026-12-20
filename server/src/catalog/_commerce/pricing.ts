/** Read-side joins and totals shared by several modules. They take repos and never import a module's handlers. */
import type { Coupon, Payment } from "../../domain/commerce.js"
import type { Invoice } from '../../domain/types.js'
import type { Db } from '../../storage/db.js'
import type { Repos } from '../../storage/repos/index.js'
import { allocate, applyDiscount, type DiscountSpec } from './money.js'
import { computeTax, pickTaxRule } from './tax.js'
import type { Kit } from './kit.js'

// ---------- tax-aware document totals ----------

export interface PricedLine {
  priceId: string | null
  quantity: number
  unitCents: number
  /** Weight for the discount. Defaults to eligible. */
  eligible?: boolean
}
export interface DocumentTotals {
  subtotalCents: number
  discountCents: number
  taxCents: number
  totalCents: number
  lineTaxCents: number[]
}

export function isExempt(r: Repos, contactId: string | null, today: string): boolean {
  if (!contactId) return false
  const e = r.taxExemptions.find({ contactId })
  return !!e && (e.validTo === null || e.validTo >= today)
}

export function categoryOfPrice(r: Repos, priceId: string | null): string | null {
  if (!priceId) return null
  const price = r.prices.get(priceId)
  return price ? (r.products.get(price.productId)?.taxCategory ?? null) : null
}

/**
 * Tax is computed per line after the discount. The discount is spread over eligible lines by line subtotal.
 * Inclusive rules keep the line total and split out the tax. Exclusive rules add tax on top.
 */
export function priceDocument(
  k: Pick<Kit, 'r' | 'today'>,
  doc: { lines: readonly PricedLine[]; discountCents: number; region: string | null; contactId: string | null },
): DocumentTotals {
  const { r } = k
  const lineSubs = doc.lines.map((l) => l.quantity * l.unitCents)
  const subtotal = lineSubs.reduce((a, b) => a + b, 0)
  const eligibleSubs = doc.lines.map((l, i) => (l.eligible === false ? 0 : (lineSubs[i] ?? 0)))
  const discount = Math.min(doc.discountCents, eligibleSubs.reduce((a, b) => a + b, 0))
  const discounts = allocate(discount, eligibleSubs)
  const rules = doc.region ? r.taxRules.list({ where: { active: true } }) : []
  const exempt = isExempt(r, doc.contactId, k.today)
  let tax = 0
  let total = 0
  const lineTaxCents = doc.lines.map((l, i) => {
    const taxable = (lineSubs[i] ?? 0) - (discounts[i] ?? 0)
    const res = computeTax(taxable, pickTaxRule(rules, doc.region, categoryOfPrice(r, l.priceId)), exempt)
    tax += res.taxCents
    total += res.grossCents
    return res.taxCents
  })
  return { subtotalCents: subtotal, discountCents: discount, taxCents: tax, totalCents: total, lineTaxCents }
}

export function quoteDiscountSpec(q: { discountKind: 'percent' | 'fixed' | null; discountValue: number }): DiscountSpec | null {
  return q.discountKind ? { kind: q.discountKind, value: q.discountValue } : null
}

/** Recompute stored quote totals from its lines. */
export function recomputeQuote(k: Kit, quoteId: string) {
  const q = k.r.quotes.getOrThrow(quoteId)
  const lines = k.r.quoteLines.list({ where: { quoteId }, orderBy: 'createdAt' })
  const sub = lines.reduce((a, l) => a + l.quantity * l.unitCents, 0)
  const discountCents = applyDiscount(sub, quoteDiscountSpec(q))
  const t = priceDocument(k, { lines, discountCents, region: q.region, contactId: q.contactId })
  return k.r.quotes.update(q.id, q.version, {
    subtotalCents: t.subtotalCents,
    discountCents: t.discountCents,
    taxCents: t.taxCents,
    totalCents: t.totalCents,
  })
}

/** Recompute stored invoice totals and line tax from its lines. Legacy invoices without lines are left alone. */
export function recomputeInvoice(k: Kit, invoiceId: string): Invoice {
  const inv = k.r.invoices.getOrThrow(invoiceId)
  const lines = k.r.invoiceLines.list({ where: { invoiceId }, orderBy: 'createdAt' })
  if (lines.length === 0) return inv
  const t = priceDocument(k, { lines, discountCents: inv.discountCents, region: inv.region, contactId: inv.contactId })
  lines.forEach((l, i) => {
    const tc = t.lineTaxCents[i] ?? 0
    if (l.taxCents !== tc) k.r.invoiceLines.update(l.id, l.version, { taxCents: tc })
  })
  return k.r.invoices.update(inv.id, inv.version, {
    subtotalCents: t.subtotalCents,
    discountCents: t.discountCents,
    taxCents: t.taxCents,
    amountCents: t.totalCents,
  })
}

// ---------- balances ----------

export function allocatedToInvoice(r: Repos, invoiceId: string): number {
  return r.paymentAllocations.list({ where: { invoiceId, removedAt: null } }).reduce((a, x) => a + x.amountCents, 0)
}

/**
 * A paid invoice that never had any allocation row (removed ones count) is legacy seed data and has nothing outstanding.
 * A void invoice owes nothing.
 */
export function invoiceBalance(r: Repos, inv: Invoice): { totalCents: number; allocatedCents: number; balanceCents: number } {
  const allocated = allocatedToInvoice(r, inv.id)
  if (inv.status === 'void' || (inv.status === 'paid' && r.paymentAllocations.count({ invoiceId: inv.id }) === 0)) {
    return { totalCents: inv.amountCents, allocatedCents: allocated, balanceCents: 0 }
  }
  return { totalCents: inv.amountCents, allocatedCents: allocated, balanceCents: Math.max(0, inv.amountCents - allocated) }
}

export function paymentRemainder(r: Repos, payment: Payment): { amountCents: number; allocatedCents: number; remainderCents: number } {
  const allocated = r.paymentAllocations.list({ where: { paymentId: payment.id, removedAt: null } }).reduce((a, x) => a + x.amountCents, 0)
  return { amountCents: payment.amountCents, allocatedCents: allocated, remainderCents: payment.amountCents - allocated }
}

/** Refunds in requested, approved or executed state hold part of the payment. Rejected ones do not. */
export function refundableBalance(r: Repos, payment: Payment, excludeRefundId?: string) {
  const refunds = r.refunds.list({ where: { paymentId: payment.id } }).filter((x) => x.id !== excludeRefundId && x.status !== 'rejected')
  const committed = refunds.reduce((a, x) => a + x.amountCents, 0)
  const executed = refunds.filter((x) => x.status === 'executed').reduce((a, x) => a + x.amountCents, 0)
  return {
    amountCents: payment.amountCents,
    committedCents: committed,
    executedCents: executed,
    balanceCents: payment.status === 'succeeded' ? Math.max(0, payment.amountCents - committed) : 0,
  }
}

// ---------- coupons ----------

export type CouponCheck =
  | { valid: true; discountCents: number }
  | { valid: false; reason: 'inactive' | 'not_started' | 'expired' | 'limit_reached' | 'product_not_eligible' | 'currency_mismatch'; discountCents: 0 }

/** Redemptions on orders that were not cancelled. */
export function redemptionCount(db: Db, workspaceId: string, couponId: string): number {
  return (
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM coupon_redemptions cr JOIN orders o ON o.id = cr.order_id
       WHERE cr.coupon_id = ? AND cr.workspace_id = ? AND o.status <> 'cancelled'`,
      couponId,
      workspaceId,
    )?.n ?? 0
  )
}

/**
 * Window is half-open: [validFrom, validTo). With a product restriction, only listed products count toward the discount base.
 * `lines` carry the product and subtotal of each line.
 */
export function validateCoupon(
  k: Kit,
  coupon: Coupon,
  doc: { currency: string; lines: ReadonlyArray<{ productId: string; subtotalCents: number }> },
  opts: { checkLimit?: boolean; ignoreOrderId?: string } = {},
): CouponCheck & { eligibleProductIds: string[] } {
  const bad = (reason: Extract<CouponCheck, { valid: false }>['reason']) => ({ valid: false as const, reason, discountCents: 0 as const, eligibleProductIds: [] })
  const t = k.now.getTime()
  if (!coupon.active) return bad('inactive')
  if (coupon.validFrom && t < Date.parse(coupon.validFrom)) return bad('not_started')
  if (coupon.validTo && t >= Date.parse(coupon.validTo)) return bad('expired')
  if (coupon.kind === 'fixed' && coupon.currency !== doc.currency) return bad('currency_mismatch')
  if (opts.checkLimit !== false && coupon.maxRedemptions !== null) {
    let used = redemptionCount(k.ctx.storage, k.ctx.workspace.id, coupon.id)
    if (opts.ignoreOrderId && k.r.couponRedemptions.find({ couponId: coupon.id, orderId: opts.ignoreOrderId })) used -= 1
    if (used >= coupon.maxRedemptions) return bad('limit_reached')
  }
  const restricted = k.r.couponProducts.list({ where: { couponId: coupon.id } }).map((x) => x.productId)
  const eligible = doc.lines.filter((l) => restricted.length === 0 || restricted.includes(l.productId))
  if (eligible.length === 0 && doc.lines.length > 0) return bad('product_not_eligible')
  const base = eligible.reduce((a, l) => a + l.subtotalCents, 0)
  const discountCents = applyDiscount(base, coupon.kind === 'percent' ? { kind: 'percent', value: coupon.valueBps } : { kind: 'fixed', value: coupon.valueCents })
  return { valid: true, discountCents, eligibleProductIds: [...new Set(eligible.map((l) => l.productId))] }
}
