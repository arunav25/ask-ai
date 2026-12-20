import { z } from 'zod'
import type { Price } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { type Kit, commerceAction, guard, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { Cents, Currency, ExpectedVersion, Id, Name } from './_commerce/schemas.js'

const Interval = z.enum(['month', 'year'])
const PriceOut = z.object({
  id: z.string(),
  version: z.number().int(),
  productId: z.string(),
  label: z.string(),
  currency: z.string(),
  amountCents: z.number().int(),
  interval: Interval.nullable(),
  trialDays: z.number().int(),
  isDefault: z.boolean(),
  status: z.enum(['active', 'archived']),
})
const price = (p: Price) => ({
  id: p.id, version: p.version, productId: p.productId, label: p.label, currency: p.currency, amountCents: p.amountCents,
  interval: p.interval, trialDays: p.trialDays, isDefault: p.isDefault, status: p.status,
})

const activePrice = (p: Price): void => {
  if (p.status === 'archived') fail('archived', 'The price is archived.', { entity: 'price', id: p.id })
}
/** Subscriptions that still bill from a price (not cancelled). */
const liveSubscriptions = (k: Kit, priceId: string): number => k.r.subscriptions.list({ where: { priceId } }).filter((s) => s.status !== 'cancelled').length

export default defineModule({
  id: 'M26',
  name: 'Prices',
  description: 'Define product prices and billing intervals.',
  actions: [
    commerceAction({
      id: 'M26.A01',
      name: 'Create product price',
      description: 'Add a price in integer cents to an active product. Optionally recurring, with a trial.',
      input: z.object({
        productId: Id, label: Name, currency: Currency, amountCents: Cents, interval: Interval.optional(),
        trialDays: z.number().int().min(0).max(365).default(0), makeDefault: z.boolean().default(false),
      }),
      output: PriceOut,
      effects: ['write'],
      run: (i, k) => {
        const product = k.r.products.getOrThrow(i.productId)
        if (product.status === 'archived') fail('archived', 'The product is archived.', { entity: 'product', id: product.id })
        if (i.trialDays > 0 && !i.interval) fail('invalid_input', 'A trial needs a billing interval.', { fields: ['trialDays', 'interval'] })
        const current = k.r.prices.find({ productId: product.id, isDefault: true, status: 'active' })
        const asDefault = i.makeDefault || !current
        if (asDefault && current) k.r.prices.update(current.id, current.version, { isDefault: false })
        return price(k.r.prices.insert({
          id: k.newId('price'), productId: product.id, label: i.label, currency: i.currency, amountCents: i.amountCents,
          interval: i.interval ?? null, trialDays: i.trialDays, isDefault: asDefault, status: 'active',
        }))
      },
    }),
    commerceAction({
      id: 'M26.A02',
      name: 'Get price details',
      description: 'Get a price with its product name and the count of live subscriptions on it.',
      input: z.object({ priceId: Id }),
      output: PriceOut.extend({ productName: z.string(), liveSubscriptions: z.number().int() }),
      effects: ['read'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        return { ...price(p), productName: k.r.products.getOrThrow(p.productId).name, liveSubscriptions: liveSubscriptions(k, p.id) }
      },
    }),
    commerceAction({
      id: 'M26.A03',
      name: 'List product prices',
      description: 'List the prices of a product, active ones by default.',
      input: z.object({ productId: Id, includeArchived: z.boolean().default(false), ...PageIn }),
      output: pageOut(PriceOut),
      effects: ['read'],
      run: (i, k) => {
        k.r.products.getOrThrow(i.productId)
        const rows = k.r.prices.list({ where: { productId: i.productId }, orderBy: 'label' }).filter((p) => i.includeArchived || p.status === 'active')
        const page = paginate(rows, i)
        return { items: page.items.map(price), total: page.total }
      },
    }),
    commerceAction({
      id: 'M26.A04',
      name: 'Update price label',
      description: 'Rename an active price.',
      input: z.object({ priceId: Id, label: Name, expectedVersion: ExpectedVersion }),
      output: PriceOut,
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        guard(p, i.expectedVersion, 'prices')
        activePrice(p)
        return price(patch(k.r.prices, p.id, { label: i.label }))
      },
    }),
    commerceAction({
      id: 'M26.A05',
      name: 'Set price amount',
      description: 'Set the amount in cents of an active price. Existing quotes, orders and invoices keep their snapshot.',
      input: z.object({ priceId: Id, amountCents: Cents, expectedVersion: ExpectedVersion }),
      output: PriceOut,
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        guard(p, i.expectedVersion, 'prices')
        activePrice(p)
        return price(patch(k.r.prices, p.id, { amountCents: i.amountCents }))
      },
    }),
    commerceAction({
      id: 'M26.A06',
      name: 'Set price currency',
      description: 'Set the currency of an active price that no live subscription uses.',
      input: z.object({ priceId: Id, currency: Currency, expectedVersion: ExpectedVersion }),
      output: PriceOut,
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        guard(p, i.expectedVersion, 'prices')
        activePrice(p)
        const n = liveSubscriptions(k, p.id)
        if (n > 0) fail('invalid_state', 'Live subscriptions use this price.', { liveSubscriptions: n })
        return price(patch(k.r.prices, p.id, { currency: i.currency }))
      },
    }),
    commerceAction({
      id: 'M26.A07',
      name: 'Set billing interval',
      description: 'Set the billing interval of an active price, or null for a one-time price.',
      input: z.object({ priceId: Id, interval: Interval.nullable(), expectedVersion: ExpectedVersion }),
      output: PriceOut,
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        guard(p, i.expectedVersion, 'prices')
        activePrice(p)
        if (i.interval === null) {
          if (p.trialDays > 0) fail('invalid_state', 'Clear the trial period before making the price one-time.', { trialDays: p.trialDays })
          const n = liveSubscriptions(k, p.id)
          if (n > 0) fail('invalid_state', 'Live subscriptions use this price.', { liveSubscriptions: n })
        }
        return price(patch(k.r.prices, p.id, { interval: i.interval }))
      },
    }),
    commerceAction({
      id: 'M26.A08',
      name: 'Set trial period',
      description: 'Set the trial length in days on a recurring price. Zero clears the trial.',
      input: z.object({ priceId: Id, trialDays: z.number().int().min(0).max(365), expectedVersion: ExpectedVersion }),
      output: PriceOut,
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        guard(p, i.expectedVersion, 'prices')
        activePrice(p)
        if (i.trialDays > 0 && !p.interval) fail('not_recurring', 'Only a recurring price can have a trial.', { priceId: p.id })
        return price(patch(k.r.prices, p.id, { trialDays: i.trialDays }))
      },
    }),
    commerceAction({
      id: 'M26.A09',
      name: 'Set default product price',
      description: 'Make an active price the single default of its product.',
      input: z.object({ priceId: Id, expectedVersion: ExpectedVersion }),
      output: PriceOut.extend({ previousDefaultId: z.string().nullable() }),
      effects: ['write'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        guard(p, i.expectedVersion, 'prices')
        activePrice(p)
        const prev = k.r.prices.find({ productId: p.productId, isDefault: true, status: 'active' })
        if (prev?.id === p.id) return { ...price(p), previousDefaultId: null }
        if (prev) k.r.prices.update(prev.id, prev.version, { isDefault: false })
        return { ...price(patch(k.r.prices, p.id, { isDefault: true })), previousDefaultId: prev?.id ?? null }
      },
    }),
    commerceAction({
      id: 'M26.A10',
      name: 'Archive price',
      description: 'Archive a price. Blocked for a default price with active siblings and for prices with live subscriptions.',
      input: z.object({ priceId: Id, expectedVersion: ExpectedVersion }),
      output: PriceOut,
      effects: ['destructive'],
      run: (i, k) => {
        const p = k.r.prices.getOrThrow(i.priceId)
        guard(p, i.expectedVersion, 'prices')
        activePrice(p)
        if (p.isDefault && k.r.prices.count({ productId: p.productId, status: 'active' }) > 1) fail('invalid_state', 'Set another default price first.', { priceId: p.id })
        const n = liveSubscriptions(k, p.id)
        if (n > 0) fail('invalid_state', 'Live subscriptions use this price.', { liveSubscriptions: n })
        return price(patch(k.r.prices, p.id, { status: 'archived', isDefault: false }))
      },
    }),
  ],
})
