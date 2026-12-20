import { z } from 'zod'
import type { Product, ProductVariant } from '../domain/commerce.js'
import { defineModule } from '../registry/index.js'
import { fail } from './_commerce/errors.js'
import { commerceAction, guard, patch, requireFields } from './_commerce/kit.js'
import { PageIn, pageOut, paginate } from './_commerce/page.js'
import { Category, ExpectedVersion, Id, Name, Sku, Text } from './_commerce/schemas.js'

const ProductOut = z.object({
  id: z.string(),
  version: z.number().int(),
  name: z.string(),
  description: z.string().nullable(),
  taxCategory: z.string().nullable(),
  status: z.enum(['active', 'archived']),
})
const VariantOut = z.object({
  id: z.string(),
  version: z.number().int(),
  productId: z.string(),
  sku: z.string().nullable(),
  name: z.string(),
  onHand: z.number().int(),
  reserved: z.number().int(),
  available: z.number().int(),
})
const product = (p: Product) => ({ id: p.id, version: p.version, name: p.name, description: p.description, taxCategory: p.taxCategory, status: p.status })
const variant = (v: ProductVariant) => ({ id: v.id, version: v.version, productId: v.productId, sku: v.sku, name: v.name, onHand: v.onHand, reserved: v.reserved, available: v.onHand - v.reserved })

const activeProduct = (p: Product): void => {
  if (p.status === 'archived') fail('archived', 'The product is archived.', { entity: 'product', id: p.id })
}

