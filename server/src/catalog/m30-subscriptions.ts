import { z } from 'zod'
import type { Price, Subscription } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { plusDays, plusInterval } from './_commerce/dates.js'
import { fail } from './_commerce/errors.js'
import { type Kit, commerceAction, guard, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { priceDocument, validateCoupon } from './_commerce/pricing.js'
import { ExpectedVersion, Id, IsoDate, Qty, Region } from './_commerce/schemas.js'
import { sellablePrice } from './_commerce/shared.js'
import { SUBSCRIPTION_NEXT, assertTransition } from './_commerce/states.js'

const Status = z.enum(['trialing', 'active', 'paused', 'cancelled'])
const SubOut = z.object({
  id: z.string(),
  version: z.number().int(),
  contactId: z.string(),
  priceId: z.string(),
  quantity: z.number().int(),
  status: Status,
  trialEndsAt: z.string().nullable(),
  currentPeriodEnd: z.string(),
  couponId: z.string().nullable(),
})
const sub = (s: Subscription) => ({ id: s.id, version: s.version, contactId: s.contactId, priceId: s.priceId, quantity: s.quantity, status: s.status, trialEndsAt: s.trialEndsAt, currentPeriodEnd: s.currentPeriodEnd, couponId: s.couponId })

function live(s: Subscription): void {
  if (s.status === 'cancelled') fail('invalid_state', 'The subscription is cancelled.', { entity: 'subscription', id: s.id })
}
function recurring(k: Kit, priceId: string, currency?: string): Price {
  const price = sellablePrice(k, priceId, currency ?? k.r.prices.getOrThrow(priceId).currency)
  if (!price.interval) fail('not_recurring', 'The price is not recurring.', { priceId: price.id })
  return price
}
function checkCoupon(k: Kit, couponId: string, price: Price, quantity: number): void {
  const c = k.r.coupons.getOrThrow(couponId)
  const res = validateCoupon(k, c, { currency: price.currency, lines: [{ productId: price.productId, subtotalCents: price.amountCents * quantity }] }, { checkLimit: false })
  if (!res.valid) fail('coupon_invalid', `The coupon cannot be used: ${res.reason}.`, { couponId, reason: res.reason })
}
const isTrialing = (s: Subscription, today: string): boolean => s.trialEndsAt !== null && s.trialEndsAt > today

export default defineModule({
  id: 'M30',
  name: 'Subscriptions',
  description: 'Manage recurring customer billing agreements.',
  actions: [
    commerceAction({
      id: 'M30.A01',
      name: 'Create subscription',
      description: 'Start a subscription to a recurring price. A price with a trial starts in trialing.',
      input: z.object({ contactId: Id, priceId: Id, quantity: Qty.default(1), region: Region.optional(), couponId: Id.optional() }),
      output: SubOut,
      effects: ['write'],
      run: (i, k) => {
        k.r.contacts.getOrThrow(i.contactId)
        const price = recurring(k, i.priceId)
        if (i.couponId) checkCoupon(k, i.couponId, price, i.quantity)
        const trialEnd = price.trialDays > 0 ? plusDays(k.today, price.trialDays) : null
        return sub(k.r.subscriptions.insert({
          id: k.newId('sub'), contactId: i.contactId, priceId: price.id, quantity: i.quantity, status: trialEnd ? 'trialing' : 'active', region: i.region ?? null,
          trialEndsAt: trialEnd, currentPeriodEnd: trialEnd ?? plusInterval(k.today, price.interval ?? 'month'), pausedAt: null, cancelledAt: null, couponId: i.couponId ?? null,
        }))
      },
    }),
    commerceAction({
      id: 'M30.A02',
      name: 'Get subscription details',
      description: 'Get a subscription with its price label, amount and the contact name.',
      input: z.object({ subscriptionId: Id }),
      output: SubOut.extend({ contactName: z.string(), priceLabel: z.string(), unitCents: z.number().int(), currency: z.string(), interval: z.enum(['month', 'year']).nullable(), pausedAt: z.string().nullable(), cancelledAt: z.string().nullable() }),
      effects: ['read'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        const p = k.r.prices.getOrThrow(s.priceId)
        const c = k.r.contacts.getOrThrow(s.contactId)
        return { ...sub(s), contactName: `${c.firstName} ${c.lastName}`, priceLabel: p.label, unitCents: p.amountCents, currency: p.currency, interval: p.interval, pausedAt: s.pausedAt, cancelledAt: s.cancelledAt }
      },
    }),
    commerceAction({
      id: 'M30.A03',
      name: 'Search subscriptions',
      description: 'Search subscriptions by status, contact and price.',
      input: z.object({ status: Status.optional(), contactId: Id.optional(), priceId: Id.optional(), ...PageIn }),
      output: pageOut(SubOut),
      effects: ['read'],
      run: (i, k) => {
        const where = { ...(i.status && { status: i.status }), ...(i.contactId && { contactId: i.contactId }), ...(i.priceId && { priceId: i.priceId }) }
        const page = paginate(k.r.subscriptions.list({ where, orderBy: 'currentPeriodEnd' }), i)
        return { items: page.items.map(sub), total: page.total }
      },
    }),
    commerceAction({
      id: 'M30.A04',
      name: 'Change subscription plan',
      description: 'Switch a live subscription to another recurring price in the same currency. No proration.',
      input: z.object({ subscriptionId: Id, priceId: Id, expectedVersion: ExpectedVersion }),
      output: SubOut,
      effects: ['write'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        guard(s, i.expectedVersion, 'subscriptions')
        live(s)
        const current = k.r.prices.getOrThrow(s.priceId)
        const next = recurring(k, i.priceId, current.currency)
        if (next.id === s.priceId) fail('invalid_state', 'The subscription already uses this price.', { priceId: next.id })
        return sub(patch(k.r.subscriptions, s.id, { priceId: next.id }))
      },
    }),
    commerceAction({
      id: 'M30.A05',
      name: 'Update subscription quantity',
      description: 'Set the quantity of a live subscription.',
      input: z.object({ subscriptionId: Id, quantity: Qty, expectedVersion: ExpectedVersion }),
      output: SubOut,
      effects: ['write'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        guard(s, i.expectedVersion, 'subscriptions')
        live(s)
        return sub(patch(k.r.subscriptions, s.id, { quantity: i.quantity }))
      },
    }),
    commerceAction({
      id: 'M30.A06',
      name: 'Set subscription trial end',
      description: 'Move the trial end date of a trialing subscription. It cannot be in the past.',
      input: z.object({ subscriptionId: Id, trialEndsAt: IsoDate, expectedVersion: ExpectedVersion }),
      output: SubOut,
      effects: ['write'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        guard(s, i.expectedVersion, 'subscriptions')
        if (s.status !== 'trialing') fail('invalid_state', 'Only a trialing subscription has a trial end.', { entity: 'subscription', status: s.status })
        if (i.trialEndsAt < k.today) fail('invalid_input', 'The trial end is in the past.', { path: 'trialEndsAt' })
        return sub(patch(k.r.subscriptions, s.id, { trialEndsAt: i.trialEndsAt, currentPeriodEnd: i.trialEndsAt }))
      },
    }),
    commerceAction({
      id: 'M30.A07',
      name: 'Pause subscription',
      description: 'Pause a trialing or active subscription. A paused subscription is not billed.',
      input: z.object({ subscriptionId: Id, expectedVersion: ExpectedVersion }),
      output: SubOut.extend({ pausedAt: z.string() }),
      effects: ['write'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        guard(s, i.expectedVersion, 'subscriptions')
        assertTransition(SUBSCRIPTION_NEXT, s.status, 'paused', 'subscription')
        return { ...sub(patch(k.r.subscriptions, s.id, { status: 'paused', pausedAt: k.nowIso })), pausedAt: k.nowIso }
      },
    }),
    commerceAction({
      id: 'M30.A08',
      name: 'Resume subscription',
      description: 'Resume a paused subscription. The billing period restarts today unless a trial remains.',
      input: z.object({ subscriptionId: Id, expectedVersion: ExpectedVersion }),
      output: SubOut,
      effects: ['write'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        guard(s, i.expectedVersion, 'subscriptions')
        const trialing = isTrialing(s, k.today)
        assertTransition(SUBSCRIPTION_NEXT, s.status, trialing ? 'trialing' : 'active', 'subscription')
        const interval = k.r.prices.getOrThrow(s.priceId).interval ?? 'month'
        return sub(patch(k.r.subscriptions, s.id, { status: trialing ? 'trialing' : 'active', pausedAt: null, currentPeriodEnd: trialing ? (s.trialEndsAt as string) : plusInterval(k.today, interval) }))
      },
    }),
    commerceAction({
      id: 'M30.A09',
      name: 'Cancel subscription',
      description: 'Cancel a subscription. Billing stops and it cannot be resumed.',
      input: z.object({ subscriptionId: Id, expectedVersion: ExpectedVersion }),
      output: SubOut.extend({ cancelledAt: z.string() }),
      effects: ['destructive'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        guard(s, i.expectedVersion, 'subscriptions')
        assertTransition(SUBSCRIPTION_NEXT, s.status, 'cancelled', 'subscription')
        return { ...sub(patch(k.r.subscriptions, s.id, { status: 'cancelled', cancelledAt: k.nowIso })), cancelledAt: k.nowIso }
      },
    }),
    commerceAction({
      id: 'M30.A10',
      name: 'Preview next subscription invoice',
      description: 'Preview the next invoice of a subscription with discount and tax. Read-only. Paused or cancelled ones are not billable.',
      input: z.object({ subscriptionId: Id }),
      output: z.object({
        subscriptionId: z.string(), billable: z.boolean(), reason: z.enum(['paused', 'cancelled']).nullable(), invoiceDate: z.string().nullable(), inTrial: z.boolean(), nextPeriodEnd: z.string().nullable(),
        currency: z.string(), description: z.string(), quantity: z.number().int(), unitCents: z.number().int(), subtotalCents: z.number().int(), discountCents: z.number().int(), taxCents: z.number().int(), totalCents: z.number().int(),
      }),
      effects: ['read'],
      run: (i, k) => {
        const s = k.r.subscriptions.getOrThrow(i.subscriptionId)
        const price = k.r.prices.getOrThrow(s.priceId)
        const product = k.r.products.getOrThrow(price.productId)
        const base = { subscriptionId: s.id, currency: price.currency, description: `${product.name} (${price.label})`, quantity: s.quantity, unitCents: price.amountCents }
        if (s.status === 'paused' || s.status === 'cancelled') {
          return { ...base, billable: false, reason: s.status, invoiceDate: null, inTrial: false, nextPeriodEnd: null, subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0 }
        }
        const coupon = s.couponId ? k.r.coupons.getOrThrow(s.couponId) : null
        const check = coupon ? validateCoupon(k, coupon, { currency: price.currency, lines: [{ productId: price.productId, subtotalCents: price.amountCents * s.quantity }] }, { checkLimit: false }) : null
        const t = priceDocument(k, { lines: [{ priceId: price.id, quantity: s.quantity, unitCents: price.amountCents }], discountCents: check?.valid ? check.discountCents : 0, region: s.region, contactId: s.contactId })
        const interval = price.interval ?? 'month'
        return {
          ...base, billable: true, reason: null, invoiceDate: s.currentPeriodEnd, inTrial: isTrialing(s, k.today), nextPeriodEnd: plusInterval(s.currentPeriodEnd, interval),
          subtotalCents: t.subtotalCents, discountCents: t.discountCents, taxCents: t.taxCents, totalCents: t.totalCents,
        }
      },
    }),
  ],
})
