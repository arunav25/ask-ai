import type { BaseRow } from './types.js'

export const PRODUCT_STATUSES = ['active', 'archived'] as const
export const PRICE_STATUSES = ['active', 'archived'] as const
export const INTERVALS = ['month', 'year'] as const
export const DISCOUNT_KINDS = ['percent', 'fixed'] as const
export const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'expired', 'converted'] as const
export const PAYMENT_REQUEST_STATUSES = ['open', 'cancelled', 'paid'] as const
export const PAYMENT_STATUSES = ['succeeded', 'failed'] as const
export const PAYMENT_METHODS = ['card', 'bank', 'cash'] as const
export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'paused', 'cancelled'] as const
export const ORDER_STATUSES = ['draft', 'submitted', 'cancelled', 'fulfilled'] as const
export const REFUND_STATUSES = ['requested', 'approved', 'rejected', 'executed'] as const

export type ProductStatus = (typeof PRODUCT_STATUSES)[number]
export type PriceStatus = (typeof PRICE_STATUSES)[number]
export type Interval = (typeof INTERVALS)[number]
export type DiscountKind = (typeof DISCOUNT_KINDS)[number]
export type QuoteStatus = (typeof QUOTE_STATUSES)[number]
export type PaymentRequestStatus = (typeof PAYMENT_REQUEST_STATUSES)[number]
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number]
export type OrderStatus = (typeof ORDER_STATUSES)[number]
export type RefundStatus = (typeof REFUND_STATUSES)[number]

export interface Product extends BaseRow { name: string; description: string | null; taxCategory: string | null; status: ProductStatus }
export interface ProductVariant extends BaseRow { productId: string; sku: string | null; name: string; onHand: number; reserved: number }
export interface Price extends BaseRow {
  productId: string
  label: string
  currency: string
  amountCents: number
  interval: Interval | null
  trialDays: number
  isDefault: boolean
  status: PriceStatus
}
export interface Quote extends BaseRow {
  contactId: string
  number: string
  status: QuoteStatus
  currency: string
  region: string | null
  expiresAt: string
  discountKind: DiscountKind | null
  discountValue: number
  subtotalCents: number
  discountCents: number
  taxCents: number
  totalCents: number
  invoiceId: string | null
  sentAt: string | null
  acceptedAt: string | null
}
export interface QuoteLine extends BaseRow { quoteId: string; priceId: string; description: string; quantity: number; unitCents: number }
export interface InvoiceLine extends BaseRow {
  invoiceId: string
  priceId: string | null
  description: string
  quantity: number
  unitCents: number
  taxCents: number
}
export interface PaymentRequest extends BaseRow {
  invoiceId: string
  contactId: string
  amountCents: number
  currency: string
  status: PaymentRequestStatus
}
export interface Payment extends BaseRow {
  contactId: string
  paymentRequestId: string | null
  amountCents: number
  currency: string
  status: PaymentStatus
  failureCode: string | null
  failureMessage: string | null
  method: PaymentMethod
  cardLast4: string | null
  idempotencyKey: string | null
  paidAt: string
}
export interface PaymentAllocation extends BaseRow { paymentId: string; invoiceId: string; amountCents: number; removedAt: string | null }
export interface Receipt extends BaseRow { paymentId: string; number: string; body: string }
export interface Subscription extends BaseRow {
  contactId: string
  priceId: string
  quantity: number
  status: SubscriptionStatus
  region: string | null
  trialEndsAt: string | null
  currentPeriodEnd: string
  pausedAt: string | null
  cancelledAt: string | null
  couponId: string | null
}
export interface Coupon extends BaseRow {
  code: string
  description: string | null
  kind: DiscountKind
  valueBps: number
  valueCents: number
  currency: string | null
  validFrom: string | null
  validTo: string | null
  maxRedemptions: number | null
  active: boolean
}
export interface CouponProduct extends BaseRow { couponId: string; productId: string }
export interface CouponRedemption extends BaseRow { couponId: string; orderId: string; contactId: string; redeemedAt: string }
export interface Order extends BaseRow {
  contactId: string
  number: string
  status: OrderStatus
  currency: string
  region: string | null
  couponId: string | null
  shippingAddress: string | null
  subtotalCents: number
  discountCents: number
  taxCents: number
  totalCents: number
  submittedAt: string | null
  fulfilledAt: string | null
}
export interface OrderLine extends BaseRow { orderId: string; variantId: string; priceId: string; quantity: number; unitCents: number }
export interface Refund extends BaseRow {
  paymentId: string
  amountCents: number
  status: RefundStatus
  reason: string
  approvedBy: string | null
  executedAt: string | null
}
export interface TaxRule extends BaseRow { region: string; category: string | null; rateBps: number; inclusive: boolean; active: boolean }
export interface TaxExemption extends BaseRow { contactId: string; reason: string; certificateRef: string | null; validTo: string | null }
