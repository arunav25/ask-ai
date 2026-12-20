import type { Scenario } from '../eval/schema.js'
import { type Group, type Maybe, measured, undef, unmeasured } from './types.js'

/** Nearest rank: the value at 1-based rank ceil(p/100 * n) of the sorted list. */
export function percentileNearestRank(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new Error('percentile of an empty list')
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[Math.min(rank, sorted.length) - 1]!
}

export function groupOf(s: Pick<Scenario, 'complexity'>): Group {
  if (s.complexity === 'direct' || s.complexity === 'complex') return s.complexity
  throw new Error(`no latency group for complexity ${String(s.complexity)}`)
}

export const LOW_N = 20

export interface LatencyCell {
  /** Every sample, including timeouts and samples without a first response. */
  n: number
  p50: Maybe<number>
  p95: Maybe<number>
  timeouts: number
  missingFirst: number
  lowN: boolean
}

/**
 * A timed-out sample counts in n and in `timeouts`, and keeps the timeout value in the distribution.
 * A null value that did not time out is a missing first response: counted, and left out of the value list.
 */
export function summarizeLatency(values: ReadonlyArray<number | null>, timedOut: readonly boolean[], timeoutMs: number): LatencyCell {
  const used: number[] = []
  let timeouts = 0
  let missingFirst = 0
  values.forEach((v, i) => {
    if (timedOut[i]) {
      timeouts++
      used.push(Math.max(timeoutMs, v ?? 0))
    } else if (v === null) missingFirst++
    else used.push(v)
  })
  used.sort((a, b) => a - b)
  return {
    n: values.length,
    p50: used.length ? measured(percentileNearestRank(used, 50)) : unmeasured,
    p95: used.length ? measured(percentileNearestRank(used, 95)) : unmeasured,
    timeouts,
    missingFirst,
    lowN: values.length < LOW_N,
  }
}

/** Relative change (now - base) / base. An absent or zero base is undefined. */
export function relChange(base: number, now: number): Maybe<number> {
  return base === 0 ? undef('baseline is zero') : measured((now - base) / base)
}
/** Percentage points between two ratios in 0..1. */
export const ppChange = (baseRatio: number, nowRatio: number): number => (nowRatio - baseRatio) * 100
