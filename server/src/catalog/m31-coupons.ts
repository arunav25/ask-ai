import { z } from 'zod'
import type { Coupon } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { type Kit, commerceAction, guard, patch } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { Currency, ExpectedVersion, Id, IsoInstant, Text } from './_commerce/schemas.js'
import { MAX_CENTS } from './_commerce/money.js'
import { redemptionCount, validateCoupon } from './_commerce/pricing.js'

const Code = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{2,31}$/, 'Use 3 to 32 upper case letters, digits, _ or -')
const CouponOut = z.object({
  id: z.string(),
  version: z.number().int(),
  code: z.string(),
  description: z.string().nullable(),
  kind: z.enum(['percent', 'fixed']),
  value: z.number().int(),
  currency: z.string().nullable(),
  validFrom: z.string().nullable(),
  validTo: z.string().nullable(),
  maxRedemptions: z.number().int().nullable(),
  active: z.boolean(),
})
const coupon = (c: Coupon) => ({
  id: c.id, version: c.version, code: c.code, description: c.description, kind: c.kind, value: c.kind === 'percent' ? c.valueBps : c.valueCents,
  currency: c.currency, validFrom: c.validFrom, validTo: c.validTo, maxRedemptions: c.maxRedemptions, active: c.active,
})
const redemptions = (k: Kit, c: Coupon): number => redemptionCount(k.ctx.storage, k.ctx.workspace.id, c.id)

function checkValue(kind: Coupon['kind'], value: number): void {
  const max = kind === 'percent' ? 10_000 : MAX_CENTS
  if (value < 1 || value > max) fail('invalid_input', `A ${kind} coupon value must be between 1 and ${max}.`, { path: 'value' })
}
function checkWindow(from: string | null, to: string | null): void {
  if (from && to && Date.parse(from) >= Date.parse(to)) fail('invalid_input', 'validFrom must be before validTo.', { path: 'validTo' })
}

