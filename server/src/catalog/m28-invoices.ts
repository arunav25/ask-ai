import { z } from 'zod'
import { daysOverdue } from '../domain/policy.js'
import type { Invoice } from '../domain/types.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { commerceAction, guard, nextNumber, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { allocatedToInvoice, invoiceBalance, recomputeInvoice } from './_commerce/pricing.js'
import { Cents, Currency, ExpectedVersion, Id, IsoDate, Name, Qty, Region, Text } from './_commerce/schemas.js'
import { assertEditableInvoice, money, recordSentEmail } from './_commerce/shared.js'
import { INVOICE_NEXT, assertTransition } from './_commerce/states.js'
import type { Kit } from './_commerce/kit.js'

const Status = z.enum(['draft', 'open', 'paid', 'void'])
const InvoiceOut = z.object({
  id: z.string(),
  version: z.number().int(),
  number: z.string(),
  contactId: z.string(),
  status: Status,
  currency: z.string(),
  dueDate: z.string(),
  region: z.string().nullable(),
  subtotalCents: z.number().int(),
  discountCents: z.number().int(),
  taxCents: z.number().int(),
  totalCents: z.number().int(),
})
const LineOut = z.object({ id: z.string(), priceId: z.string().nullable(), description: z.string(), quantity: z.number().int(), unitCents: z.number().int(), taxCents: z.number().int() })
const invoice = (v: Invoice) => ({
  id: v.id, version: v.version, number: v.number, contactId: v.contactId, status: v.status, currency: v.currency, dueDate: v.dueDate, region: v.region,
  subtotalCents: v.subtotalCents, discountCents: v.discountCents, taxCents: v.taxCents, totalCents: v.amountCents,
})
const LineIn = z.object({ description: Name, quantity: Qty, unitCents: Cents, priceId: Id.optional() })

function addLine(k: Kit, inv: Invoice, l: z.output<typeof LineIn>): void {
  if (l.priceId) {
    const price = k.r.prices.getOrThrow(l.priceId)
    if (price.currency !== inv.currency) fail('currency_mismatch', `Currency ${price.currency} does not match the invoice currency ${inv.currency}.`, { expected: inv.currency, actual: price.currency })
  }
  k.r.invoiceLines.insert({ id: k.newId('il'), invoiceId: inv.id, priceId: l.priceId ?? null, description: l.description, quantity: l.quantity, unitCents: l.unitCents, taxCents: 0 })
}