export default defineModule({
  id: 'M25',
  name: 'Products',
  description: 'Manage items offered for purchase.',
  actions: [
    commerceAction({
      id: 'M25.A01',
      name: 'Create product',
      description: 'Create an active product with a name, optional description and tax category.',
      input: z.object({ name: Name, description: Text.optional(), taxCategory: Category.optional() }),
      output: ProductOut,
      effects: ['write'],
      run: (i, k) => product(k.r.products.insert({ id: k.newId('prod'), name: i.name, description: i.description ?? null, taxCategory: i.taxCategory ?? null, status: 'active' })),
    }),
    commerceAction({
      id: 'M25.A02',
      name: 'Get product details',
      description: 'Get a product with its variants, stock and active price count.',
      input: z.object({ productId: Id }),
      output: ProductOut.extend({ variants: z.array(VariantOut), activePriceCount: z.number().int() }),
      effects: ['read'],
      run: (i, k) => {
        const p = k.r.products.getOrThrow(i.productId)
        return {
          ...product(p),
          variants: k.r.productVariants.list({ where: { productId: p.id }, orderBy: 'createdAt' }).map(variant),
          activePriceCount: k.r.prices.count({ productId: p.id, status: 'active' }),
        }
      },
    }),
    commerceAction({
      id: 'M25.A03',
      name: 'Search products',
      description: 'Search products by name text and status. Empty results return no items.',
      input: z.object({ query: z.string().min(1).max(80).optional(), status: z.enum(['active', 'archived']).optional(), ...PageIn }),
      output: pageOut(ProductOut),
      effects: ['read'],
      run: (i, k) => {
        const q = i.query?.toLowerCase()
        const rows = k.r.products.list({ where: i.status ? { status: i.status } : {}, orderBy: 'name' }).filter((p) => !q || p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q))
        const page = paginate(rows, i)
        return { items: page.items.map(product), total: page.total }
      },
    }),
    commerceAction({
      id: 'M25.A04',
      name: 'Update product details',
      description: 'Change the name, description or tax category of an active product.',
      input: z.object({ productId: Id, name: Name.optional(), description: Text.nullable().optional(), taxCategory: Category.nullable().optional(), expectedVersion: ExpectedVersion }),
      output: ProductOut,
      effects: ['write'],
      run: (i, k) => {
        requireFields(i, ['name', 'description', 'taxCategory'], 'M25.A04')
        const p = k.r.products.getOrThrow(i.productId)
        guard(p, i.expectedVersion, 'product')
        activeProduct(p)
        return product(patch(k.r.products, p.id, {
          ...(i.name !== undefined && { name: i.name }),
          ...(i.description !== undefined && { description: i.description }),
          ...(i.taxCategory !== undefined && { taxCategory: i.taxCategory }),
        }))
      },
    }),
    commerceAction({
      id: 'M25.A05',
      name: 'Archive product',
      description: 'Archive a product and its active prices. Blocked while stock is reserved.',
      input: z.object({ productId: Id, expectedVersion: ExpectedVersion }),
      output: ProductOut.extend({ archivedPrices: z.number().int() }),
      effects: ['destructive'],
      run: (i, k) => {
        const p = k.r.products.getOrThrow(i.productId)
        guard(p, i.expectedVersion, 'product')
        activeProduct(p)
        const reserved = k.r.productVariants.list({ where: { productId: p.id } }).filter((v) => v.reserved > 0)
        if (reserved.length) fail('invalid_state', 'Stock is reserved by open orders.', { variantIds: reserved.map((v) => v.id) })
        const prices = k.r.prices.list({ where: { productId: p.id, status: 'active' } })
        for (const pr of prices) k.r.prices.update(pr.id, pr.version, { status: 'archived', isDefault: false })
        return { ...product(patch(k.r.products, p.id, { status: 'archived' })), archivedPrices: prices.length }
      },
    }),
    commerceAction({
      id: 'M25.A06',
      name: 'Add product variant',
      description: 'Add a variant with optional SKU and opening stock to an active product.',
      input: z.object({ productId: Id, name: Name, sku: Sku.optional(), onHand: z.number().int().min(0).max(1_000_000).default(0) }),
      output: VariantOut,
      effects: ['write'],
      run: (i, k) => {
        activeProduct(k.r.products.getOrThrow(i.productId))
        return variant(k.r.productVariants.insert({ id: k.newId('var'), productId: i.productId, name: i.name, sku: i.sku ?? null, onHand: i.onHand, reserved: 0 }))
      },
    }),
    commerceAction({
      id: 'M25.A07',
      name: 'Update product variant',
      description: 'Rename a product variant.',
      input: z.object({ variantId: Id, name: Name, expectedVersion: ExpectedVersion }),
      output: VariantOut,
      effects: ['write'],
      run: (i, k) => {
        const v = k.r.productVariants.getOrThrow(i.variantId)
        guard(v, i.expectedVersion, 'product_variants')
        return variant(patch(k.r.productVariants, v.id, { name: i.name }))
      },
    }),
    commerceAction({
      id: 'M25.A08',
      name: 'Set product SKU',
      description: 'Set or clear the SKU of a variant. SKUs are unique in the workspace.',
      input: z.object({ variantId: Id, sku: Sku.nullable(), expectedVersion: ExpectedVersion }),
      output: VariantOut,
      effects: ['write'],
      run: (i, k) => {
        const v = k.r.productVariants.getOrThrow(i.variantId)
        guard(v, i.expectedVersion, 'product_variants')
        return variant(patch(k.r.productVariants, v.id, { sku: i.sku }))
      },
    }),
    commerceAction({
      id: 'M25.A09',
      name: 'Set inventory quantity',
      description: 'Set the on-hand stock of a variant. It cannot drop below the reserved quantity.',
      input: z.object({ variantId: Id, onHand: z.number().int().min(0).max(1_000_000), expectedVersion: ExpectedVersion }),
      output: VariantOut,
      effects: ['write'],
      run: (i, k) => {
        const v = k.r.productVariants.getOrThrow(i.variantId)
        guard(v, i.expectedVersion, 'product_variants')
        if (i.onHand < v.reserved) fail('insufficient_inventory', 'On-hand stock cannot be lower than the reserved quantity.', { variantId: v.id, reserved: v.reserved, requested: i.onHand })
        return variant(patch(k.r.productVariants, v.id, { onHand: i.onHand }))
      },
    }),
    commerceAction({
      id: 'M25.A10',
      name: 'Get inventory availability',
      description: 'Get on-hand, reserved and available stock for one variant or all variants of a product.',
      input: z.object({ productId: Id.optional(), variantId: Id.optional() }),
      output: z.object({ items: z.array(VariantOut), totalAvailable: z.number().int() }),
      effects: ['read'],
      run: (i, k) => {
        if ((i.productId === undefined) === (i.variantId === undefined)) fail('invalid_input', 'Provide exactly one of productId or variantId.', { fields: ['productId', 'variantId'] })
        const rows = i.variantId !== undefined
          ? [k.r.productVariants.getOrThrow(i.variantId)]
          : (k.r.products.getOrThrow(i.productId as string), k.r.productVariants.list({ where: { productId: i.productId as string }, orderBy: 'createdAt' }))
        const items = rows.map(variant)
        return { items, totalAvailable: items.reduce((a, v) => a + v.available, 0) }
      },
    }),
  ],
})