export default defineModule({
  id: 'M31',
  name: 'Coupons',
  description: 'Configure and validate promotional discounts.',
  actions: [
    commerceAction({
      id: 'M31.A01',
      name: 'Create coupon',
      description: 'Create an active percent (basis points) or fixed (cents) coupon with a unique code.',
      input: z.object({
        code: Code, description: Text.optional(), kind: z.enum(['percent', 'fixed']), value: z.number().int().min(1).max(MAX_CENTS),
        currency: Currency.optional(), validFrom: IsoInstant.optional(), validTo: IsoInstant.optional(), maxRedemptions: z.number().int().min(1).max(1_000_000).optional(),
      }),
      output: CouponOut,
      effects: ['write'],
      run: (i, k) => {
        checkValue(i.kind, i.value)
        if (i.kind === 'fixed' && !i.currency) fail('invalid_input', 'A fixed coupon needs a currency.', { path: 'currency' })
        checkWindow(i.validFrom ?? null, i.validTo ?? null)
        return coupon(k.r.coupons.insert({
          id: k.newId('coupon'), code: i.code, description: i.description ?? null, kind: i.kind,
          valueBps: i.kind === 'percent' ? i.value : 0, valueCents: i.kind === 'fixed' ? i.value : 0,
          currency: i.kind === 'fixed' ? (i.currency ?? null) : null, validFrom: i.validFrom ?? null, validTo: i.validTo ?? null,
          maxRedemptions: i.maxRedemptions ?? null, active: true,
        }))
      },
    }),
    commerceAction({
      id: 'M31.A02',
      name: 'Get coupon details',
      description: 'Get a coupon by id or code with its redemption count and product restrictions.',
      input: z.object({ couponId: Id.optional(), code: Code.optional() }),
      output: CouponOut.extend({ redemptions: z.number().int(), productIds: z.array(z.string()) }),
      effects: ['read'],
      run: (i, k) => {
        if ((i.couponId === undefined) === (i.code === undefined)) fail('invalid_input', 'Provide exactly one of couponId or code.', { fields: ['couponId', 'code'] })
        const c = i.couponId !== undefined ? k.r.coupons.getOrThrow(i.couponId) : k.r.coupons.find({ code: i.code as string })
        if (!c) return fail('not_found', `No coupon with code ${i.code}.`, { entity: 'coupons', code: i.code })
        const productIds = k.r.couponProducts.list({ where: { couponId: c.id } }).map((x) => x.productId).sort()
        return { ...coupon(c), redemptions: redemptions(k, c), productIds }
      },
    }),
    commerceAction({
      id: 'M31.A03',
      name: 'Search coupons',
      description: 'Search coupons by code text and active flag.',
      input: z.object({ query: z.string().min(1).max(32).optional(), active: z.boolean().optional(), ...PageIn }),
      output: pageOut(CouponOut),
      effects: ['read'],
      run: (i, k) => {
        const q = i.query?.toUpperCase()
        const rows = k.r.coupons.list({ where: i.active === undefined ? {} : { active: i.active }, orderBy: 'code' }).filter((c) => !q || c.code.includes(q))
        const page = paginate(rows, i)
        return { items: page.items.map(coupon), total: page.total }
      },
    }),
    commerceAction({
      id: 'M31.A04',
      name: 'Update coupon description',
      description: 'Set or clear the description of a coupon.',
      input: z.object({ couponId: Id, description: Text.nullable(), expectedVersion: ExpectedVersion }),
      output: CouponOut,
      effects: ['write'],
      run: (i, k) => {
        const c = k.r.coupons.getOrThrow(i.couponId)
        guard(c, i.expectedVersion, 'coupons')
        return coupon(patch(k.r.coupons, c.id, { description: i.description }))
      },
    }),
    commerceAction({
      id: 'M31.A05',
      name: 'Set discount value',
      description: 'Set the discount of a coupon: basis points for percent, cents for fixed.',
      input: z.object({ couponId: Id, value: z.number().int().min(1).max(MAX_CENTS), expectedVersion: ExpectedVersion }),
      output: CouponOut,
      effects: ['write'],
      run: (i, k) => {
        const c = k.r.coupons.getOrThrow(i.couponId)
        guard(c, i.expectedVersion, 'coupons')
        checkValue(c.kind, i.value)
        return coupon(patch(k.r.coupons, c.id, c.kind === 'percent' ? { valueBps: i.value } : { valueCents: i.value }))
      },
    }),
    commerceAction({
      id: 'M31.A06',
      name: 'Set coupon validity window',
      description: 'Set the start and end instants of a coupon. The window is half-open: it includes the start and excludes the end.',
      input: z.object({ couponId: Id, validFrom: IsoInstant.nullable(), validTo: IsoInstant.nullable(), expectedVersion: ExpectedVersion }),
      output: CouponOut,
      effects: ['write'],
      run: (i, k) => {
        const c = k.r.coupons.getOrThrow(i.couponId)
        guard(c, i.expectedVersion, 'coupons')
        checkWindow(i.validFrom, i.validTo)
        return coupon(patch(k.r.coupons, c.id, { validFrom: i.validFrom, validTo: i.validTo }))
      },
    }),
    commerceAction({
      id: 'M31.A07',
      name: 'Set redemption limit',
      description: 'Set the maximum redemptions of a coupon, or null for unlimited. It cannot be below current redemptions.',
      input: z.object({ couponId: Id, maxRedemptions: z.number().int().min(1).max(1_000_000).nullable(), expectedVersion: ExpectedVersion }),
      output: CouponOut.extend({ redemptions: z.number().int() }),
      effects: ['write'],
      run: (i, k) => {
        const c = k.r.coupons.getOrThrow(i.couponId)
        guard(c, i.expectedVersion, 'coupons')
        const used = redemptions(k, c)
        if (i.maxRedemptions !== null && i.maxRedemptions < used) fail('invalid_state', 'The limit is below the current redemptions.', { redemptions: used, requested: i.maxRedemptions })
        return { ...coupon(patch(k.r.coupons, c.id, { maxRedemptions: i.maxRedemptions })), redemptions: used }
      },
    }),
    commerceAction({
      id: 'M31.A08',
      name: 'Restrict coupon to products',
      description: 'Replace the products a coupon applies to. An empty list removes the restriction.',
      input: z.object({ couponId: Id, productIds: z.array(Id).max(50), expectedVersion: ExpectedVersion }),
      output: z.object({ couponId: z.string(), version: z.number().int(), productIds: z.array(z.string()) }),
      effects: ['write'],
      run: (i, k) => {
        const c = k.r.coupons.getOrThrow(i.couponId)
        guard(c, i.expectedVersion, 'coupons')
        const ids = [...new Set(i.productIds)].sort()
        for (const id of ids) k.r.products.getOrThrow(id)
        k.ctx.storage.run('DELETE FROM coupon_products WHERE coupon_id = ? AND workspace_id = ?', c.id, k.ctx.workspace.id)
        for (const productId of ids) k.r.couponProducts.insert({ id: k.newId('cp'), couponId: c.id, productId })
        const updated = patch(k.r.coupons, c.id, {})
        return { couponId: c.id, version: updated.version, productIds: ids }
      },
    }),
    commerceAction({
      id: 'M31.A09',
      name: 'Validate coupon for order',
      description: 'Check a coupon against products, subtotal and currency. Read-only. Returns valid or a reason code.',
      input: z.object({
        couponId: Id, currency: Currency,
        lines: z.array(z.object({ productId: Id, subtotalCents: z.number().int().min(0).max(MAX_CENTS) })).min(1).max(100),
      }),
      output: z.object({
        valid: z.boolean(),
        reason: z.enum(['inactive', 'not_started', 'expired', 'limit_reached', 'product_not_eligible', 'currency_mismatch']).optional(),
        discountCents: z.number().int(),
        eligibleProductIds: z.array(z.string()),
      }),
      effects: ['read'],
      run: (i, k) => {
        const c = k.r.coupons.getOrThrow(i.couponId)
        for (const l of i.lines) k.r.products.getOrThrow(l.productId)
        const res = validateCoupon(k, c, i)
        return res.valid ? { valid: true, discountCents: res.discountCents, eligibleProductIds: res.eligibleProductIds } : { valid: false, reason: res.reason, discountCents: 0, eligibleProductIds: [] }
      },
    }),
    commerceAction({
      id: 'M31.A10',
      name: 'Deactivate coupon',
      description: 'Deactivate a coupon so it cannot be applied. Existing redemptions stay.',
      input: z.object({ couponId: Id, expectedVersion: ExpectedVersion }),
      output: CouponOut,
      effects: ['destructive'],
      run: (i, k) => {
        const c = k.r.coupons.getOrThrow(i.couponId)
        guard(c, i.expectedVersion, 'coupons')
        if (!c.active) fail('invalid_state', 'The coupon is already inactive.', { entity: 'coupons', id: c.id })
        return coupon(patch(k.r.coupons, c.id, { active: false }))
      },
    }),
  ],
})
