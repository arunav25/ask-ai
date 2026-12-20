import { z } from 'zod'
import type { LlmUsage } from './types.js'

/** Rates in currency units per million tokens. source and asOf record where the rates came from. */
export interface Pricing {
  currency: 'USD'
  inputPerMTok: number
  outputPerMTok: number
  cacheReadPerMTok: number
  cacheWritePerMTok: number
  source: string
  asOf: string
}

const rate = z.number().finite().min(0)
export const pricingSchema = z.object({
  currency: z.literal('USD'),
  inputPerMTok: rate,
  outputPerMTok: rate,
  cacheReadPerMTok: rate,
  cacheWritePerMTok: rate,
  source: z.string(),
  asOf: z.string(),
})

export const zeroPricing: Pricing = {
  currency: 'USD',
  inputPerMTok: 0,
  outputPerMTok: 0,
  cacheReadPerMTok: 0,
  cacheWritePerMTok: 0,
  source: 'none',
  asOf: 'n/a',
}

export const emptyUsage: LlmUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

export function addUsage(a: LlmUsage, b: LlmUsage): LlmUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
  }
}

/**
 * Estimated cost in integer micro-USD. Buckets are disjoint (input excludes cached tokens),
 * so each token is billed once. Rounded once on the total (1 USD/MTok = 1 micro-USD/token).
 */
export function computeCostMicros(u: LlmUsage, p: Pricing): number {
  return Math.round(
    u.input * p.inputPerMTok +
      u.output * p.outputPerMTok +
      u.cacheRead * p.cacheReadPerMTok +
      u.cacheWrite * p.cacheWritePerMTok,
  )
}
export const microsToUsd = (m: number): number => m / 1_000_000
