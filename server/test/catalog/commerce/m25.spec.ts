import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

describe('M25 products', () => {
  it('M25.A01 creates an active product readable by an independent query', async () => {
    const h = commerceHarness()
    const out = await h.ok('M25.A01', { name: 'Gizmo', taxCategory: 'goods' })
    expect(out).toMatchObject({ name: 'Gizmo', status: 'active', version: 1 })
    expect(h.r.products.getOrThrow(out.id)).toMatchObject({ name: 'Gizmo', taxCategory: 'goods', description: null })
  })
  it('M25.A01 rejects an empty name and a bad tax category', async () => {
    const h = commerceHarness()
    await h.invalid('M25.A01', { name: '' }, 'name')
    await h.invalid('M25.A01', { name: 'x', taxCategory: 'Bad Cat' }, 'taxCategory')
  })

  it('M25.A02 returns a product with variants and price count', async () => {
    const h = commerceHarness()
    const out = await h.ok('M25.A02', { productId: 'cm-prod-widget' })
    expect(out.variants.map((v: { sku: string }) => v.sku)).toEqual(['WID-L', 'WID-S', 'WID-XL'])
    expect(out.activePriceCount).toBe(2)
    expect(out.variants.find((v: { sku: string }) => v.sku === 'WID-XL').available).toBe(0)
  })
  it('M25.A02 rejects a missing id and reports unknown ids as not found', async () => {
    const h = commerceHarness()
    await h.invalid('M25.A02', {}, 'productId')
    const e = await h.reason('M25.A02', { productId: 'nope' }, 'not_found')
    expect(e.message).toContain('nope')
  })

  it('M25.A03 searches by text and status and tells empty from error', async () => {
    const h = commerceHarness()
    expect((await h.ok('M25.A03', { query: 'widget' })).items.map((p: { id: string }) => p.id)).toEqual(['cm-prod-widget'])
    expect((await h.ok('M25.A03', { status: 'archived' })).total).toBe(1)
    expect(await h.ok('M25.A03', { query: 'zzz' })).toEqual({ items: [], total: 0 })
    expect((await h.ok('M25.A03', { limit: 1 })).items).toHaveLength(1)
  })
  it('M25.A03 rejects a page size over 50', async () => {
    await commerceHarness().invalid('M25.A03', { limit: 51 }, 'limit')
  })

  it('M25.A04 updates fields and bumps the version', async () => {
    const h = commerceHarness()
    const out = await h.ok('M25.A04', { productId: 'cm-prod-widget', name: 'Widget Pro', taxCategory: null })
    expect(out).toMatchObject({ name: 'Widget Pro', taxCategory: null, version: 2 })
    expect(h.r.products.getOrThrow('cm-prod-widget').name).toBe('Widget Pro')
  })
  it('M25.A04 rejects empty updates, archived products and stale versions', async () => {
    const h = commerceHarness()
    await h.invalid('M25.A04', { productId: 'cm-prod-widget', name: '' }, 'name')
    await h.reason('M25.A04', { productId: 'cm-prod-widget' }, 'invalid_input')
    await h.reason('M25.A04', { productId: 'cm-prod-legacy', name: 'x' }, 'archived')
    const e = await h.reason('M25.A04', { productId: 'cm-prod-widget', name: 'x', expectedVersion: 5 }, 'version_conflict')
    expect(e.reason).toBe('version_conflict')
  })

  it('M25.A05 archives a product and its prices', async () => {
    const h = commerceHarness()
    const out = await h.ok('M25.A05', { productId: 'cm-prod-support' })
    expect(out).toMatchObject({ status: 'archived', archivedPrices: 2 })
    expect(h.r.prices.list({ where: { productId: 'cm-prod-support' } }).every((p) => p.status === 'archived' && !p.isDefault)).toBe(true)
  })
  it('M25.A05 is blocked by reserved stock and repeat archives', async () => {
    const h = commerceHarness()
    await h.reason('M25.A05', { productId: 'cm-prod-widget' }, 'invalid_state')
    await h.reason('M25.A05', { productId: 'cm-prod-legacy' }, 'archived')
    await h.invalid('M25.A05', { productId: '' }, 'productId')
  })

  it('M25.A06 adds a variant with stock', async () => {
    const h = commerceHarness()
    const out = await h.ok('M25.A06', { productId: 'cm-prod-support', name: 'Premium seat', sku: 'SUP-PREM', onHand: 7 })
    expect(h.r.productVariants.getOrThrow(out.id)).toMatchObject({ sku: 'SUP-PREM', onHand: 7, reserved: 0 })
  })
  it('M25.A06 rejects bad stock, duplicate SKU and archived products', async () => {
    const h = commerceHarness()
    await h.invalid('M25.A06', { productId: 'cm-prod-support', name: 'x', onHand: -1 }, 'onHand')
    await h.reason('M25.A06', { productId: 'cm-prod-support', name: 'x', sku: 'WID-S' }, 'duplicate')
    await h.reason('M25.A06', { productId: 'cm-prod-legacy', name: 'x' }, 'archived')
    await h.reason('M25.A06', { productId: 'ghost', name: 'x' }, 'not_found')
  })

  it('M25.A07 renames a variant', async () => {
    const h = commerceHarness()
    await h.ok('M25.A07', { variantId: 'cm-var-widget-s', name: 'Widget mini' })
    expect(h.r.productVariants.getOrThrow('cm-var-widget-s').name).toBe('Widget mini')
  })
  it('M25.A07 rejects an empty name and a stale version', async () => {
    const h = commerceHarness()
    await h.invalid('M25.A07', { variantId: 'cm-var-widget-s', name: '' }, 'name')
    await h.reason('M25.A07', { variantId: 'cm-var-widget-s', name: 'x', expectedVersion: 9 }, 'version_conflict')
  })

  it('M25.A08 sets and clears a SKU', async () => {
    const h = commerceHarness()
    await h.ok('M25.A08', { variantId: 'cm-var-widget-s', sku: 'WID-MINI' })
    expect(h.r.productVariants.getOrThrow('cm-var-widget-s').sku).toBe('WID-MINI')
    await h.ok('M25.A08', { variantId: 'cm-var-widget-s', sku: null })
    expect(h.r.productVariants.getOrThrow('cm-var-widget-s').sku).toBeNull()
  })
  it('M25.A08 rejects a malformed or duplicate SKU', async () => {
    const h = commerceHarness()
    await h.invalid('M25.A08', { variantId: 'cm-var-widget-s', sku: 'has space' }, 'sku')
    await h.reason('M25.A08', { variantId: 'cm-var-widget-s', sku: 'WID-L' }, 'duplicate')
  })

  it('M25.A09 sets on-hand stock', async () => {
    const h = commerceHarness()
    const out = await h.ok('M25.A09', { variantId: 'cm-var-widget-l', onHand: 25 })
    expect(out).toMatchObject({ onHand: 25, available: 25 })
    expect(h.r.productVariants.getOrThrow('cm-var-widget-l').onHand).toBe(25)
  })
  it('M25.A09 cannot go below reserved stock', async () => {
    const h = commerceHarness()
    await h.invalid('M25.A09', { variantId: 'cm-var-widget-l', onHand: 1.5 }, 'onHand')
    const e = await h.reason('M25.A09', { variantId: 'cm-var-widget-s', onHand: 1 }, 'insufficient_inventory')
    expect(e.message).toMatch(/reserved/)
  })

  it('M25.A10 reports availability by product and by variant', async () => {
    const h = commerceHarness()
    expect(await h.ok('M25.A10', { variantId: 'cm-var-widget-s' })).toMatchObject({ totalAvailable: 48 })
    expect((await h.ok('M25.A10', { productId: 'cm-prod-widget' })).totalAvailable).toBe(58)
  })
  it('M25.A10 needs exactly one selector', async () => {
    const h = commerceHarness()
    await h.reason('M25.A10', {}, 'invalid_input')
    await h.reason('M25.A10', { productId: 'cm-prod-widget', variantId: 'cm-var-widget-s' }, 'invalid_input')
    await h.reason('M25.A10', { productId: 'ghost' }, 'not_found')
  })
})
