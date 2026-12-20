import { z } from 'zod'
import type { Quote, QuoteLine } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { type Kit, commerceAction, guard, nextNumber, patch } from './_commerce/kit.js'
import { plusDays } from './_commerce/dates.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { recomputeInvoice, recomputeQuote } from './_commerce/pricing.js'
import { Cents, Currency, ExpectedVersion, Id, IsoDate, Name, Qty, Region } from './_commerce/schemas.js'
import { money, recordSentEmail, sellablePrice } from './_commerce/shared.js'
import { QUOTE_NEXT, assertTransition } from './_commerce/states.js'

const Status = z.enum(['draft', 'sent', 'accepted', 'expired', 'converted'])
const QuoteOut = z.object({
  id: z.string(),
  version: z.number().int(),
  number: z.string(),
  contactId: z.string(),
  status: Status,
  currency: z.string(),
  region: z.string().nullable(),
  expiresAt: z.string(),
  subtotalCents: z.number().int(),
  discountCents: z.number().int(),
  taxCents: z.number().int(),
  totalCents: z.number().int(),
  invoiceId: z.string().nullable(),
})
const LineOut = z.object({ id: z.string(), priceId: z.string(), description: z.string(), quantity: z.number().int(), unitCents: z.number().int() })
const quote = (q: Quote) => ({
  id: q.id, version: q.version, number: q.number, contactId: q.contactId, status: q.status, currency: q.currency, region: q.region, expiresAt: q.expiresAt,
  subtotalCents: q.subtotalCents, discountCents: q.discountCents, taxCents: q.taxCents, totalCents: q.totalCents, invoiceId: q.invoiceId,
})
const line = (l: QuoteLine) => ({ id: l.id, priceId: l.priceId, description: l.description, quantity: l.quantity, unitCents: l.unitCents })
const LineIn = z.object({ priceId: Id, quantity: Qty, description: Name.optional() })

function addLine(k: Kit, q: Quote, l: z.output<typeof LineIn>): string {
  const price = sellablePrice(k, l.priceId, q.currency)
  const product = k.r.products.getOrThrow(price.productId)
  return k.r.quoteLines.insert({ id: k.newId('ql'), quoteId: q.id, priceId: price.id, description: l.description ?? `${product.name} (${price.label})`, quantity: l.quantity, unitCents: price.amountCents }).id
}
function draft(q: Quote): void {
  if (q.status !== 'draft') fail('invalid_state', 'Only a draft quote can be edited.', { entity: 'quote', id: q.id, status: q.status })
}
/** A quote past its expiry date cannot be sent or accepted. */
function notExpired(k: Kit, q: Quote): void {
  if (q.expiresAt < k.today) fail('expired', 'The quote has passed its expiry date.', { entity: 'quote', id: q.id, expiresAt: q.expiresAt })
}

