/**
 * Tax rule selection and calculation. Pure functions.
 * Candidates are active rules for the region (exact or '*') and category (exact or any).
 * The most specific wins: region match scores 2, category match scores 1. Ties go to the lowest id.
 * Exclusive: tax = round(net * rate). Inclusive: net = round(gross * 10000 / (10000 + rate)), tax = gross - net.
 * Exempt customers pay no tax.
 */
import { percentOf, roundDiv } from './money.js'

export interface TaxRuleLike {
  id: string
  region: string
  category: string | null
  rateBps: number
  inclusive: boolean
  active: boolean
}
export interface TaxResult {
  ruleId: string | null
  rateBps: number
  inclusive: boolean
  exempt: boolean
  netCents: number
  taxCents: number
  grossCents: number
}

export function pickTaxRule<R extends TaxRuleLike>(rules: readonly R[], region: string | null, category: string | null): R | undefined {
  if (!region) return undefined
  let best: R | undefined
  let bestScore = -1
  for (const r of rules) {
    if (!r.active) continue
    const regionScore = r.region === region ? 2 : r.region === '*' ? 0 : -1
    const categoryScore = r.category === null ? 0 : r.category === category ? 1 : -1
    if (regionScore < 0 || categoryScore < 0) continue
    const score = regionScore + categoryScore
    if (score > bestScore || (score === bestScore && best && r.id < best.id)) {
      best = r
      bestScore = score
    }
  }
  return best
}

export function computeTax(amountCents: number, rule: TaxRuleLike | undefined, exempt: boolean): TaxResult {
  if (!rule || exempt) {
    return { ruleId: rule?.id ?? null, rateBps: rule?.rateBps ?? 0, inclusive: rule?.inclusive ?? false, exempt, netCents: amountCents, taxCents: 0, grossCents: amountCents }
  }
  if (rule.inclusive) {
    const net = roundDiv(amountCents * 10_000, 10_000 + rule.rateBps)
    return { ruleId: rule.id, rateBps: rule.rateBps, inclusive: true, exempt: false, netCents: net, taxCents: amountCents - net, grossCents: amountCents }
  }
  const tax = percentOf(amountCents, rule.rateBps)
  return { ruleId: rule.id, rateBps: rule.rateBps, inclusive: false, exempt: false, netCents: amountCents, taxCents: tax, grossCents: amountCents + tax }
}
