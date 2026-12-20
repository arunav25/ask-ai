import { describe, expect, it } from 'vitest'
import { type CustomerFacts, REMINDER_POLICY, decideReminders, isOpenTicket } from '../../src/domain/reminders.js'

const facts = (o: Partial<CustomerFacts> = {}): CustomerFacts => ({ remindedThisWeek: false, openTicket: false, openDrafts: [], ...o })
const inv = (id: string, contactId: string) => ({ id, contactId })
const base = { skip: { remindedThisWeek: true, openTicket: false }, runDrafts: new Set<string>() }

describe('decideReminders', () => {
  it('drafts for eligible customers and skips a customer reminded this week for all of their invoices', () => {
    const d = decideReminders({
      ...base, total: 3, invoices: [inv('i1', 'a'), inv('i2', 'b'), inv('i3', 'b')],
      facts: new Map([['a', facts()], ['b', facts({ remindedThisWeek: true })]]),
    })
    expect(d.drafts.map((x) => x.invoiceId)).toEqual(['i1'])
    expect(d.skipped).toEqual([{ contactId: 'b', invoiceIds: ['i2', 'i3'], reason: 'reminded_this_week' }])
  })

  it('keeps an invoice that already has an open draft and creates no second one', () => {
    const d = decideReminders({ ...base, total: 1, invoices: [inv('i1', 'a')], facts: new Map([['a', facts({ openDrafts: [{ invoiceId: 'i1', emailId: 'e1', version: 1 }] })]]) })
    expect(d.drafts).toEqual([])
    expect(d.existing).toEqual([{ invoiceId: 'i1', emailId: 'e1' }])
  })

  it('fails closed: unknown history or ticket state skips the customer', () => {
    const d = decideReminders({ ...base, skip: { remindedThisWeek: true, openTicket: true }, total: 2, invoices: [inv('i1', 'a'), inv('i2', 'b')], facts: new Map([['a', facts({ remindedThisWeek: 'unknown' })], ['b', facts({ openTicket: 'unknown' })]]) })
    expect(d.drafts).toEqual([])
    expect(d.skipped.map((s) => s.reason)).toEqual(['unverified', 'unverified'])
  })

  it('withdraws only drafts of this run for a customer with an open ticket', () => {
    const open = [{ invoiceId: 'i1', emailId: 'run-1', version: 2 }, { invoiceId: 'i9', emailId: 'other-1', version: 1 }]
    const d = decideReminders({ ...base, skip: { remindedThisWeek: true, openTicket: true }, runDrafts: new Set(['run-1']), total: 2, invoices: [inv('i1', 'a'), inv('i2', 'b')], facts: new Map([['a', facts({ openTicket: true, openDrafts: open })], ['b', facts()]]) })
    expect(d.withdraw).toEqual([{ invoiceId: 'i1', contactId: 'a', emailId: 'run-1', version: 2 }])
    expect(d.drafts.map((x) => x.invoiceId)).toEqual(['i2'])
  })

  it('ignores tickets when the rule is off, and a customer reminded this week is not withdrawn for a ticket', () => {
    const d = decideReminders({ ...base, total: 1, invoices: [inv('i1', 'a')], facts: new Map([['a', facts({ openTicket: true })]]) })
    expect(d.drafts).toHaveLength(1)
    const w = decideReminders({ ...base, skip: { remindedThisWeek: true, openTicket: true }, runDrafts: new Set(['e']), total: 1, invoices: [inv('i1', 'a')], facts: new Map([['a', facts({ remindedThisWeek: true, openTicket: true, openDrafts: [{ invoiceId: 'i1', emailId: 'e', version: 1 }] })]]) })
    expect(w.withdraw).toEqual([])
  })

  it('caps the run and reports what was not processed', () => {
    const invoices = Array.from({ length: 30 }, (_, i) => inv(`i${i}`, `c${i}`))
    const f = new Map(invoices.map((x) => [x.contactId, facts()]))
    const d = decideReminders({ ...base, total: 40, invoices, facts: f })
    expect(d.drafts).toHaveLength(REMINDER_POLICY.maxInvoices)
    expect(d.notRead).toBe(15)
  })

  it('counts open, pending and in progress tickets as open, resolved and closed as not', () => {
    expect(['open', 'pending', 'in_progress', 'resolved', 'closed'].map((s) => isOpenTicket(s as never))).toEqual([true, true, true, false, false])
  })
})
