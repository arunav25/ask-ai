/**
 * Integer cent math. Rounding is half-up on non-negative integers.
 * Percentages are basis points (1% = 100 bps).
 */
import { fail } from './errors.js'

export const CURRENCIES = ['USD', 'EUR', 'GBP'] as const
export const MAX_CENTS = 10_000_000_000

/** round(n / d), halves round up. n >= 0, d > 0. */
export function roundDiv(n: number, d: number): number {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 0 || d <= 0) throw new RangeError('roundDiv needs a safe integer n >= 0 and d > 0')
  return Math.floor((2 * n + d) / (2 * d))
}

export const percentOf = (cents: number, bps: number): number => roundDiv(cents * bps, 10_000)

export type DiscountSpec = { kind: 'percent'; value: number } | { kind: 'fixed'; value: number }

/** The discount in cents, clamped to [0, subtotal]. */
export function applyDiscount(subtotal: number, d: DiscountSpec | null): number {
  if (!d) return 0
  const raw = d.kind === 'percent' ? percentOf(subtotal, d.value) : d.value
  return Math.max(0, Math.min(subtotal, raw))
}

/** Splits `total` by weight. Parts sum to `total`. The last non-zero weight absorbs the rounding remainder. */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0)
  const out = weights.map(() => 0)
  if (sum === 0 || total === 0) return out
  let last = -1
  weights.forEach((w, i) => {
    if (w > 0) last = i
  })
  let used = 0
  weights.forEach((w, i) => {
    if (i === last || w === 0) return
    out[i] = Math.floor((total * w) / sum)
    used += out[i] ?? 0
  })
  out[last] = total - used
  return out
}

export function sameCurrency(a: string, b: string, what = 'record'): void {
  if (a !== b) fail('currency_mismatch', `Currency ${b} does not match the ${what} currency ${a}.`, { expected: a, actual: b })
}
