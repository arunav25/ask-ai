import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

describe('M27 quotes', () => {
  it('M27.A01 creates a quote with tax from lines', async () => {
    const h = commerceHarness()
    const out = await h.ok('M27.A01', { contactId: 'contact-sarah-chen', currency: 'USD', expiresAt: '2026-02-01', region: 'US-CA', lines: [{ priceId: 'cm-price-widget', quantity: 2 }] })
    expect(out).toMatchObject({ status: 'draft', subtotalCents: 5000, taxCents: 400, totalCents: 5400, number: 'Q-0006' })
    expect(h.r.quoteLines.count({ quoteId: out.id })).toBe(1)
  })
  it('M27.A01 rejects bad input, wrong currency and unknown contacts', async () => {
    const h = commerceHarness()
    await h.invalid('M27.A01', { contactId: 'contact-sarah-chen', currency: 'USD', expiresAt: 'tomorrow' }, 'expiresAt')
    await h.invalid('M27.A01', { contactId: 'contact-sarah-chen', currency: 'USD', expiresAt: '2026-02-01', lines: [{ priceId: 'cm-price-widget', quantity: 0 }] }, 'lines.0.quantity')
    await h.reason('M27.A01', { contactId: 'contact-sarah-chen', currency: 'EUR', expiresAt: '2026-02-01', lines: [{ priceId: 'cm-price-widget', quantity: 1 }] }, 'currency_mismatch')
    await h.reason('M27.A01', { contactId: 'ghost', currency: 'USD', expiresAt: '2026-02-01' }, 'not_found')
    await h.reason('M27.A01', { contactId: 'contact-sarah-chen', currency: 'USD', expiresAt: '2025-01-01' }, 'invalid_input')
  })

  it('M27.A02 returns the quote with lines and contact name', async () => {
    const out = await commerceHarness().ok('M27.A02', { quoteId: 'cm-quote-accepted' })
    expect(out).toMatchObject({ contactName: 'Sarah Chen', totalCents: 14189, discountCents: 1470, taxCents: 959 })
    expect(out.lines).toHaveLength(1)
  })
  it('M27.A02 rejects a missing id and an unknown quote', async () => {
    const h = commerceHarness()
    await h.invalid('M27.A02', {}, 'quoteId')
    await h.reason('M27.A02', { quoteId: 'ghost' }, 'not_found')
  })

  it('M27.A03 filters by status and contact, and returns empty lists', async () => {
    const h = commerceHarness()
    expect((await h.ok('M27.A03', { status: 'sent' })).items.map((q: { id: string }) => q.id)).toEqual(['cm-quote-sent'])
    expect((await h.ok('M27.A03', { contactId: 'contact-sarah-chen' })).total).toBe(2)
    expect(await h.ok('M27.A03', { contactId: 'contact-unique-omar', status: 'draft' })).toEqual({ items: [], total: 0 })
  })
  it('M27.A03 rejects an unknown status', async () => {
    await commerceHarness().invalid('M27.A03', { status: 'bogus' }, 'status')
  })

  it('M27.A04 adds a line and recomputes totals', async () => {
    const h = commerceHarness()
    const out = await h.ok('M27.A04', { quoteId: 'cm-quote-draft', priceId: 'cm-price-support-monthly', quantity: 1 })
    expect(out).toMatchObject({ subtotalCents: 14900, taxCents: 1155, totalCents: 16055 })
    expect(h.r.quotes.getOrThrow('cm-quote-draft')).toMatchObject({ totalCents: 16055, version: 2 })
    expect(h.r.quoteLines.getOrThrow(out.lineId).unitCents).toBe(4900)
  })
  it('M27.A04 rejects bad quantity, sent quotes and archived prices', async () => {
    const h = commerceHarness()
    await h.invalid('M27.A04', { quoteId: 'cm-quote-draft', priceId: 'cm-price-widget', quantity: 0 }, 'quantity')
    await h.reason('M27.A04', { quoteId: 'cm-quote-sent', priceId: 'cm-price-widget-eur', quantity: 1 }, 'invalid_state')
    await h.reason('M27.A04', { quoteId: 'cm-quote-draft', priceId: 'cm-price-widget-launch', quantity: 1 }, 'archived')
  })

  it('M27.A05 updates a line and recomputes', async () => {
    const h = commerceHarness()
    const out = await h.ok('M27.A05', { quoteId: 'cm-quote-draft', lineId: 'cm-ql-draft-1', quantity: 5 })
    expect(out).toMatchObject({ subtotalCents: 12500, taxCents: 1000, totalCents: 13500, line: { quantity: 5 } })
    expect(h.r.quoteLines.getOrThrow('cm-ql-draft-1').quantity).toBe(5)
  })
  it('M27.A05 rejects bad quantity, foreign lines and empty updates', async () => {
    const h = commerceHarness()
    await h.invalid('M27.A05', { quoteId: 'cm-quote-draft', lineId: 'cm-ql-draft-1', quantity: 0 }, 'quantity')
    await h.reason('M27.A05', { quoteId: 'cm-quote-draft', lineId: 'cm-ql-sent-1', quantity: 1 }, 'not_found')
    await h.reason('M27.A05', { quoteId: 'cm-quote-draft', lineId: 'cm-ql-draft-1' }, 'invalid_input')
  })

  it('M27.A06 moves the expiry date', async () => {
    const h = commerceHarness()
    await h.ok('M27.A06', { quoteId: 'cm-quote-sent', expiresAt: '2026-03-01' })
    expect(h.r.quotes.getOrThrow('cm-quote-sent').expiresAt).toBe('2026-03-01')
  })
  it('M27.A06 rejects bad dates, past dates and closed quotes', async () => {
    const h = commerceHarness()
    await h.invalid('M27.A06', { quoteId: 'cm-quote-sent', expiresAt: '2026-13-40' }, 'expiresAt')
    await h.reason('M27.A06', { quoteId: 'cm-quote-sent', expiresAt: '2025-12-31' }, 'invalid_input')
    await h.reason('M27.A06', { quoteId: 'cm-quote-accepted', expiresAt: '2026-03-01' }, 'invalid_state')
  })

  it('M27.A07 applies percent and fixed discounts and clamps to the subtotal', async () => {
    const h = commerceHarness()
    expect(await h.ok('M27.A07', { quoteId: 'cm-quote-draft', kind: 'percent', value: 1000 })).toMatchObject({ discountCents: 1000, taxCents: 720, totalCents: 9720 })
    expect(await h.ok('M27.A07', { quoteId: 'cm-quote-draft', kind: 'fixed', value: 20000 })).toMatchObject({ discountCents: 10000, taxCents: 0, totalCents: 0 })
    expect(h.r.quotes.getOrThrow('cm-quote-draft')).toMatchObject({ discountKind: 'fixed', discountValue: 20000 })
  })
  it('M27.A07 rejects percentages above 100% and unknown kinds', async () => {
    const h = commerceHarness()
    await h.reason('M27.A07', { quoteId: 'cm-quote-draft', kind: 'percent', value: 10001 }, 'invalid_input')
    await h.invalid('M27.A07', { quoteId: 'cm-quote-draft', kind: 'bogus', value: 1 }, 'kind')
    await h.reason('M27.A07', { quoteId: 'cm-quote-sent', kind: 'percent', value: 100 }, 'invalid_state')
  })

  it('M27.A08 sends a draft quote and records a local email only', async () => {
    const h = commerceHarness()
    const out = await h.ok('M27.A08', { quoteId: 'cm-quote-draft' })
    expect(out.status).toBe('sent')
    expect(h.r.quotes.getOrThrow('cm-quote-draft')).toMatchObject({ status: 'sent', sentAt: '2026-01-05T09:00:00.000Z' })
    expect(h.r.emails.getOrThrow(out.emailId)).toMatchObject({ subject: 'Quote Q-0001', status: 'sent', contactId: 'contact-sarah-chen' })
  })
  it('M27.A08 rejects empty, repeated and expired quotes', async () => {
    const h = commerceHarness()
    const empty = await h.ok('M27.A01', { contactId: 'contact-sarah-chen', currency: 'USD', expiresAt: '2026-02-01' })
    await h.reason('M27.A08', { quoteId: empty.id }, 'invalid_state')
    await h.reason('M27.A08', { quoteId: 'cm-quote-sent' }, 'invalid_state')
    h.at('2026-03-01T12:00:00.000Z')
    await h.reason('M27.A08', { quoteId: 'cm-quote-draft' }, 'expired')
    await h.invalid('M27.A08', {}, 'quoteId')
  })

  it('M27.A09 records acceptance of a sent quote', async () => {
    const h = commerceHarness()
    await h.ok('M27.A09', { quoteId: 'cm-quote-sent' })
    expect(h.r.quotes.getOrThrow('cm-quote-sent')).toMatchObject({ status: 'accepted', acceptedAt: '2026-01-05T09:00:00.000Z' })
  })
  it('M27.A09 rejects drafts, and quotes past their expiry at the instant', async () => {
    const h = commerceHarness()
    await h.reason('M27.A09', { quoteId: 'cm-quote-draft' }, 'invalid_state')
    h.at('2026-02-05T05:00:00.000Z')
    await h.reason('M27.A09', { quoteId: 'cm-quote-sent' }, 'expired')
    await h.invalid('M27.A09', { quoteId: '' }, 'quoteId')
  })

  it('M27.A10 converts an accepted quote into one linked invoice with matching totals', async () => {
    const h = commerceHarness()
    const out = await h.ok('M27.A10', { quoteId: 'cm-quote-accepted', dueDate: '2026-02-20' })
    expect(out).toMatchObject({ totalCents: 14189, taxCents: 959, quoteStatus: 'converted' })
    expect(h.r.invoices.getOrThrow(out.invoiceId)).toMatchObject({ status: 'draft', quoteId: 'cm-quote-accepted', amountCents: 14189, discountCents: 1470, dueDate: '2026-02-20' })
    expect(h.r.invoiceLines.count({ invoiceId: out.invoiceId })).toBe(1)
    expect(h.r.quotes.getOrThrow('cm-quote-accepted')).toMatchObject({ status: 'converted', invoiceId: out.invoiceId })
  })
  it('M27.A10 refuses a second conversion and non-accepted quotes', async () => {
    const h = commerceHarness()
    await h.ok('M27.A10', { quoteId: 'cm-quote-accepted' })
    await h.reason('M27.A10', { quoteId: 'cm-quote-accepted' }, 'already_converted')
    await h.reason('M27.A10', { quoteId: 'cm-quote-converted' }, 'already_converted')
    await h.reason('M27.A10', { quoteId: 'cm-quote-draft' }, 'invalid_state')
    await h.reason('M27.A10', { quoteId: 'cm-quote-expired' }, 'invalid_state')
    await h.invalid('M27.A10', { quoteId: 'cm-quote-accepted', dueDate: 'soon' }, 'dueDate')
  })
})
