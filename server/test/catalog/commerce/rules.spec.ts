import { describe, expect, it } from 'vitest'
import { allocate, applyDiscount, percentOf, roundDiv } from '../../../src/catalog/_commerce/money.js'
import { computeTax, pickTaxRule, type TaxRuleLike } from '../../../src/catalog/_commerce/tax.js'
import { ORDER_NEXT, QUOTE_NEXT, REFUND_NEXT, SUBSCRIPTION_NEXT, assertTransition, canTransition } from '../../../src/catalog/_commerce/states.js'
import { plusInterval } from '../../../src/catalog/_commerce/dates.js'

const rule = (over: Partial<TaxRuleLike> & { id: string }): TaxRuleLike => ({ region: 'US-CA', category: null, rateBps: 1000, inclusive: false, active: true, ...over })

describe('money rules', () => {
  it('rounds half up on integer cents', () => {
    expect(roundDiv(5, 2)).toBe(3)
    expect(roundDiv(4, 2)).toBe(2)
    expect(roundDiv(1, 3)).toBe(0)
    expect(percentOf(1000, 725)).toBe(73) // 72.5
    expect(percentOf(999, 1000)).toBe(100) // 99.9
    expect(percentOf(5, 1000)).toBe(1) // 0.5
    expect(percentOf(4, 1000)).toBe(0) // 0.4
    expect(() => roundDiv(-1, 2)).toThrow(RangeError)
    expect(() => roundDiv(1.5, 2)).toThrow(RangeError)
  })
  it('clamps discounts to the subtotal', () => {
    expect(applyDiscount(1000, { kind: 'percent', value: 2500 })).toBe(250)
    expect(applyDiscount(1000, { kind: 'fixed', value: 5000 })).toBe(1000)
    expect(applyDiscount(1000, null)).toBe(0)
  })
  it('allocates so parts add up to the total', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([33, 33, 34])
    expect(allocate(10, [0, 5, 0, 5])).toEqual([0, 5, 0, 5])
    expect(allocate(7, [0, 0])).toEqual([0, 0])
    const parts = allocate(1001, [3, 7, 11, 13])
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1001)
  })
})

describe('tax rule application', () => {
  const rules = [
    rule({ id: 'r-any', region: '*', rateBps: 500 }),
    rule({ id: 'r-ca', region: 'US-CA', rateBps: 725 }),
    rule({ id: 'r-ca-goods', region: 'US-CA', category: 'goods', rateBps: 800 }),
    rule({ id: 'r-ny-off', region: 'US-NY', rateBps: 888, active: false }),
    rule({ id: 'r-star-goods', region: '*', category: 'goods', rateBps: 600 }),
  ]
  it('prefers region over category, then category over none, and skips inactive rules', () => {
    expect(pickTaxRule(rules, 'US-CA', 'goods')?.id).toBe('r-ca-goods')
    expect(pickTaxRule(rules, 'US-CA', 'services')?.id).toBe('r-ca')
    expect(pickTaxRule(rules, 'US-CA', null)?.id).toBe('r-ca')
    expect(pickTaxRule(rules, 'US-NY', null)?.id).toBe('r-any')
    expect(pickTaxRule(rules, 'JP', 'goods')?.id).toBe('r-star-goods')
    expect(pickTaxRule(rules, null, 'goods')).toBeUndefined()
    expect(pickTaxRule([rule({ id: 'x', region: 'DE' })], 'FR', null)).toBeUndefined()
  })
  it('breaks ties by lowest id', () => {
    expect(pickTaxRule([rule({ id: 'b' }), rule({ id: 'a' })], 'US-CA', null)?.id).toBe('a')
  })
  it('computes exclusive, inclusive, exempt and no-rule results', () => {
    expect(computeTax(10_000, rule({ id: 'e', rateBps: 725 }), false)).toMatchObject({ netCents: 10_000, taxCents: 725, grossCents: 10_725 })
    expect(computeTax(11_900, rule({ id: 'i', rateBps: 1900, inclusive: true }), false)).toMatchObject({ netCents: 10_000, taxCents: 1900, grossCents: 11_900 })
    expect(computeTax(10_000, rule({ id: 'e' }), true)).toMatchObject({ taxCents: 0, grossCents: 10_000, exempt: true })
    expect(computeTax(10_000, undefined, false)).toMatchObject({ ruleId: null, taxCents: 0, grossCents: 10_000 })
    const odd = computeTax(1001, rule({ id: 'i', rateBps: 1900, inclusive: true }), false)
    expect(odd.netCents + odd.taxCents).toBe(1001)
  })
})

describe('state machines and dates', () => {
  it('only allow the declared transitions', () => {
    expect(canTransition(QUOTE_NEXT, 'draft', 'sent')).toBe(true)
    expect(canTransition(QUOTE_NEXT, 'draft', 'converted')).toBe(false)
    expect(canTransition(ORDER_NEXT, 'fulfilled', 'cancelled')).toBe(false)
    expect(canTransition(REFUND_NEXT, 'requested', 'executed')).toBe(false)
    expect(canTransition(SUBSCRIPTION_NEXT, 'cancelled', 'active')).toBe(false)
    expect(() => assertTransition(REFUND_NEXT, 'executed', 'rejected', 'refund')).toThrow(/cannot become/)
  })
  it('clamps month ends when adding intervals', () => {
    expect(plusInterval('2026-01-31', 'month')).toBe('2026-02-28')
    expect(plusInterval('2028-01-31', 'month')).toBe('2028-02-29')
    expect(plusInterval('2026-12-15', 'month')).toBe('2027-01-15')
    expect(plusInterval('2028-02-29', 'year')).toBe('2029-02-28')
  })
})