export default defineModule({
  id: 'M28',
  name: 'Invoices',
  description: 'Issue invoices and track outstanding balances.',
  actions: [
    commerceAction({
      id: 'M28.A01',
      name: 'Create invoice',
      description: 'Create a draft invoice for a contact with optional lines. Totals are derived from lines and tax.',
      input: z.object({ contactId: Id, currency: Currency, dueDate: IsoDate, region: Region.optional(), notes: Text.optional(), lines: z.array(LineIn).max(100).default([]) }),
      output: InvoiceOut,
      effects: ['write'],
      run: (i, k) => {
        const contact = k.r.contacts.getOrThrow(i.contactId)
        const inv = k.r.invoices.insert({
          id: k.newId('inv'), number: nextNumber(k.r.invoices, 'INV', 1000), contactId: contact.id, companyId: contact.companyId, status: 'draft', dueDate: i.dueDate,
          amountCents: 0, currency: i.currency, issuedAt: null, voidedAt: null, subtotalCents: 0, taxCents: 0, discountCents: 0, region: i.region ?? null, quoteId: null, notes: i.notes ?? null,
        })
        for (const l of i.lines) addLine(k, inv, l)
        return invoice(recomputeInvoice(k, inv.id))
      },
    }),
    commerceAction({
      id: 'M28.A02',
      name: 'Get invoice details',
      description: 'Get an invoice with lines, allocated payments and the outstanding balance.',
      input: z.object({ invoiceId: Id }),
      output: InvoiceOut.extend({ notes: z.string().nullable(), issuedAt: z.string().nullable(), allocatedCents: z.number().int(), balanceCents: z.number().int(), lines: z.array(LineOut) }),
      effects: ['read'],
      run: (i, k) => {
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        const b = invoiceBalance(k.r, inv)
        const lines = k.r.invoiceLines.list({ where: { invoiceId: inv.id }, orderBy: 'createdAt' }).map((l) => ({ id: l.id, priceId: l.priceId, description: l.description, quantity: l.quantity, unitCents: l.unitCents, taxCents: l.taxCents }))
        return { ...invoice(inv), notes: inv.notes, issuedAt: inv.issuedAt, allocatedCents: b.allocatedCents, balanceCents: b.balanceCents, lines }
      },
    }),
    commerceAction({
      id: 'M28.A03',
      name: 'Search invoices',
      description: 'Search invoices by status, contact and latest due date.',
      input: z.object({ status: Status.optional(), contactId: Id.optional(), dueBefore: IsoDate.optional(), ...PageIn }),
      output: pageOut(InvoiceOut),
      effects: ['read'],
      run: (i, k) => {
        const where = { ...(i.status && { status: i.status }), ...(i.contactId && { contactId: i.contactId }) }
        const rows = k.r.invoices.list({ where, orderBy: 'number' }).filter((v) => !i.dueBefore || v.dueDate < i.dueBefore)
        const page = paginate(rows, i)
        return { items: page.items.map(invoice), total: page.total }
      },
    }),
    commerceAction({
      id: 'M28.A04',
      name: 'Add invoice line item',
      description: 'Add a line to a draft invoice and recompute totals and tax.',
      input: z.object({ invoiceId: Id, ...LineIn.shape, expectedVersion: ExpectedVersion }),
      output: InvoiceOut,
      effects: ['write'],
      run: (i, k) => {
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        guard(inv, i.expectedVersion, 'invoices')
        assertEditableInvoice(inv)
        addLine(k, inv, i)
        return invoice(recomputeInvoice(k, inv.id))
      },
    }),
    commerceAction({
      id: 'M28.A05',
      name: 'Update draft invoice',
      description: 'Change notes, discount (cents) or tax region of a draft invoice and recompute totals.',
      input: z.object({ invoiceId: Id, notes: Text.nullable().optional(), discountCents: Cents.optional(), region: Region.nullable().optional(), expectedVersion: ExpectedVersion }),
      output: InvoiceOut,
      effects: ['write'],
      run: (i, k) => {
        if (i.notes === undefined && i.discountCents === undefined && i.region === undefined) fail('invalid_input', 'Provide notes, discountCents or region.', { fields: ['notes', 'discountCents', 'region'] })
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        guard(inv, i.expectedVersion, 'invoices')
        assertEditableInvoice(inv)
        patch(k.r.invoices, inv.id, {
          ...(i.notes !== undefined && { notes: i.notes }),
          ...(i.discountCents !== undefined && { discountCents: i.discountCents }),
          ...(i.region !== undefined && { region: i.region }),
        })
        return invoice(recomputeInvoice(k, inv.id))
      },
    }),
    commerceAction({
      id: 'M28.A06',
      name: 'Set invoice due date',
      description: 'Set the due date of a draft or open invoice.',
      input: z.object({ invoiceId: Id, dueDate: IsoDate, expectedVersion: ExpectedVersion }),
      output: InvoiceOut,
      effects: ['write'],
      run: (i, k) => {
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        guard(inv, i.expectedVersion, 'invoices')
        if (inv.status !== 'draft' && inv.status !== 'open') fail('invalid_state', 'The due date of a paid or void invoice is fixed.', { entity: 'invoice', status: inv.status })
        return invoice(patch(k.r.invoices, inv.id, { dueDate: i.dueDate }))
      },
    }),
    commerceAction({
      id: 'M28.A07',
      name: 'Issue invoice',
      description: 'Move a draft invoice with content to open and record a simulated email. Nothing is delivered.',
      input: z.object({ invoiceId: Id, expectedVersion: ExpectedVersion }),
      output: InvoiceOut.extend({ issuedAt: z.string(), emailId: z.string() }),
      effects: ['write', 'external'],
      run: (i, k) => {
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        guard(inv, i.expectedVersion, 'invoices')
        assertTransition(INVOICE_NEXT, inv.status, 'open', 'invoice')
        if (inv.amountCents <= 0 && k.r.invoiceLines.count({ invoiceId: inv.id }) === 0) fail('invalid_state', 'An invoice needs a line or an amount before it is issued.', { entity: 'invoice', id: inv.id })
        const email = recordSentEmail(k, { contactId: inv.contactId, invoiceId: inv.id, kind: 'general', subject: `Invoice ${inv.number}`, body: `Invoice ${inv.number} for ${money(inv.amountCents, inv.currency)} is due ${inv.dueDate}.` })
        return { ...invoice(patch(k.r.invoices, inv.id, { status: 'open', issuedAt: k.nowIso })), issuedAt: k.nowIso, emailId: email.id }
      },
    }),
    commerceAction({
      id: 'M28.A08',
      name: 'Send invoice reminder',
      description: 'Record a simulated reminder email for an open invoice with a balance. Nothing is delivered.',
      input: z.object({ invoiceId: Id }),
      output: z.object({ invoiceId: z.string(), emailId: z.string(), balanceCents: z.number().int(), remindersSent: z.number().int() }),
      effects: ['write', 'external'],
      run: (i, k) => {
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        if (inv.status !== 'open') fail('invalid_state', 'Only an open invoice can be reminded.', { entity: 'invoice', status: inv.status })
        const { balanceCents } = invoiceBalance(k.r, inv)
        if (balanceCents <= 0) fail('invalid_state', 'The invoice has no outstanding balance.', { entity: 'invoice', id: inv.id })
        const email = recordSentEmail(k, {
          contactId: inv.contactId, invoiceId: inv.id, kind: 'reminder', templateId: k.r.workspace.get().reminderTemplateId,
          subject: `Reminder: invoice ${inv.number}`, body: `Invoice ${inv.number} has ${money(balanceCents, inv.currency)} outstanding, due ${inv.dueDate}.`,
        })
        const remindersSent = k.r.emails.list({ where: { invoiceId: inv.id, kind: 'reminder', status: 'sent' } }).length
        return { invoiceId: inv.id, emailId: email.id, balanceCents, remindersSent }
      },
    }),
    commerceAction({
      id: 'M28.A09',
      name: 'Void unpaid invoice',
      description: 'Void a draft or open invoice that has no allocated payments.',
      input: z.object({ invoiceId: Id, expectedVersion: ExpectedVersion }),
      output: InvoiceOut.extend({ voidedAt: z.string() }),
      effects: ['destructive'],
      run: (i, k) => {
        const inv = k.r.invoices.getOrThrow(i.invoiceId)
        guard(inv, i.expectedVersion, 'invoices')
        assertTransition(INVOICE_NEXT, inv.status, 'void', 'invoice')
        const allocated = allocatedToInvoice(k.r, inv.id)
        if (allocated > 0) fail('invalid_state', 'Payments are allocated to this invoice. Remove them first.', { allocatedCents: allocated })
        return { ...invoice(patch(k.r.invoices, inv.id, { status: 'void', voidedAt: k.nowIso })), voidedAt: k.nowIso }
      },
    }),
    commerceAction({
      id: 'M28.A10',
      name: 'List overdue invoices',
      description: 'List open invoices more than a number of whole local days past due, with balances.',
      input: z.object({ moreThanDays: z.number().int().min(0).max(3650).default(0), ...PageIn }),
      output: pageOut(z.object({ id: z.string(), number: z.string(), contactId: z.string(), dueDate: z.string(), daysOverdue: z.number().int(), balanceCents: z.number().int() })),
      effects: ['read'],
      run: (i, k) => {
        const tz = k.ctx.workspace.timezone
        const rows = k.r.queries.overdueInvoices({ moreThanDays: i.moreThanDays, now: k.now }).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id))
        const page = paginate(rows, i)
        return {
          items: page.items.map((v) => ({ id: v.id, number: v.number, contactId: v.contactId, dueDate: v.dueDate, daysOverdue: daysOverdue(v.dueDate, k.now, tz), balanceCents: invoiceBalance(k.r, v).balanceCents })),
          total: page.total,
        }
      },
    }),
  ],
})
