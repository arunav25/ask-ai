import { describe, expect, it } from 'vitest'
import { addUsage, computeCostMicros, emptyUsage, type Pricing } from '../../src/llm/cost.js'
import { normalizeAnthropicUsage } from '../../src/llm/anthropicProvider.js'

const p: Pricing = { currency: 'USD', inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75, source: 'fixture', asOf: '2026-01-01' }

describe('computeCostMicros', () => {
  it.each([
    ['plain', { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 }, 3000 + 7500],
    ['cache read only', { input: 0, output: 0, cacheRead: 2000, cacheWrite: 0 }, 600],
    ['cache write only', { input: 0, output: 0, cacheRead: 0, cacheWrite: 300 }, 1125],
    ['mixed', { input: 1000, output: 500, cacheRead: 2000, cacheWrite: 300 }, 12225],
    ['zero', emptyUsage, 0],
  ])('%s', (_n, u, micros) => {
    expect(computeCostMicros(u, p)).toBe(micros)
  })

  it('does not double count cached tokens (buckets are disjoint)', () => {
    // 3000 total prompt tokens: 1000 fresh + 2000 cache reads. Cache reads are not also billed as input.
    const u = normalizeAnthropicUsage({ input_tokens: 1000, output_tokens: 0, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 })
    expect(u).toEqual({ input: 1000, output: 0, cacheRead: 2000, cacheWrite: 0 })
    expect(computeCostMicros(u, p)).toBe(1000 * 3 + 2000 * 0.3)
  })

  it('rounds once on the total', () => {
    const rates = { ...p, inputPerMTok: 0.4 }
    const one = { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }
    expect(computeCostMicros(one, rates)).toBe(0)
    expect(computeCostMicros({ ...one, input: 3 }, rates)).toBe(1)
  })

  it('treats null SDK usage fields as zero and sums usage', () => {
    const u = normalizeAnthropicUsage({ input_tokens: 5, output_tokens: 2, cache_read_input_tokens: null, cache_creation_input_tokens: null })
    expect(addUsage(u, u)).toEqual({ input: 10, output: 4, cacheRead: 0, cacheWrite: 0 })
  })
})
