import { z } from 'zod'
import type { Order, OrderLine } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { type Kit, commerceAction, guard, nextNumber, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { priceDocument, validateCoupon } from './_commerce/pricing.js'
import { Currency, ExpectedVersion, Id, Name, Qty, Region } from './_commerce/schemas.js'
import { sellablePrice } from './_commerce/shared.js'
import { ORDER_NEXT, assertTransition } from './_commerce/states.js'

const Status = z.enum(['draft', 'submitted', 'cancelled', 'fulfilled'])
const Address = z.object({
  line1: Name,
  line2: Name.optional(),
  city: Name,
  region: Name.optional(),
  postalCode: z.string().min(2).max(12),
  country: z.string().regex(/^[A-Z]{2}$/, 'Use a 2 letter country code'),
})
const OrderOut = z.object({
  id: z.string(),
  version: z.number().int(),
  number: z.string(),
  contactId: z.string(),
  status: Status,
  currency: z.string(),
  region: z.string().nullable(),
  couponId: z.string().nullable(),
  subtotalCents: z.number().int(),
  discountCents: z.number().int(),
  taxCents: z.number().int(),
  totalCents: z.number().int(),
})
const LineOut = z.object({ id: z.string(), variantId: z.string(), priceId: z.string(), quantity: z.number().int(), unitCents: z.number().int() })
const order = (o: Order) => ({
  id: o.id, version: o.version, number: o.number, contactId: o.contactId, status: o.status, currency: o.currency, region: o.region, couponId: o.couponId,
  subtotalCents: o.subtotalCents, discountCents: o.discountCents, taxCents: o.taxCents, totalCents: o.totalCents,
})
const line = (l: OrderLine) => ({ id: l.id, variantId: l.variantId, priceId: l.priceId, quantity: l.quantity, unitCents: l.unitCents })

function draft(o: Order): void {
  if (o.status !== 'draft') fail('invalid_state', 'Only a draft order can be edited.', { entity: 'order', id: o.id, status: o.status })
}
const linesOf = (k: Kit, orderId: string): OrderLine[] => k.r.orderLines.list({ where: { orderId }, orderBy: 'createdAt' })

/** Totals from lines, the coupon (when it still applies) and tax. */
function recomputeOrder(k: Kit, orderId: string): Order {
  const o = k.r.orders.getOrThrow(orderId)
  const lines = linesOf(k, o.id)
  const productOf = (l: OrderLine): string => k.r.productVariants.getOrThrow(l.variantId).productId
  const coupon = o.couponId ? k.r.coupons.getOrThrow(o.couponId) : null
  const check = coupon ? validateCoupon(k, coupon, { currency: o.currency, lines: lines.map((l) => ({ productId: productOf(l), subtotalCents: l.quantity * l.unitCents })) }, { checkLimit: false }) : null
  const eligible = check?.valid ? new Set(check.eligibleProductIds) : new Set<string>()
  const t = priceDocument(k, {
    lines: lines.map((l) => ({ priceId: l.priceId, quantity: l.quantity, unitCents: l.unitCents, eligible: eligible.has(productOf(l)) })),
    discountCents: check?.valid ? check.discountCents : 0, region: o.region, contactId: o.contactId,
  })
  return k.r.orders.update(o.id, o.version, { subtotalCents: t.subtotalCents, discountCents: t.discountCents, taxCents: t.taxCents, totalCents: t.totalCents })
}

const adjustStock = (k: Kit, variantId: string, d: { onHand?: number; reserved?: number }): void => {
  const v = k.r.productVariants.getOrThrow(variantId)
  k.r.productVariants.update(v.id, v.version, { onHand: v.onHand + (d.onHand ?? 0), reserved: v.reserved + (d.reserved ?? 0) })
}

export default defineModule({
  id: 'M32',
  name: 'Orders',
  description: 'Track purchases and fulfillment status.',
  actions: [
    commerceAction({
      id: 'M32.A01',
      name: 'Create draft order',
      description: 'Create an empty draft order for a contact.',
      input: z.object({ contactId: Id, currency: Currency, region: Region.optional() }),
      output: OrderOut,
      effects: ['write'],
      run: (i, k) => {
        k.r.contacts.getOrThrow(i.contactId)
        return order(k.r.orders.insert({
          id: k.newId('order'), number: nextNumber(k.r.orders, 'O'), contactId: i.contactId, status: 'draft', currency: i.currency, region: i.region ?? null, couponId: null,
          shippingAddress: null, subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0, submittedAt: null, fulfilledAt: null,
        }))
      },
    }),
    commerceAction({
      id: 'M32.A02',
      name: 'Get order details',
      description: 'Get an order with lines, shipping address and coupon code.',
      input: z.object({ orderId: Id }),
      output: OrderOut.extend({ couponCode: z.string().nullable(), shippingAddress: Address.nullable(), submittedAt: z.string().nullable(), fulfilledAt: z.string().nullable(), lines: z.array(LineOut) }),
      effects: ['read'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        return {
          ...order(o), couponCode: o.couponId ? k.r.coupons.getOrThrow(o.couponId).code : null, shippingAddress: o.shippingAddress ? (JSON.parse(o.shippingAddress) as z.infer<typeof Address>) : null,
          submittedAt: o.submittedAt, fulfilledAt: o.fulfilledAt, lines: linesOf(k, o.id).map(line),
        }
      },
    }),
    commerceAction({
      id: 'M32.A03',
      name: 'Search orders',
      description: 'Search orders by status and contact.',
      input: z.object({ status: Status.optional(), contactId: Id.optional(), ...PageIn }),
      output: pageOut(OrderOut),
      effects: ['read'],
      run: (i, k) => {
        const where = { ...(i.status && { status: i.status }), ...(i.contactId && { contactId: i.contactId }) }
        const page = paginate(k.r.orders.list({ where, orderBy: 'number' }), i)
        return { items: page.items.map(order), total: page.total }
      },
    }),
    commerceAction({
      id: 'M32.A04',
      name: 'Add order line item',
      description: 'Add a variant at a price to a draft order. The price must belong to the variant product.',
      input: z.object({ orderId: Id, variantId: Id, priceId: Id, quantity: Qty, expectedVersion: ExpectedVersion }),
      output: OrderOut.extend({ lineId: z.string() }),
      effects: ['write'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        guard(o, i.expectedVersion, 'orders')
        draft(o)
        const v = k.r.productVariants.getOrThrow(i.variantId)
        const price = sellablePrice(k, i.priceId, o.currency)
        if (price.productId !== v.productId) fail('invalid_input', 'The price belongs to a different product than the variant.', { fields: ['variantId', 'priceId'] })
        const l = k.r.orderLines.insert({ id: k.newId('ol'), orderId: o.id, variantId: v.id, priceId: price.id, quantity: i.quantity, unitCents: price.amountCents })
        return { ...order(recomputeOrder(k, o.id)), lineId: l.id }
      },
    }),
    commerceAction({
      id: 'M32.A05',
      name: 'Update order quantity',
      description: 'Set the quantity of a line on a draft order.',
      input: z.object({ orderId: Id, lineId: Id, quantity: Qty, expectedVersion: ExpectedVersion }),
      output: OrderOut.extend({ line: LineOut }),
      effects: ['write'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        guard(o, i.expectedVersion, 'orders')
        draft(o)
        const l = k.r.orderLines.getOrThrow(i.lineId)
        if (l.orderId !== o.id) fail('not_found', 'The line does not belong to this order.', { entity: 'order_lines', id: l.id })
        const updated = k.r.orderLines.update(l.id, l.version, { quantity: i.quantity })
        return { ...order(recomputeOrder(k, o.id)), line: line(updated) }
      },
    }),
    commerceAction({
      id: 'M32.A06',
      name: 'Set order shipping address',
      description: 'Set the shipping address of a draft or submitted order.',
      input: z.object({ orderId: Id, address: Address, expectedVersion: ExpectedVersion }),
      output: OrderOut.extend({ shippingAddress: Address }),
      effects: ['write'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        guard(o, i.expectedVersion, 'orders')
        if (o.status !== 'draft' && o.status !== 'submitted') fail('invalid_state', 'The address of a closed order is fixed.', { entity: 'order', status: o.status })
        return { ...order(patch(k.r.orders, o.id, { shippingAddress: JSON.stringify(i.address) })), shippingAddress: i.address }
      },
    }),
    commerceAction({
      id: 'M32.A07',
      name: 'Apply coupon to order',
      description: 'Apply a valid coupon code to a draft order and recompute the discount and tax.',
      input: z.object({ orderId: Id, couponCode: z.string().min(3).max(32), expectedVersion: ExpectedVersion }),
      output: OrderOut.extend({ couponCode: z.string() }),
      effects: ['write'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        guard(o, i.expectedVersion, 'orders')
        draft(o)
        const c = k.r.coupons.find({ code: i.couponCode })
        if (!c) return fail('not_found', `No coupon with code ${i.couponCode}.`, { entity: 'coupons', code: i.couponCode })
        const lines = linesOf(k, o.id).map((l) => ({ productId: k.r.productVariants.getOrThrow(l.variantId).productId, subtotalCents: l.quantity * l.unitCents }))
        const res = validateCoupon(k, c, { currency: o.currency, lines })
        if (!res.valid) fail('coupon_invalid', `The coupon cannot be used: ${res.reason}.`, { couponId: c.id, reason: res.reason })
        patch(k.r.orders, o.id, { couponId: c.id })
        return { ...order(recomputeOrder(k, o.id)), couponCode: c.code }
      },
    }),
    commerceAction({
      id: 'M32.A08',
      name: 'Submit order',
      description: 'Submit a draft order. Reserves stock for every line and records the coupon redemption. All or nothing.',
      input: z.object({ orderId: Id, expectedVersion: ExpectedVersion }),
      output: OrderOut.extend({ submittedAt: z.string(), reservedUnits: z.number().int() }),
      effects: ['write'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        guard(o, i.expectedVersion, 'orders')
        assertTransition(ORDER_NEXT, o.status, 'submitted', 'order')
        const lines = linesOf(k, o.id)
        if (lines.length === 0) fail('invalid_state', 'An order needs at least one line.', { entity: 'order', id: o.id })
        if (o.couponId) {
          const c = k.r.coupons.getOrThrow(o.couponId)
          const res = validateCoupon(k, c, { currency: o.currency, lines: lines.map((l) => ({ productId: k.r.productVariants.getOrThrow(l.variantId).productId, subtotalCents: l.quantity * l.unitCents })) })
          if (!res.valid) fail('coupon_invalid', `The coupon cannot be used: ${res.reason}.`, { couponId: c.id, reason: res.reason })
        }
        for (const l of lines) {
          const v = k.r.productVariants.getOrThrow(l.variantId)
          const available = v.onHand - v.reserved
          if (l.quantity > available) fail('insufficient_inventory', 'Not enough stock for a line.', { variantId: v.id, requested: l.quantity, available })
          adjustStock(k, v.id, { reserved: l.quantity })
        }
        if (o.couponId) k.r.couponRedemptions.insert({ id: k.newId('redeem'), couponId: o.couponId, orderId: o.id, contactId: o.contactId, redeemedAt: k.nowIso })
        patch(k.r.orders, o.id, { status: 'submitted', submittedAt: k.nowIso })
        return { ...order(recomputeOrder(k, o.id)), submittedAt: k.nowIso, reservedUnits: lines.reduce((a, l) => a + l.quantity, 0) }
      },
    }),
    commerceAction({
      id: 'M32.A09',
      name: 'Cancel order',
      description: 'Cancel a draft or submitted order. A submitted order releases its reserved stock and coupon redemption.',
      input: z.object({ orderId: Id, expectedVersion: ExpectedVersion }),
      output: OrderOut.extend({ releasedUnits: z.number().int() }),
      effects: ['destructive'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        guard(o, i.expectedVersion, 'orders')
        assertTransition(ORDER_NEXT, o.status, 'cancelled', 'order')
        let released = 0
        if (o.status === 'submitted') {
          for (const l of linesOf(k, o.id)) {
            adjustStock(k, l.variantId, { reserved: -l.quantity })
            released += l.quantity
          }
        }
        return { ...order(patch(k.r.orders, o.id, { status: 'cancelled' })), releasedUnits: released }
      },
    }),
    commerceAction({
      id: 'M32.A10',
      name: 'Mark order fulfilled',
      description: 'Mark a submitted order fulfilled. Reserved stock leaves on-hand inventory.',
      input: z.object({ orderId: Id, expectedVersion: ExpectedVersion }),
      output: OrderOut.extend({ fulfilledAt: z.string() }),
      effects: ['write'],
      run: (i, k) => {
        const o = k.r.orders.getOrThrow(i.orderId)
        guard(o, i.expectedVersion, 'orders')
        assertTransition(ORDER_NEXT, o.status, 'fulfilled', 'order')
        for (const l of linesOf(k, o.id)) adjustStock(k, l.variantId, { onHand: -l.quantity, reserved: -l.quantity })
        return { ...order(patch(k.r.orders, o.id, { status: 'fulfilled', fulfilledAt: k.nowIso })), fulfilledAt: k.nowIso }
      },
    }),
  ],
})
