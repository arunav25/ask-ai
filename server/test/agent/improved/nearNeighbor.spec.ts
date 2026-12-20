import { describe, expect, it } from 'vitest'
import { sharedRegistry } from '../../helpers.js'
import { NN_CASES, TOP_K, runNearNeighbor } from './nn.js'

const rate = (rs: Array<{ top1: boolean; topK: boolean }>, k: 'top1' | 'topK') => rs.filter((r) => r[k]).length / Math.max(1, rs.length)

describe('near-neighbor action selection', () => {
  it('has enough confusable cases, including held-out paraphrases', () => {
    expect(NN_CASES.length).toBeGreaterThanOrEqual(40)
    expect(NN_CASES.filter((c) => c.heldOut).length).toBeGreaterThanOrEqual(12)
  })

  it('improved is at least as accurate as baseline, and every regression is printed', async () => {
    const reg = await sharedRegistry()
    const base = runNearNeighbor(reg, 'baseline')
    const imp = runNearNeighbor(reg, 'improved')
    const regressions = imp.flatMap((r, i) => {
      const b = base[i]!
      const out: string[] = []
      if (b.top1 && !r.top1) out.push(`${r.id}: top-1 lost (${NN_CASES[i]!.query}) -> ${r.ranked[0]}`)
      if (b.topK && !r.topK) out.push(`${r.id}: top-${TOP_K} lost (${NN_CASES[i]!.query})`)
      return out
    })
    // Regressions are reported, never hidden.
    console.log(
      `near-neighbor top-1 baseline ${(rate(base, 'top1') * 100).toFixed(1)}% improved ${(rate(imp, 'top1') * 100).toFixed(1)}%; top-${TOP_K} baseline ${(rate(base, 'topK') * 100).toFixed(1)}% improved ${(rate(imp, 'topK') * 100).toFixed(1)}%; regressions: ${regressions.length ? regressions.join(' | ') : 'none'}`,
    )
    expect(rate(imp, 'top1')).toBeGreaterThanOrEqual(rate(base, 'top1'))
    expect(rate(imp, 'topK')).toBeGreaterThanOrEqual(rate(base, 'topK'))
    // The held-out paraphrases were not used for tuning. They are checked on their own.
    const held = (rs: typeof base) => rs.filter((r) => r.heldOut)
    expect(rate(held(imp), 'top1')).toBeGreaterThanOrEqual(rate(held(base), 'top1'))
    expect(rate(held(imp), 'topK')).toBeGreaterThanOrEqual(rate(held(base), 'topK'))
  })
})
