import { describe, expect, it } from 'vitest'
import { createCatalogCache } from '../../../src/agent/improved/catalogCache.js'
import { stubIsSafe, unsafeStubs } from '../../../src/agent/improved/stubSafety.js'
import type { Plan, PlanStep } from '../../../src/agent/types.js'
import { evalRegistry } from '../../../src/eval/harness.js'

const catalog = createCatalogCache().get(await evalRegistry())
const entries = [...catalog.entries.values()]
const read = entries.find((e) => e.readOnly && e.required.length > 0)
const write = entries.find((e) => !e.readOnly && e.effects.includes('write'))
const step = (actionId: string, args: Record<string, unknown>): PlanStep => ({ id: 's1', actionId, args, dependsOn: [] })

describe('stubIsSafe', () => {
  it('finds a read and a write action in the catalog', () => {
    expect(read).toBeDefined()
    expect(write).toBeDefined()
  })
  it('accepts a read-only stub with its required args', () => {
    const args = Object.fromEntries((read?.required ?? []).map((n) => [n, 'x']))
    expect(stubIsSafe(step(read?.id ?? '', args), catalog)).toBe(true)
  })
  it('rejects a read-only stub with a missing required arg', () => {
    expect(stubIsSafe(step(read?.id ?? '', {}), catalog)).toBe(false)
  })
  it('rejects an action that changes data', () => {
    const args = Object.fromEntries((write?.required ?? []).map((n) => [n, 'x']))
    expect(stubIsSafe(step(write?.id ?? '', args), catalog)).toBe(false)
  })
  it('rejects an unknown action', () => {
    expect(stubIsSafe(step('M99.A99', {}), catalog)).toBe(false)
  })
})

describe('unsafeStubs', () => {
  it('lists only stubs that need a full schema, once each', () => {
    const args = Object.fromEntries((read?.required ?? []).map((n) => [n, 'x']))
    const plan: Plan = { kind: 'plan', steps: [step(read?.id ?? '', args), { ...step(write?.id ?? '', {}), id: 's2' }, { ...step(write?.id ?? '', {}), id: 's3' }] }
    expect(unsafeStubs(plan, [read?.id ?? '', write?.id ?? ''], catalog)).toEqual([write?.id])
    expect(unsafeStubs(plan, [], catalog)).toEqual([])
  })
})
