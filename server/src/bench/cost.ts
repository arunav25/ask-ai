import { type Pricing, computeCostMicros } from '../llm/cost.js'
import type { LlmUsage } from '../llm/types.js'
import { type Maybe, measured, undef } from './types.js'
import { relChange } from './metrics.js'

/** Micro-USD for one request, all attempts and repairs included. Cached tokens are a separate bucket, billed once. */
export const requestCost = (u: LlmUsage, p: Pricing): number => computeCostMicros(u, p)

/** Total spend, failures included, divided by successes. */
export function costPerSuccess(totalMicros: number, successes: number): Maybe<number> {
  return successes === 0 ? undef('zero successful tasks') : measured(totalMicros / successes)
}

/** Reduction versus baseline, as a share: 0.3 means 30% cheaper. */
export function costReduction(base: Maybe<number>, now: Maybe<number>): Maybe<number> {
  if (base.status !== 'measured') return base.status === 'undefined' ? undef(`baseline cost: ${base.reason}`) : base
  if (now.status !== 'measured') return now.status === 'undefined' ? undef(`improved cost: ${now.reason}`) : now
  const r = relChange(base.value, now.value)
  return r.status === 'measured' ? measured(-r.value) : r
}
