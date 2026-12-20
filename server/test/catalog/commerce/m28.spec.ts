import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

describe('M28 invoices', () => {
  it('M28.A01 creates a draft invoice whose totals come from lines and tax', async () => {
    const h = commerceHarness()
    const out = await h.ok('M28.A01', { contactId: 'contact-sarah-chen', currency: 'USD', dueDate: '2026-02-20', region: 'US-CA', lines: [{ description: 'Setup', quantity: 2, unitCents: 1000, priceId: 'cm-price-support-monthly' }] })
    expect(out).toMatchObject({ status: 'draft', subtotalCents: 2000, taxCents: 145, totalCents: 2145 })
    expect(h.r.invoices.getOrThrow(out.id)).toMatchObject({ amountCents: 2145, companyId: 'co-acme' })
    expect(h.r.invoiceLines.list({ where: { invoiceId: out.id } })[0]?.taxCents).toBe(145)
  })
  it('M28.A01 rejects bad dates, negative prices and unknown contacts', async () => {
    const h = commerceHarness()
    await h.invalid('M28.A01', { contactId: 'contact-sarah-chen', currency: 'USD', dueDate: '20/02/2026' }, 'dueDate')
    await h.invalid('M28.A01', { contactId: 'contact-sarah-chen', currency: 'USD', dueDate: '2026-02-20', lines: [{ description: 'x', quantity: 1, unitCents: -1 }] }, 'lines.0.unitCents')
    await h.reason('M28.A01', { contactId: 'ghost', currency: 'USD', dueDate: '2026-02-20' }, 'not_found')
    await h.reason('M28.A01', { contactId: 'contact-sarah-chen', currency: 'USD', dueDate: '2026-02-20', lines: [{ description: 'x', quantity: 1, unitCents: 1, priceId: 'cm-price-widget-eur' }] }, 'currency_mismatch')
  })

  it('M28.A02 returns lines, allocations and the outstanding balance', async () => {
    const h = commerceHarness()
    expect(await h.ok('M28.A02', { invoiceId: 'cm-inv-overdue' })).toMatchObject({ totalCents: 49000, allocatedCents: 20000, balanceCents: 29000, status: 'open' })
    expect(await h.ok('M28.A02', { invoiceId: 'cm-inv-paid' })).toMatchObject({ balanceCents: 0, status: 'paid' })
    expect(await h.ok('M28.A02', { invoiceId: 'inv-j6-d16-paid' })).toMatchObject({ balanceCents: 0, lines: [] })
  })
  it('M28.A02 rejects a missing id and an unknown invoice', async () => {
    const h = commerceHarness()
    await h.invalid('M28.A02', {}, 'invoiceId')
    await h.reason('M28.A02', { invoiceId: 'ghost' }, 'not_found')
  })

  it('M28.A03 filters by status, contact and due date, and empty is not an error', async () => {
    const h = commerceHarness()
    const ids = (await h.ok('M28.A03', { status: 'draft' })).items.map((i: { id: string }) => i.id)
    expect(ids).toEqual(expect.arrayContaining(['cm-inv-draft', 'cm-inv-from-quote', 'inv-j6-d16-draft']))
    expect((await h.ok('M28.A03', { contactId: 'contact-sarah-chen', dueBefore: '2026-01-01' })).items.map((i: { id: string }) => i.id)).toEqual(['cm-inv-overdue'])
    expect(await h.ok('M28.A03', { contactId: 'contact-unique-omar', status: 'open' })).toEqual({ items: [], total: 0 })
  })
  it('M28.A03 rejects an unknown status and a bad date', async () => {
    const h = commerceHarness()
    await h.invalid('M28.A03', { status: 'late' }, 'status')
    await h.invalid('M28.A03', { dueBefore: 'x' }, 'dueBefore')
  })

  it('M28.A04 adds a line to a draft and recomputes tax', async () => {
    const h = commerceHarness()
    const out = await h.ok('M28.A04', { invoiceId: 'cm-inv-draft', description: 'Training', quantity: 1, unitCents: 1000 })
    expect(out).toMatchObject({ subtotalCents: 5900, taxCents: 428, totalCents: 6328 })
    expect(h.r.invoices.getOrThrow('cm-inv-draft').amountCents).toBe(6328)
    expect(h.r.invoiceLines.count({ invoiceId: 'cm-inv-draft' })).toBe(2)
  })
  it('M28.A04 rejects bad quantity and non-draft invoices', async () => {
    const h = commerceHarness()
    await h.invalid('M28.A04', { invoiceId: 'cm-inv-draft', description: 'x', quantity: 0, unitCents: 1 }, 'quantity')
    await h.reason('M28.A04', { invoiceId: 'cm-inv-open', description: 'x', quantity: 1, unitCents: 1 }, 'invalid_state')
  })

  it('M28.A05 updates the discount of a draft and recomputes', async () => {
    const h = commerceHarness()
    expect(await h.ok('M28.A05', { invoiceId: 'cm-inv-draft', discountCents: 900, notes: 'Loyalty' })).toMatchObject({ discountCents: 900, taxCents: 290, totalCents: 4290 })
    expect(h.r.invoices.getOrThrow('cm-inv-draft')).toMatchObject({ notes: 'Loyalty', amountCents: 4290 })
  })
  it('M28.A05 rejects empty updates, negative discounts and open invoices', async () => {
    const h = commerceHarness()
    await h.reason('M28.A05', { invoiceId: 'cm-inv-draft' }, 'invalid_input')
    await h.invalid('M28.A05', { invoiceId: 'cm-inv-draft', discountCents: -1 }, 'discountCents')
    await h.reason('M28.A05', { invoiceId: 'cm-inv-open', notes: 'x' }, 'invalid_state')
  })

  it('M28.A06 changes the due date of an open invoice', async () => {
    const h = commerceHarness()
    await h.ok('M28.A06', { invoiceId: 'cm-inv-open', dueDate: '2026-03-01' })
    expect(h.r.invoices.getOrThrow('cm-inv-open').dueDate).toBe('2026-03-01')
  })
  it('M28.A06 rejects bad dates and settled invoices', async () => {
    const h = commerceHarness()
    await h.invalid('M28.A06', { invoiceId: 'cm-inv-open', dueDate: '2026-02-30x' }, 'dueDate')
    await h.reason('M28.A06', { invoiceId: 'cm-inv-paid', dueDate: '2026-03-01' }, 'invalid_state')
  })

  it('M28.A07 issues a draft and records a local email only', async () => {
    const h = commerceHarness()
    const out = await h.ok('M28.A07', { invoiceId: 'cm-inv-draft' })
    expect(out.status).toBe('open')
    expect(h.r.invoices.getOrThrow('cm-inv-draft')).toMatchObject({ status: 'open', issuedAt: '2026-01-05T09:00:00.000Z' })
    expect(h.r.emails.getOrThrow(out.emailId)).toMatchObject({ invoiceId: 'cm-inv-draft', status: 'sent' })
  })
  it('M28.A07 rejects empty drafts and invoices that are not drafts', async () => {
    const h = commerceHarness()
    const empty = await h.ok('M28.A01', { contactId: 'contact-sarah-chen', currency: 'USD', dueDate: '2026-02-20' })
    await h.reason('M28.A07', { invoiceId: empty.id }, 'invalid_state')
    await h.reason('M28.A07', { invoiceId: 'cm-inv-open' }, 'invalid_state')
    await h.invalid('M28.A07', { invoiceId: 7 }, 'invoiceId')
  })

  it('M28.A08 records a reminder with the workspace template', async () => {
    const h = commerceHarness()
    const out = await h.ok('M28.A08', { invoiceId: 'cm-inv-open' })
    expect(out).toMatchObject({ balanceCents: 5000, remindersSent: 1 })
    expect(h.r.emails.getOrThrow(out.emailId)).toMatchObject({ kind: 'reminder', status: 'sent', templateId: 'tpl-invoice-reminder', invoiceId: 'cm-inv-open' })
  })
  it('M28.A08 rejects drafts, paid invoices and missing ids', async () => {
    const h = commerceHarness()
    await h.reason('M28.A08', { invoiceId: 'cm-inv-draft' }, 'invalid_state')
    await h.reason('M28.A08', { invoiceId: 'cm-inv-paid' }, 'invalid_state')
    await h.invalid('M28.A08', {}, 'invoiceId')
  })

  it('M28.A09 voids an unpaid invoice', async () => {
    const h = commerceHarness()
    await h.ok('M28.A09', { invoiceId: 'cm-inv-draft' })
    expect(h.r.invoices.getOrThrow('cm-inv-draft')).toMatchObject({ status: 'void', voidedAt: '2026-01-05T09:00:00.000Z' })
  })
  it('M28.A09 rejects invoices with allocations, paid and void ones', async () => {
    const h = commerceHarness()
    await h.reason('M28.A09', { invoiceId: 'cm-inv-overdue' }, 'invalid_state')
    await h.reason('M28.A09', { invoiceId: 'cm-inv-paid' }, 'invalid_state')
    await h.reason('M28.A09', { invoiceId: 'inv-j6-d16-void' }, 'invalid_state')
    await h.invalid('M28.A09', { invoiceId: '' }, 'invoiceId')
  })

  it('M28.A10 matches the J6 query and adds balances', async () => {
    const h = commerceHarness()
    const out = await h.ok('M28.A10', { moreThanDays: 15, limit: 50 })
    const expected = h.r.queries.overdueInvoices({ moreThanDays: 15, now: new Date('2026-01-05T09:00:00.000Z') }).map((i) => i.id)
    expect(out.items.map((i: { id: string }) => i.id).sort()).toEqual(expected.sort())
    expect(out.items.every((i: { daysOverdue: number }) => i.daysOverdue > 15)).toBe(true)
    const all = await h.ok('M28.A10', { limit: 50 })
    expect(all.items.find((i: { id: string }) => i.id === 'cm-inv-overdue')).toMatchObject({ daysOverdue: 10, balanceCents: 29000 })
  })
  it('M28.A10 rejects negative thresholds', async () => {
    await commerceHarness().invalid('M28.A10', { moreThanDays: -1 }, 'moreThanDays')
  })
})
