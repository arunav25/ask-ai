import { describe, expect, it } from 'vitest'
import { commerceHarness } from './_harness.js'

describe('M34 tax rules', () => {
  it('M34.A01 creates an active rule', async () => {
    const h = commerceHarness()
    const out = await h.ok('M34.A01', { region: 'FR', category: 'goods', rateBps: 2000 })
    expect(h.r.taxRules.getOrThrow(out.id)).toMatchObject({ region: 'FR', category: 'goods', rateBps: 2000, inclusive: false, active: true })
  })
  it('M34.A01 rejects bad regions, rates, categories and clashing active rules', async () => {
    const h = commerceHarness()
    await h.invalid('M34.A01', { region: 'france', rateBps: 10 }, 'region')
    await h.invalid('M34.A01', { region: 'FR', rateBps: 100_001 }, 'rateBps')
    await h.invalid('M34.A01', { region: 'FR', rateBps: 10, category: 'Goods' }, 'category')
    await h.reason('M34.A01', { region: 'US-CA', category: 'goods', rateBps: 10 }, 'duplicate')
  })

  it('M34.A02 returns a rule', async () => {
    expect(await commerceHarness().ok('M34.A02', { taxRuleId: 'cm-tax-de' })).toMatchObject({ region: 'DE', rateBps: 1900, inclusive: true, active: true })
  })
  it('M34.A02 rejects a missing id and an unknown rule', async () => {
    const h = commerceHarness()
    await h.invalid('M34.A02', {}, 'taxRuleId')
    await h.reason('M34.A02', { taxRuleId: 'ghost' }, 'not_found')
  })

  it('M34.A03 lists by region and active flag; empty is not an error', async () => {
    const h = commerceHarness()
    expect((await h.ok('M34.A03', { region: 'US-CA' })).total).toBe(2)
    expect((await h.ok('M34.A03', { active: false })).items.map((t: { id: string }) => t.id)).toEqual(['cm-tax-us-ny-off'])
    expect(await h.ok('M34.A03', { region: 'JP' })).toEqual({ items: [], total: 0 })
  })
  it('M34.A03 rejects a bad region filter', async () => {
    await commerceHarness().invalid('M34.A03', { region: 'nowhere' }, 'region')
  })

  it('M34.A04 sets the rate', async () => {
    const h = commerceHarness()
    await h.ok('M34.A04', { taxRuleId: 'cm-tax-us-ca', rateBps: 900 })
    expect(h.r.taxRules.getOrThrow('cm-tax-us-ca').rateBps).toBe(900)
  })
  it('M34.A04 rejects negative rates and inactive rules', async () => {
    const h = commerceHarness()
    await h.invalid('M34.A04', { taxRuleId: 'cm-tax-us-ca', rateBps: -1 }, 'rateBps')
    await h.reason('M34.A04', { taxRuleId: 'cm-tax-us-ny-off', rateBps: 1 }, 'invalid_state')
  })

  it('M34.A05 sets the region', async () => {
    const h = commerceHarness()
    await h.ok('M34.A05', { taxRuleId: 'cm-tax-any', region: 'GB' })
    expect(h.r.taxRules.getOrThrow('cm-tax-any').region).toBe('GB')
  })
  it('M34.A05 rejects bad regions and clashes', async () => {
    const h = commerceHarness()
    await h.invalid('M34.A05', { taxRuleId: 'cm-tax-any', region: '' }, 'region')
    await h.reason('M34.A05', { taxRuleId: 'cm-tax-us-ca', region: 'DE' }, 'duplicate')
  })

  it('M34.A06 sets and clears the category', async () => {
    const h = commerceHarness()
    await h.ok('M34.A06', { taxRuleId: 'cm-tax-any', category: 'services' })
    expect(h.r.taxRules.getOrThrow('cm-tax-any').category).toBe('services')
    await h.ok('M34.A06', { taxRuleId: 'cm-tax-any', category: null })
    expect(h.r.taxRules.getOrThrow('cm-tax-any').category).toBeNull()
  })
  it('M34.A06 rejects bad categories and clashes', async () => {
    const h = commerceHarness()
    await h.invalid('M34.A06', { taxRuleId: 'cm-tax-any', category: 'Not valid' }, 'category')
    await h.reason('M34.A06', { taxRuleId: 'cm-tax-us-ca', category: 'goods' }, 'duplicate')
  })

  it('M34.A07 sets tax-inclusive pricing', async () => {
    const h = commerceHarness()
    await h.ok('M34.A07', { taxRuleId: 'cm-tax-us-ca', inclusive: true })
    expect(h.r.taxRules.getOrThrow('cm-tax-us-ca').inclusive).toBe(true)
  })
  it('M34.A07 rejects non-boolean flags and inactive rules', async () => {
    const h = commerceHarness()
    await h.invalid('M34.A07', { taxRuleId: 'cm-tax-us-ca', inclusive: 'yes' }, 'inclusive')
    await h.reason('M34.A07', { taxRuleId: 'cm-tax-us-ny-off', inclusive: true }, 'invalid_state')
  })

  it('M34.A08 records an exemption, then replaces it', async () => {
    const h = commerceHarness()
    const first = await h.ok('M34.A08', { contactId: 'contact-sarah-chen', reason: 'Non-profit', certificateRef: 'NP-1' })
    expect(first.created).toBe(true)
    expect(h.r.taxExemptions.find({ contactId: 'contact-sarah-chen' })).toMatchObject({ reason: 'Non-profit', certificateRef: 'NP-1' })
    const again = await h.ok('M34.A08', { contactId: 'contact-unique-omar', reason: 'Renewed', validTo: '2026-12-31' })
    expect(again).toMatchObject({ created: false, id: 'cm-exempt-omar', validTo: '2026-12-31', version: 2 })
  })
  it('M34.A08 rejects bad dates and unknown contacts', async () => {
    const h = commerceHarness()
    await h.invalid('M34.A08', { contactId: 'contact-sarah-chen', reason: 'x', validTo: 'never' }, 'validTo')
    await h.reason('M34.A08', { contactId: 'ghost', reason: 'x' }, 'not_found')
  })

  it('M34.A09 picks the most specific rule, handles inclusive and rounds half-up', async () => {
    const h = commerceHarness()
    const before = h.hash()
    const goods = await h.ok('M34.A09', { region: 'US-CA', lines: [{ category: 'goods', amountCents: 2500, quantity: 4 }] })
    expect(goods).toMatchObject({ totalTaxCents: 800, totalGrossCents: 10800, lines: [{ ruleId: 'cm-tax-us-ca-goods' }] })
    const services = await h.ok('M34.A09', { region: 'US-CA', lines: [{ productId: 'cm-prod-support', amountCents: 4900 }] })
    expect(services).toMatchObject({ totalTaxCents: 355, lines: [{ ruleId: 'cm-tax-us-ca' }] })
    expect((await h.ok('M34.A09', { region: 'US-CA', lines: [{ amountCents: 1000 }] })).totalTaxCents).toBe(73)
    expect(await h.ok('M34.A09', { region: 'DE', lines: [{ amountCents: 11900 }] })).toMatchObject({ totalNetCents: 10000, totalTaxCents: 1900, totalGrossCents: 11900 })
    expect((await h.ok('M34.A09', { region: 'US-NY', lines: [{ amountCents: 10000 }] })).lines[0].ruleId).toBe('cm-tax-any')
    expect(h.hash()).toBe(before)
  })
  it('M34.A09 honours exemptions, validates lines and rejects conflicting selectors', async () => {
    const h = commerceHarness()
    expect(await h.ok('M34.A09', { region: 'US-CA', contactId: 'contact-unique-omar', lines: [{ category: 'goods', amountCents: 2500 }] })).toMatchObject({ exempt: true, totalTaxCents: 0, totalGrossCents: 2500 })
    await h.invalid('M34.A09', { region: 'US-CA', lines: [] }, 'lines')
    await h.invalid('M34.A09', { region: 'US-CA', lines: [{ amountCents: -1 }] }, 'lines.0.amountCents')
    await h.reason('M34.A09', { region: 'US-CA', lines: [{ productId: 'cm-prod-widget', category: 'goods', amountCents: 1 }] }, 'invalid_input')
    await h.reason('M34.A09', { region: 'US-CA', contactId: 'ghost', lines: [{ amountCents: 1 }] }, 'not_found')
  })

  it('M34.A10 deactivates a rule so calculations ignore it', async () => {
    const h = commerceHarness()
    await h.ok('M34.A10', { taxRuleId: 'cm-tax-us-ca-goods' })
    expect(h.r.taxRules.getOrThrow('cm-tax-us-ca-goods').active).toBe(false)
    expect((await h.ok('M34.A09', { region: 'US-CA', lines: [{ category: 'goods', amountCents: 2500 }] })).lines[0].ruleId).toBe('cm-tax-us-ca')
    await h.ok('M34.A10', { taxRuleId: 'cm-tax-any' })
    await h.ok('M34.A10', { taxRuleId: 'cm-tax-us-ca' })
    expect(await h.ok('M34.A09', { region: 'US-CA', lines: [{ amountCents: 1000 }] })).toMatchObject({ totalTaxCents: 0, lines: [{ ruleId: null }] })
  })
  it('M34.A10 rejects rules that are already inactive', async () => {
    const h = commerceHarness()
    await h.reason('M34.A10', { taxRuleId: 'cm-tax-us-ny-off' }, 'invalid_state')
    await h.invalid('M34.A10', {}, 'taxRuleId')
  })
})