export default defineModule({
  id: 'M27',
  name: 'Quotes',
  description: 'Prepare proposed purchases for customer acceptance.',
  actions: [
    commerceAction({
      id: 'M27.A01',
      name: 'Create quote',
      description: 'Create a draft quote for a contact with optional lines. Totals include tax for the region.',
      input: z.object({ contactId: Id, currency: Currency, expiresAt: IsoDate, region: Region.optional(), lines: z.array(LineIn).max(50).default([]) }),
      output: QuoteOut,
      effects: ['write'],
      run: (i, k) => {
        k.r.contacts.getOrThrow(i.contactId)
        if (i.expiresAt < k.today) fail('invalid_input', 'The expiry date is in the past.', { path: 'expiresAt' })
        const q = k.r.quotes.insert({
          id: k.newId('quote'), number: nextNumber(k.r.quotes, 'Q'), contactId: i.contactId, status: 'draft', currency: i.currency, region: i.region ?? null,
          expiresAt: i.expiresAt, discountKind: null, discountValue: 0, subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0, invoiceId: null, sentAt: null, acceptedAt: null,
        })
        for (const l of i.lines) addLine(k, q, l)
        return quote(recomputeQuote(k, q.id))
      },
    }),
    commerceAction({
      id: 'M27.A02',
      name: 'Get quote details',
      description: 'Get a quote with its lines and the contact name.',
      input: z.object({ quoteId: Id }),
      output: QuoteOut.extend({ contactName: z.string(), lines: z.array(LineOut) }),
      effects: ['read'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        const c = k.r.contacts.getOrThrow(q.contactId)
        return { ...quote(q), contactName: `${c.firstName} ${c.lastName}`, lines: k.r.quoteLines.list({ where: { quoteId: q.id }, orderBy: 'createdAt' }).map(line) }
      },
    }),
    commerceAction({
      id: 'M27.A03',
      name: 'Search quotes',
      description: 'Search quotes by status and contact.',
      input: z.object({ status: Status.optional(), contactId: Id.optional(), ...PageIn }),
      output: pageOut(QuoteOut),
      effects: ['read'],
      run: (i, k) => {
        const where = { ...(i.status && { status: i.status }), ...(i.contactId && { contactId: i.contactId }) }
        const page = paginate(k.r.quotes.list({ where, orderBy: 'number' }), i)
        return { items: page.items.map(quote), total: page.total }
      },
    }),
    commerceAction({
      id: 'M27.A04',
      name: 'Add quote line item',
      description: 'Add a priced line to a draft quote. The unit price is copied from the price.',
      input: z.object({ quoteId: Id, ...LineIn.shape, expectedVersion: ExpectedVersion }),
      output: QuoteOut.extend({ lineId: z.string() }),
      effects: ['write'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        guard(q, i.expectedVersion, 'quotes')
        draft(q)
        const lineId = addLine(k, q, i)
        return { ...quote(recomputeQuote(k, q.id)), lineId }
      },
    }),
    commerceAction({
      id: 'M27.A05',
      name: 'Update quote line item',
      description: 'Change quantity, unit price or description of a line on a draft quote.',
      input: z.object({ quoteId: Id, lineId: Id, quantity: Qty.optional(), unitCents: Cents.optional(), description: Name.optional(), expectedVersion: ExpectedVersion }),
      output: QuoteOut.extend({ line: LineOut }),
      effects: ['write'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        guard(q, i.expectedVersion, 'quotes')
        draft(q)
        const l = k.r.quoteLines.getOrThrow(i.lineId)
        if (l.quoteId !== q.id) fail('not_found', 'The line does not belong to this quote.', { entity: 'quote_lines', id: l.id })
        if (i.quantity === undefined && i.unitCents === undefined && i.description === undefined) fail('invalid_input', 'Provide quantity, unitCents or description.', { fields: ['quantity', 'unitCents', 'description'] })
        const updated = k.r.quoteLines.update(l.id, l.version, {
          ...(i.quantity !== undefined && { quantity: i.quantity }),
          ...(i.unitCents !== undefined && { unitCents: i.unitCents }),
          ...(i.description !== undefined && { description: i.description }),
        })
        return { ...quote(recomputeQuote(k, q.id)), line: line(updated) }
      },
    }),
    commerceAction({
      id: 'M27.A06',
      name: 'Set quote expiry',
      description: 'Set the expiry date of a draft or sent quote. It cannot be in the past.',
      input: z.object({ quoteId: Id, expiresAt: IsoDate, expectedVersion: ExpectedVersion }),
      output: QuoteOut,
      effects: ['write'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        guard(q, i.expectedVersion, 'quotes')
        if (q.status !== 'draft' && q.status !== 'sent') fail('invalid_state', 'Only a draft or sent quote has an editable expiry.', { entity: 'quote', status: q.status })
        if (i.expiresAt < k.today) fail('invalid_input', 'The expiry date is in the past.', { path: 'expiresAt' })
        return quote(patch(k.r.quotes, q.id, { expiresAt: i.expiresAt }))
      },
    }),
    commerceAction({
      id: 'M27.A07',
      name: 'Apply quote discount',
      description: 'Set a percent (basis points) or fixed (cents) discount on a draft quote.',
      input: z.object({ quoteId: Id, kind: z.enum(['percent', 'fixed']), value: z.number().int().min(0).max(10_000_000_000), expectedVersion: ExpectedVersion }),
      output: QuoteOut,
      effects: ['write'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        guard(q, i.expectedVersion, 'quotes')
        draft(q)
        if (i.kind === 'percent' && i.value > 10_000) fail('invalid_input', 'A percent discount is at most 10000 basis points.', { path: 'value' })
        patch(k.r.quotes, q.id, { discountKind: i.kind, discountValue: i.value })
        return quote(recomputeQuote(k, q.id))
      },
    }),
    commerceAction({
      id: 'M27.A08',
      name: 'Send quote for acceptance',
      description: 'Mark a draft quote as sent and record a simulated email. Nothing is delivered.',
      input: z.object({ quoteId: Id, expectedVersion: ExpectedVersion }),
      output: QuoteOut.extend({ sentAt: z.string(), emailId: z.string() }),
      effects: ['write', 'external'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        guard(q, i.expectedVersion, 'quotes')
        assertTransition(QUOTE_NEXT, q.status, 'sent', 'quote')
        notExpired(k, q)
        if (k.r.quoteLines.count({ quoteId: q.id }) === 0) fail('invalid_state', 'A quote needs at least one line before it is sent.', { entity: 'quote', id: q.id })
        const email = recordSentEmail(k, { contactId: q.contactId, invoiceId: null, kind: 'general', subject: `Quote ${q.number}`, body: `Quote ${q.number} totals ${money(q.totalCents, q.currency)} and is valid until ${q.expiresAt}.` })
        return { ...quote(patch(k.r.quotes, q.id, { status: 'sent', sentAt: k.nowIso })), sentAt: k.nowIso, emailId: email.id }
      },
    }),
    commerceAction({
      id: 'M27.A09',
      name: 'Record quote acceptance',
      description: 'Record that the customer accepted a sent quote that has not expired.',
      input: z.object({ quoteId: Id, expectedVersion: ExpectedVersion }),
      output: QuoteOut.extend({ acceptedAt: z.string() }),
      effects: ['write'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        guard(q, i.expectedVersion, 'quotes')
        assertTransition(QUOTE_NEXT, q.status, 'accepted', 'quote')
        notExpired(k, q)
        return { ...quote(patch(k.r.quotes, q.id, { status: 'accepted', acceptedAt: k.nowIso })), acceptedAt: k.nowIso }
      },
    }),
    commerceAction({
      id: 'M27.A10',
      name: 'Convert accepted quote to invoice',
      description: 'Create one draft invoice from an accepted quote. A second conversion fails.',
      input: z.object({ quoteId: Id, dueDate: IsoDate.optional(), expectedVersion: ExpectedVersion }),
      output: z.object({ quoteId: z.string(), quoteStatus: z.literal('converted'), invoiceId: z.string(), invoiceNumber: z.string(), totalCents: z.number().int(), taxCents: z.number().int() }),
      effects: ['write'],
      run: (i, k) => {
        const q = k.r.quotes.getOrThrow(i.quoteId)
        guard(q, i.expectedVersion, 'quotes')
        if (q.status === 'converted' || q.invoiceId) fail('already_converted', 'The quote was already converted.', { invoiceId: q.invoiceId })
        assertTransition(QUOTE_NEXT, q.status, 'converted', 'quote')
        const dueDate = i.dueDate ?? plusDays(k.today, 30)
        const inv = k.r.invoices.insert({
          id: k.newId('inv'), number: nextNumber(k.r.invoices, 'INV', 1000), contactId: q.contactId, companyId: k.r.contacts.getOrThrow(q.contactId).companyId, status: 'draft',
          dueDate, amountCents: 0, currency: q.currency, issuedAt: null, voidedAt: null, subtotalCents: 0, taxCents: 0, discountCents: q.discountCents, region: q.region, quoteId: q.id, notes: null,
        })
        for (const l of k.r.quoteLines.list({ where: { quoteId: q.id }, orderBy: 'createdAt' })) {
          k.r.invoiceLines.insert({ id: k.newId('il'), invoiceId: inv.id, priceId: l.priceId, description: l.description, quantity: l.quantity, unitCents: l.unitCents, taxCents: 0 })
        }
        const priced = recomputeInvoice(k, inv.id)
        patch(k.r.quotes, q.id, { status: 'converted', invoiceId: inv.id })
        return { quoteId: q.id, quoteStatus: 'converted' as const, invoiceId: priced.id, invoiceNumber: priced.number, totalCents: priced.amountCents, taxCents: priced.taxCents }
      },
    }),
  ],
})
