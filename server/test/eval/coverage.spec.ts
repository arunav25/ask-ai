import { describe, expect, it } from 'vitest'
import { computeCoverage } from '../../src/eval/coverage.js'
import { evalRegistry } from '../../src/eval/harness.js'
import { coverageOf } from '../../src/eval/dataset.js'
import { loadDataset, readCaseTypes, readModuleIds } from '../../src/eval/loader.js'
import type { Scenario } from '../../src/eval/schema.js'

const ds = loadDataset()
const registryIds = async (): Promise<Set<string>> => new Set((await evalRegistry()).list().map((a) => a.id))

describe('the committed dataset', () => {
  it('has 100 or more scenarios, all 50 modules, all 7 case types and a held-out share', async () => {
    const { coverage, caseTypes } = coverageOf(ds.scenarios, await evalRegistry())
    expect(coverage.problems).toEqual([])
    expect(coverage.total).toBeGreaterThanOrEqual(100)
    expect(Object.keys(coverage.modules)).toHaveLength(50)
    expect(caseTypes).toHaveLength(7)
    expect(coverage.heldout).toBeGreaterThanOrEqual(20)
    for (const m of readModuleIds()) expect(coverage.modules[m]!.caseTypes.length).toBeGreaterThanOrEqual(2)
  })
  it('covers the seven journeys and has near-misses with a forbidden effect', () => {
    expect(new Set(ds.scenarios.map((s) => s.journey).filter(Boolean))).toEqual(new Set(['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7']))
    const near = ds.scenarios.filter((s) => s.kinds.includes('near_miss'))
    expect(near.length).toBeGreaterThanOrEqual(5)
    for (const s of near) expect(s.forbiddenEffects.length).toBeGreaterThan(0)
  })
  it('keeps each held-out scenario on the same actions as its dev scenario, in other words', () => {
    const held = ds.scenarios.filter((s) => s.split === 'heldout')
    expect(held.length).toBeGreaterThanOrEqual(20)
    for (const h of held) {
      const dev = ds.scenarios.find((s) => s.id === h.pairedWith)!
      expect(dev.split).toBe('dev')
      expect(h.expectedActions[0]!.groups).toEqual(dev.expectedActions[0]!.groups)
      expect(h.turns[0]!.user).not.toBe(dev.turns[0]!.user)
    }
  })
  it('gives every scenario an action or result expectation and a state or forbidden assertion', () => {
    for (const s of ds.scenarios) {
      expect(s.expectedActions.length + s.expectedResult.length, s.id).toBeGreaterThan(0)
      expect(s.stateAssertions.length + s.forbiddenEffects.length, s.id).toBeGreaterThan(0)
    }
  })
})

describe('the coverage check fails when something is removed', () => {
  const run = async (list: Scenario[]) => computeCoverage(list, { registryActionIds: await registryIds(), moduleIds: readModuleIds(), caseTypes: readCaseTypes() }).problems
  it('a module', async () => {
    const problems = await run(ds.scenarios.filter((s) => !s.modules.includes('M37')))
    expect(problems.some((p) => p.includes('M37'))).toBe(true)
  })
  it('a case type', async () => {
    const problems = await run(ds.scenarios.filter((s) => s.caseType !== 'follow_up'))
    expect(problems.some((p) => p.includes('follow_up'))).toBe(true)
  })
  it('the total, the held-out share, an action id, a duplicate id and a missing assertion', async () => {
    expect((await run(ds.scenarios.slice(0, 90))).some((p) => p.includes('need 100'))).toBe(true)
    expect((await run(ds.scenarios.filter((s) => s.split === 'dev'))).some((p) => p.includes('held-out'))).toBe(true)
    const bad = structuredClone(ds.scenarios.find((s) => s.caseType === 'direct')!)
    bad.expectedActions[0]!.groups[0]!.invocations[0]!.actionId = 'M01.A99'
    expect((await run([bad, ...ds.scenarios.filter((s) => s.id !== bad.id)])).some((p) => p.includes('unknown action id M01.A99'))).toBe(true)
    expect((await run([...ds.scenarios, ds.scenarios[0]!])).some((p) => p.includes('duplicate'))).toBe(true)
    const empty = { ...structuredClone(ds.scenarios[1]!), stateAssertions: [], forbiddenEffects: [] }
    expect((await run([ds.scenarios[0]!, empty, ...ds.scenarios.slice(2)])).some((p) => p.includes('no state or forbidden'))).toBe(true)
  })
  it('a near-miss without a forbidden effect', async () => {
    const s = { ...structuredClone(ds.scenarios.find((x) => x.kinds.includes('near_miss'))!), forbiddenEffects: [] as Scenario['forbiddenEffects'] }
    expect((await run([s])).some((p) => p.includes('near-miss'))).toBe(true)
  })
})
