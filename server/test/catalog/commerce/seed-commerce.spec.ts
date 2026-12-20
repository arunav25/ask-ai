import { describe, expect, it } from 'vitest'
import { makeKit } from '../../../src/catalog/_commerce/kit.js'
import { invoiceBalance, paymentRemainder, priceDocument, quoteDiscountSpec, refundableBalance } from '../../../src/catalog/_commerce/pricing.js'
import { applyDiscount } from '../../../src/catalog/_commerce/money.js'
import { createExecutionContext } from '../../../src/registry/index.js'
import { fixedClock } from '../../../src/runtime.js'
import { SEED_CLOCK_ISO, SEED_TIMEZONE } from '../../../src/storage/fixtures/index.js'
import { COMMERCE_TABLES } from '../../../src/storage/fixtures/commerce.js'
import { openDb } from '../../../src/storage/db.js'
import { resetDataDir, seedDataDir } from '../../../src/storage/seed.js'
import { stateHash } from '../../../src/storage/stateHash.js'
import { seededDb, tempDir } from '../../helpers.js'

const hashOf = (dir: string): string => {
  const db = openDb(dir)
  try {
    return stateHash(db)
  } finally {
    db.close()
  }
}

describe('commerce seed', () => {
  it('is deterministic across two seeds and restored by reset after mutations', () => {
    const a = tempDir()
    const b = tempDir()
    seedDataDir(a)
    seedDataDir(b)
    expect(hashOf(a)).toBe(hashOf(b))
    const seeded = hashOf(a)
    const db = openDb(a)
    db.run("UPDATE products SET name = 'changed' WHERE id = 'cm-prod-widget'")
    db.run("DELETE FROM refunds WHERE id = 'cm-refund-requested'")
    db.close()
    expect(hashOf(a)).not.toBe(seeded)
    resetDataDir(a)
    expect(hashOf(a)).toBe(seeded)
    seedDataDir(a)
    expect(hashOf(a)).toBe(seeded)
  })

  it('links only to existing rows, fills every table and keeps edge cases', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    for (const t of COMMERCE_TABLES) expect(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n, t).toBeGreaterThan(0)
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM invoices WHERE id LIKE 'inv-j6-%'")?.n).toBe(11)
    expect(db.get("SELECT 1 FROM product_variants WHERE reserved = on_hand AND reserved > 0")).toBeTruthy()
    expect(db.get("SELECT 1 FROM coupons WHERE valid_to < '2026-01-05'")).toBeTruthy()
    expect(db.get("SELECT 1 FROM subscriptions WHERE status = 'paused'")).toBeTruthy()
    expect(db.get("SELECT 1 FROM payments WHERE status = 'failed' AND failure_code IS NOT NULL")).toBeTruthy()
    expect(db.get("SELECT 1 FROM tax_rules WHERE active = 0")).toBeTruthy()
  })

  it('stores totals that match the pricing code, and balances that match the allocations', () => {
    const { db } = seededDb()
    const ctx = createExecutionContext({ storage: db, clock: fixedClock(SEED_CLOCK_ISO), requestId: 'seed-check', workspace: { id: 'default', timezone: SEED_TIMEZONE } })
    const k = makeKit(ctx)
    for (const q of k.r.quotes.list()) {
      const lines = k.r.quoteLines.list({ where: { quoteId: q.id } })
      const sub = lines.reduce((a, l) => a + l.quantity * l.unitCents, 0)
      const t = priceDocument(k, { lines, discountCents: applyDiscount(sub, quoteDiscountSpec(q)), region: q.region, contactId: q.contactId })
      expect({ id: q.id, sub: q.subtotalCents, disc: q.discountCents, tax: q.taxCents, total: q.totalCents }).toEqual({ id: q.id, sub: t.subtotalCents, disc: t.discountCents, tax: t.taxCents, total: t.totalCents })
    }
    for (const inv of k.r.invoices.list().filter((i) => !i.id.startsWith('inv-j6-'))) {
      const lines = k.r.invoiceLines.list({ where: { invoiceId: inv.id } })
      const t = priceDocument(k, { lines, discountCents: inv.discountCents, region: inv.region, contactId: inv.contactId })
      expect({ id: inv.id, tax: inv.taxCents, total: inv.amountCents }).toEqual({ id: inv.id, tax: t.taxCents, total: t.totalCents })
    }
    for (const o of k.r.orders.list()) {
      const lines = k.r.orderLines.list({ where: { orderId: o.id } })
      const t = priceDocument(k, { lines, discountCents: o.discountCents, region: o.region, contactId: o.contactId })
      expect({ id: o.id, sub: o.subtotalCents, tax: o.taxCents, total: o.totalCents }).toEqual({ id: o.id, sub: t.subtotalCents, tax: t.taxCents, total: t.totalCents })
    }
    expect(invoiceBalance(k.r, k.r.invoices.getOrThrow('cm-inv-overdue')).balanceCents).toBe(29000)
    expect(paymentRemainder(k.r, k.r.payments.getOrThrow('cm-pay-partial')).remainderCents).toBe(0)
    expect(refundableBalance(k.r, k.r.payments.getOrThrow('cm-pay-refunded')).balanceCents).toBe(0)
    // reserved stock equals the lines of submitted orders
    const reserved = db.get<{ n: number }>('SELECT COALESCE(SUM(reserved), 0) AS n FROM product_variants')?.n
    const held = db.get<{ n: number }>("SELECT COALESCE(SUM(quantity), 0) AS n FROM order_lines ol JOIN orders o ON o.id = ol.order_id WHERE o.status = 'submitted'")?.n
    expect(reserved).toBe((held ?? 0) + 5) // +5 for the sold-out variant
  })
})
