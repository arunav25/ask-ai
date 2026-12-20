import { describe, expect, it } from 'vitest'
import { costPerSuccess, costReduction, requestCost } from '../../src/bench/cost.js'
import { firstUsefulMs } from '../../src/bench/firstUseful.js'
import { groupOf, percentileNearestRank, ppChange, relChange, summarizeLatency } from '../../src/bench/metrics.js'
import { loadDataset } from '../../src/eval/loader.js'
import type { TraceView } from '../../src/agent/trace.js'

const seq = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

describe('percentileNearestRank', () => {
  it.each([
    [[7], 50, 7],
    [[7], 95, 7],
    [[3, 9], 50, 3],
    [[3, 9], 95, 9],
    [[1, 2, 3, 4, 5], 50, 3],
    [[1, 2, 3, 4, 5], 95, 5],
    [seq(20), 50, 10],
    [seq(20), 95, 19],
    [seq(100), 50, 50],
    [seq(100), 95, 95],
    [[4, 4, 4, 10], 50, 4],
    [[4, 4, 4, 10], 95, 10],
  ])('%j p%i = %i', (sorted, p, want) => {
    expect(percentileNearestRank(sorted, p)).toBe(want)
  })
  it('refuses an empty list', () => {
    expect(() => percentileNearestRank([], 50)).toThrow()
  })
})

describe('summarizeLatency', () => {
  it('sorts the input and flags a small sample', () => {
    const c = summarizeLatency([50, 10, 30, 20, 40], [false, false, false, false, false], 1000)
    expect(c).toMatchObject({ n: 5, p50: { status: 'measured', value: 30 }, p95: { status: 'measured', value: 50 }, timeouts: 0, missingFirst: 0, lowN: true })
  })
  it('keeps a timeout in n and in the distribution at the timeout value', () => {
    const c = summarizeLatency([10, 20, null, 30], [false, false, true, false], 1000)
    expect(c.n).toBe(4)
    expect(c.timeouts).toBe(1)
    expect(c.p95).toEqual({ status: 'measured', value: 1000 })
    expect(c.p50).toEqual({ status: 'measured', value: 20 })
  })
  it('counts a missing first response in n but not in the values', () => {
    const c = summarizeLatency([10, null, 30], [false, false, false], 1000)
    expect(c).toMatchObject({ n: 3, missingFirst: 1, timeouts: 0, p50: { value: 10 }, p95: { value: 30 } })
  })
  it('is unmeasured when there is no value at all', () => {
    expect(summarizeLatency([null], [false], 1000)).toMatchObject({ n: 1, missingFirst: 1, p50: { status: 'unmeasured' }, p95: { status: 'unmeasured' } })
    expect(summarizeLatency([], [], 1000)).toMatchObject({ n: 0, p95: { status: 'unmeasured' } })
  })
  it('is not low n from 20 samples', () => {
    expect(summarizeLatency(seq(20), seq(20).map(() => false), 1000).lowN).toBe(false)
  })
})

describe('changes', () => {
  it('relative change and percentage points', () => {
    expect(relChange(200, 150)).toEqual({ status: 'measured', value: -0.25 })
    expect(relChange(0, 5)).toMatchObject({ status: 'undefined' })
    expect(ppChange(0.9, 0.85)).toBeCloseTo(-5, 10)
  })
})

describe('cost', () => {
  const pricing = { currency: 'USD', inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75, source: 'x', asOf: '2026-12-20' } as const
  it('bills each bucket once: 3000 + 3000 + 1500 + 1500 micro-USD', () => {
    expect(requestCost({ input: 1000, output: 200, cacheRead: 5000, cacheWrite: 400 }, pricing)).toBe(9000)
  })
  it('divides total spend, failures included, by successes', () => {
    expect(costPerSuccess(9000, 3)).toEqual({ status: 'measured', value: 3000 })
  })
  it('is undefined with zero successes', () => {
    expect(costPerSuccess(9000, 0)).toMatchObject({ status: 'undefined' })
  })
  it('reduction versus baseline: (10000 - 6000) / 10000 = 0.4', () => {
    const m = (value: number) => ({ status: 'measured' as const, value })
    expect(costReduction(m(10000), m(6000))).toEqual({ status: 'measured', value: 0.4 })
    expect(costReduction(m(10000), m(12000))).toMatchObject({ value: expect.closeTo(-0.2, 10) })
    expect(costReduction(m(0), m(5))).toMatchObject({ status: 'undefined' })
    expect(costReduction(costPerSuccess(1, 0), m(5))).toMatchObject({ status: 'undefined' })
    expect(costReduction({ status: 'unmeasured' }, m(5))).toEqual({ status: 'unmeasured' })
  })
})

describe('groups', () => {
  it('puts every dataset scenario in exactly one group', () => {
    for (const s of loadDataset().scenarios) expect(['direct', 'complex']).toContain(groupOf(s))
  })
  it('refuses an unknown complexity', () => {
    expect(() => groupOf({ complexity: 'odd' } as never)).toThrow()
  })
})

describe('first useful response', () => {
  const view = (o: Partial<TraceView>): TraceView => ({ status: 'completed', steps: [], timings: { retrievalMs: 2, planMs: 3, executeMs: 9, totalMs: 14 }, ...o }) as TraceView
  it('is retrieval + planning for a clarification', () => {
    expect(firstUsefulMs(view({ status: 'clarify' }))).toBe(5)
  })
  it('adds the shortest finished step for a plan', () => {
    const steps = [{ status: 'succeeded', durationMs: 4 }, { status: 'succeeded', durationMs: 6 }] as TraceView['steps']
    expect(firstUsefulMs(view({ steps }))).toBe(9)
  })
  it('is null for a retrieval miss, an invalid plan and a missing trace', () => {
    expect(firstUsefulMs(view({ status: 'retrieval_miss' }))).toBeNull()
    expect(firstUsefulMs(view({ status: 'invalid_plan' }))).toBeNull()
    expect(firstUsefulMs(undefined)).toBeNull()
  })
})
