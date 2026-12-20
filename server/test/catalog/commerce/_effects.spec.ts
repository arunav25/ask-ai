import { describe, expect, it } from 'vitest'
import { loadRegistry } from '../../../src/registry/index.js'

const R = 'read'
const W = 'write'
const D = 'destructive'
const WE = 'write+external'
/** The reviewed effect classification. Destructive and external actions trigger confirmation (T07). */
const TABLE: Record<string, string[]> = {
  M25: [W, R, R, W, D, W, W, W, W, R],
  M26: [W, R, R, W, W, W, W, W, W, D],
  M27: [W, R, R, W, W, W, W, WE, W, W],
  M28: [W, R, R, W, W, W, WE, WE, D, R],
  M29: [W, R, D, WE, R, R, W, D, W, R],
  M30: [W, R, R, W, W, W, W, W, D, R],
  M31: [W, R, R, W, W, W, W, W, R, D],
  M32: [W, R, R, W, W, W, W, W, D, W],
  M33: [W, R, R, W, W, R, W, D, WE, R],
  M34: [W, R, R, W, W, W, W, W, R, D],
}

describe('commerce effects', () => {
  it('M25-M34 declare the reviewed effect classes on every action', async () => {
    const registry = await loadRegistry()
    for (const [mod, row] of Object.entries(TABLE)) {
      row.forEach((cell, i) => {
        const id = `${mod}.A${String(i + 1).padStart(2, '0')}`
        expect(registry.get(id)?.summary.effects.join('+'), id).toBe(cell === WE ? 'write+external' : cell)
      })
    }
  })

  it('M25-M34 register exactly 100 actions once each', async () => {
    const registry = await loadRegistry()
    const ids = registry.list().map((s) => s.id).filter((id) => /^M(2[5-9]|3[0-4])\./.test(id))
    expect(ids).toHaveLength(100)
    expect(new Set(ids).size).toBe(100)
  })

  it('M25-M34 destructive and external actions are the ones that need confirmation', async () => {
    const registry = await loadRegistry()
    const risky = registry.list().filter((s) => /^M(2[5-9]|3[0-4])\./.test(s.id) && s.effects.some((e) => e === 'destructive' || e === 'external')).map((s) => s.id)
    expect(risky).toEqual([
      'M25.A05', 'M26.A10', 'M27.A08', 'M28.A07', 'M28.A08', 'M28.A09', 'M29.A03', 'M29.A04', 'M29.A08', 'M30.A09', 'M31.A10', 'M32.A09', 'M33.A08', 'M33.A09', 'M34.A10',
    ])
  })
})
