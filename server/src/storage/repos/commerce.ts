import type * as C from '../../domain/commerce.js'
import type { BaseRow } from '../../domain/types.js'
import type { EntityRepo, TableSpec } from './base.js'

export const COMMERCE_SPECS = {
  products: { table: 'products', columns: ['name', 'description', 'taxCategory', 'status'] },
  productVariants: { table: 'product_variants', columns: ['productId', 'sku', 'name', 'onHand', 'reserved'] },
  prices: {
    table: 'prices',
    columns: ['productId', 'label', 'currency', 'amountCents', 'interval', 'trialDays', 'isDefault', 'status'],
    booleans: ['isDefault'],
  },
  quotes: {
    table: 'quotes',
    columns: [
      'contactId', 'number', 'status', 'currency', 'region', 'expiresAt', 'discountKind', 'discountValue',
      'subtotalCents', 'discountCents', 'taxCents', 'totalCents', 'invoiceId', 'sentAt', 'acceptedAt',
    ],
  },
  quoteLines: { table: 'quote_lines', columns: ['quoteId', 'priceId', 'description', 'quantity', 'unitCents'] },
  invoiceLines: { table: 'invoice_lines', columns: ['invoiceId', 'priceId', 'description', 'quantity', 'unitCents', 'taxCents'] },
  paymentRequests: { table: 'payment_requests', columns: ['invoiceId', 'contactId', 'amountCents', 'currency', 'status'] },
  payments: {
    table: 'payments',
    columns: [
      'contactId', 'paymentRequestId', 'amountCents', 'currency', 'status', 'failureCode', 'failureMessage',
      'method', 'cardLast4', 'idempotencyKey', 'paidAt',
    ],
  },
  paymentAllocations: { table: 'payment_allocations', columns: ['paymentId', 'invoiceId', 'amountCents', 'removedAt'] },
  receipts: { table: 'receipts', columns: ['paymentId', 'number', 'body'] },
  subscriptions: {
    table: 'subscriptions',
    columns: [
      'contactId', 'priceId', 'quantity', 'status', 'region', 'trialEndsAt', 'currentPeriodEnd', 'pausedAt',
      'cancelledAt', 'couponId',
    ],
  },
  coupons: {
    table: 'coupons',
    columns: [
      'code', 'description', 'kind', 'valueBps', 'valueCents', 'currency', 'validFrom', 'validTo',
      'maxRedemptions', 'active',
    ],
    booleans: ['active'],
  },
  couponProducts: { table: 'coupon_products', columns: ['couponId', 'productId'] },
  couponRedemptions: { table: 'coupon_redemptions', columns: ['couponId', 'orderId', 'contactId', 'redeemedAt'] },
  orders: {
    table: 'orders',
    columns: [
      'contactId', 'number', 'status', 'currency', 'region', 'couponId', 'shippingAddress', 'subtotalCents',
      'discountCents', 'taxCents', 'totalCents', 'submittedAt', 'fulfilledAt',
    ],
  },
  orderLines: { table: 'order_lines', columns: ['orderId', 'variantId', 'priceId', 'quantity', 'unitCents'] },
  refunds: { table: 'refunds', columns: ['paymentId', 'amountCents', 'status', 'reason', 'approvedBy', 'executedAt'] },
  taxRules: {
    table: 'tax_rules',
    columns: ['region', 'category', 'rateBps', 'inclusive', 'active'],
    booleans: ['inclusive', 'active'],
  },
  taxExemptions: { table: 'tax_exemptions', columns: ['contactId', 'reason', 'certificateRef', 'validTo'] },
} satisfies Record<string, TableSpec>

export interface CommerceRepos {
  products: EntityRepo<C.Product>
  productVariants: EntityRepo<C.ProductVariant>
  prices: EntityRepo<C.Price>
  quotes: EntityRepo<C.Quote>
  quoteLines: EntityRepo<C.QuoteLine>
  invoiceLines: EntityRepo<C.InvoiceLine>
  paymentRequests: EntityRepo<C.PaymentRequest>
  payments: EntityRepo<C.Payment>
  paymentAllocations: EntityRepo<C.PaymentAllocation>
  receipts: EntityRepo<C.Receipt>
  subscriptions: EntityRepo<C.Subscription>
  coupons: EntityRepo<C.Coupon>
  couponProducts: EntityRepo<C.CouponProduct>
  couponRedemptions: EntityRepo<C.CouponRedemption>
  orders: EntityRepo<C.Order>
  orderLines: EntityRepo<C.OrderLine>
  refunds: EntityRepo<C.Refund>
  taxRules: EntityRepo<C.TaxRule>
  taxExemptions: EntityRepo<C.TaxExemption>
}

export function createCommerceRepos(mk: <R extends BaseRow>(spec: TableSpec) => EntityRepo<R>): CommerceRepos {
  return {
    products: mk(COMMERCE_SPECS.products),
    productVariants: mk(COMMERCE_SPECS.productVariants),
    prices: mk(COMMERCE_SPECS.prices),
    quotes: mk(COMMERCE_SPECS.quotes),
    quoteLines: mk(COMMERCE_SPECS.quoteLines),
    invoiceLines: mk(COMMERCE_SPECS.invoiceLines),
    paymentRequests: mk(COMMERCE_SPECS.paymentRequests),
    payments: mk(COMMERCE_SPECS.payments),
    paymentAllocations: mk(COMMERCE_SPECS.paymentAllocations),
    receipts: mk(COMMERCE_SPECS.receipts),
    subscriptions: mk(COMMERCE_SPECS.subscriptions),
    coupons: mk(COMMERCE_SPECS.coupons),
    couponProducts: mk(COMMERCE_SPECS.couponProducts),
    couponRedemptions: mk(COMMERCE_SPECS.couponRedemptions),
    orders: mk(COMMERCE_SPECS.orders),
    orderLines: mk(COMMERCE_SPECS.orderLines),
    refunds: mk(COMMERCE_SPECS.refunds),
    taxRules: mk(COMMERCE_SPECS.taxRules),
    taxExemptions: mk(COMMERCE_SPECS.taxExemptions),
  }
}
