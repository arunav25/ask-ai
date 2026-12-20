import type { Price } from '../../domain/commerce.js'
import type { Email, Invoice } from '../../domain/types.js'
import { fail } from './errors.js'
import { sameCurrency } from './money.js'
import type { Kit } from './kit.js'

/** A price that can be sold now: active price, active product, matching currency. */
export function sellablePrice(k: Kit, priceId: string, currency: string): Price {
  const price = k.r.prices.getOrThrow(priceId)
  if (price.status === 'archived') fail('archived', 'The price is archived.', { entity: 'price', id: price.id })
  const product = k.r.products.getOrThrow(price.productId)
  if (product.status === 'archived') fail('archived', 'The product is archived.', { entity: 'product', id: product.id })
  sameCurrency(currency, price.currency, 'document')
  return price
}

/**
 * Simulated send. Nothing leaves the machine: this only writes a local email row marked sent.
 */
export function recordSentEmail(k: Kit, e: { contactId: string; invoiceId: string | null; kind: 'reminder' | 'general'; subject: string; body: string; templateId?: string | null }): Email {
  return k.r.emails.insert({
    id: k.newId('email'), contactId: e.contactId, templateId: e.templateId ?? null, invoiceId: e.invoiceId, kind: e.kind,
    status: 'sent', subject: e.subject, body: e.body, sentAt: k.nowIso,
  })
}

export const money = (cents: number, currency: string): string => `${(cents / 100).toFixed(2)} ${currency}`

export function assertEditableInvoice(inv: Invoice): void {
  if (inv.status !== 'draft') fail('invalid_state', 'Only a draft invoice can be edited.', { entity: 'invoice', id: inv.id, status: inv.status })
}
