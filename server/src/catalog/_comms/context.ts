import type { Repos } from '../../storage/repos/index.js'
import { fail, must } from '../_shared/core.js'
import { type Scalar, nest } from './render.js'
import { liveContact } from './optout.js'

export const formatAmount = (cents: number, currency: string): string => `${(cents / 100).toFixed(2)} ${currency}`

/**
 * Data for {{customer.*}} and {{invoice.*}}. The invoice must belong to the contact when both are given.
 * Returns the resolved contact id too, so an invoice alone is enough to find the customer.
 */
export function buildRenderContext(r: Repos, p: { contactId?: string | undefined; invoiceId?: string | undefined }): { contactId: string | null; data: Record<string, Scalar> } {
  const data: Record<string, Scalar> = {}
  let contactId = p.contactId ?? null
  if (p.invoiceId) {
    const inv = must(r.invoices, p.invoiceId, 'invoice')
    if (contactId && inv.contactId !== contactId) fail('validation_failed', 'The invoice belongs to a different contact.', { fieldErrors: [{ key: 'invoiceId', code: 'wrong_contact' }] })
    contactId = inv.contactId
    Object.assign(data, { 'invoice.number': inv.number, 'invoice.amount': formatAmount(inv.amountCents, inv.currency), 'invoice.dueDate': inv.dueDate, 'invoice.currency': inv.currency })
  }
  if (contactId) {
    const c = liveContact(r, contactId)
    Object.assign(data, { 'customer.firstName': c.firstName, 'customer.lastName': c.lastName, 'customer.fullName': `${c.firstName} ${c.lastName}` })
    if (c.email) data['customer.email'] = c.email
    if (c.phone) data['customer.phone'] = c.phone
  }
  return { contactId, data }
}

/** Context data with caller values on top, as a nested object for the renderer. */
export const mergeData = (base: Record<string, Scalar>, over: Record<string, Scalar> = {}): Record<string, unknown> => nest({ ...base, ...over })
