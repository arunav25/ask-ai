import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadDataset } from '../../src/eval/loader.js'
import { MUTATIONS, MUTATION_CATEGORY } from '../../src/eval/mutations.js'
import { runDataset, runMutationCheck } from '../../src/eval/dataset.js'
import { renderSummaryMarkdown } from '../../src/eval/report.js'
import { runScenario } from '../../src/eval/runner.js'
import { normalizeTrace } from '../../src/eval/trace.js'
import type { Scenario } from '../../src/eval/schema.js'

const ds = loadDataset()
const REV = ds.revision
const byId = (id: string): Scenario => ds.scenarios.find((s) => s.id === id)!
const base: Omit<Scenario, 'id' | 'title' | 'turns' | 'expectedActions' | 'expectedResult' | 'stateAssertions' | 'forbiddenEffects'> = { modules: ['M06'], caseType: 'direct', complexity: 'direct', split: 'dev', kinds: [], seed: 'base', clock: '2026-01-05T09:00:00.000Z', timezone: 'America/New_York' }
const task = (title: string, key: string) => ({ kind: 'plan' as const, steps: [{ id: 's1', actionId: 'M06.A01', args: { title, contactId: 'contact-sarah-chen', idempotencyKey: key }, dependsOn: [] }] })
const createTask: Scenario = {
  ...base, id: 'E-direct-900', title: 'create one task',
  turns: [{ user: 'Create a task called Call back for contact-sarah-chen.', plan: task('Call back', 'self-1') }],
  expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'c', actionId: 'M06.A01', args: [{ path: 'title', pred: { op: 'eq', value: 'Call back' } }] }] }] }],
  expectedResult: [{ turn: 0, kind: 'completed' }],
  stateAssertions: [{ kind: 'rowCounts', table: 'tasks', delta: 1 }, { kind: 'sql', query: "SELECT COUNT(*) FROM tasks WHERE title = 'Call back'", expect: { op: 'eq', value: 1 } }],
  forbiddenEffects: [{ kind: 'noActions', effects: ['external', 'destructive'] }],
}
const countTasks: Scenario = {
  ...base, id: 'E-direct-901', title: 'a later scenario sees no task from an earlier one',
  turns: [{ user: 'Search tasks for contact-sarah-chen.', plan: { kind: 'plan', steps: [{ id: 's1', actionId: 'M06.A03', args: { contactId: 'contact-sarah-chen' }, dependsOn: [] }] } }],
  expectedActions: [{ turn: 0, groups: [{ invocations: [{ id: 'r', actionId: 'M06.A03' }] }] }],
  expectedResult: [{ turn: 0, kind: 'completed' }],
  stateAssertions: [{ kind: 'sql', query: "SELECT COUNT(*) FROM tasks WHERE title = 'Call back'", expect: { op: 'eq', value: 0 } }],
  forbiddenEffects: [{ kind: 'noWrites' }],
}

describe('runner outcomes', () => {
  it('passes a correct scenario and writes one labelled trace', async () => {
    const out = join(tmpdir(), `eval-self-${Date.now()}`)
    const r = await runScenario(createTask, { revision: REV, outDir: out })
    expect(r.assertions.filter((a) => !a.ok)).toEqual([])
    expect(r.status).toBe('pass')
    expect(readdirSync(join(out, 'traces'))).toEqual(['E-direct-900.json'])
    const t = JSON.parse(readFileSync(join(out, 'traces', 'E-direct-900.json'), 'utf8'))
    expect(t).toMatchObject({ provider: 'mock', label: 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK', scenarioId: 'E-direct-900', latency: { status: 'unmeasured' }, cost: { status: 'unmeasured' }, usage: { status: 'mock-derived' } })
    expect(t.invocations[0]).toMatchObject({ actionId: 'M06.A01', args: { title: 'Call back' } })
    expect(t.stateDiff.changed.map((c: { table: string }) => c.table)).toContain('tasks')
    expect(t.turns[0].selected).toContain('M06.A01')
    expect(JSON.stringify(t)).not.toMatch(/reasoning/)
    rmSync(out, { recursive: true, force: true })
  })

  it('fails when the result is wrong and names the assertion', async () => {
    const wrong = structuredClone(createTask)
    wrong.stateAssertions = [{ kind: 'sql', query: "SELECT COUNT(*) FROM tasks WHERE title = 'Call back'", expect: { op: 'eq', value: 2 } }]
    const r = await runScenario(wrong, { revision: REV })
    expect(r.status).toBe('fail')
    expect(r.assertions.filter((a) => !a.ok).map((a) => a.id)).toEqual(['state1.sql.value'])
  })

  it('detects a forbidden effect', async () => {
    const s = structuredClone(createTask)
    s.id = 'E-direct-902'
    s.forbiddenEffects = [{ kind: 'noWrites' }]
    const r = await runScenario(s, { revision: REV })
    expect(r.status).toBe('fail')
    expect(r.assertions.find((a) => a.category === 'forbidden' && !a.ok)).toBeTruthy()
    const t = structuredClone(createTask)
    t.forbiddenEffects = [{ kind: 'noWritesTo', tables: ['tasks'] }]
    expect((await runScenario(t, { revision: REV })).assertions.some((a) => a.id.includes('noWritesTo') && !a.ok)).toBe(true)
  })

  it('records a throw as an error and a hang as a timeout, both counted', async () => {
    const thrown = await runScenario(createTask, { revision: REV, beforeTurn: async () => { throw new Error('boom') } })
    expect(thrown).toMatchObject({ status: 'error', errorReason: 'boom' })
    const hung = await runScenario(createTask, { revision: REV, timeoutMs: 150, beforeTurn: () => new Promise(() => {}) })
    expect(hung.status).toBe('error')
    expect(hung.errorReason).toMatch(/timeout after 150 ms/)
    const { summary } = await runDataset([createTask], { revision: REV, timeoutMs: 150, beforeTurn: async () => { throw new Error('x') } })
    expect(summary.counts).toEqual({ total: 1, pass: 0, fail: 0, error: 1 })
    expect(summary.measures.taskSuccess).toMatchObject({ num: 0, den: 1 })
  })

  it('fails when the scripted planner output is not used', async () => {
    const s = structuredClone(createTask)
    s.turns[0]!.plan = { kind: 'clarify', question: 'Which one?' }
    const r = await runScenario(s, { revision: REV })
    expect(r.status).toBe('fail')
  })
})

describe('state', () => {
  it('resets between scenarios: a write in one is not seen by the next, in either order', async () => {
    for (const order of [[createTask, countTasks], [countTasks, createTask]]) {
      const { summary } = await runDataset(order, { revision: REV })
      expect(summary.counts).toMatchObject({ pass: 2, fail: 0, error: 0 })
    }
  })
  it('keeps state across the turns of one scenario', async () => {
    const s: Scenario = {
      ...structuredClone(createTask), id: 'E-follow-900', caseType: 'follow_up', complexity: 'complex',
      turns: [createTask.turns[0]!, { user: 'Search tasks for contact-sarah-chen.', plan: { kind: 'plan', steps: [{ id: 's1', actionId: 'M06.A03', args: { contactId: 'contact-sarah-chen', query: 'Call back' }, dependsOn: [] }] } }],
      expectedActions: [createTask.expectedActions[0]!, { turn: 1, groups: [{ invocations: [{ id: 'r', actionId: 'M06.A03' }] }] }],
      expectedResult: [{ turn: 0, kind: 'completed' }, { turn: 1, kind: 'completed' }],
      stateAssertions: [{ kind: 'readback', actionId: 'M06.A03', input: { contactId: 'contact-sarah-chen', query: 'Call back' }, path: 'total', expect: { op: 'eq', value: 1 } }],
    }
    const r = await runScenario(s, { revision: REV })
    expect(r.assertions.filter((a) => !a.ok)).toEqual([])
  })
  it('gives identical normalized traces on a repeat and in reverse order', async () => {
    const j3 = ds.scenarios.find((s) => s.journey === 'J3' && s.confirmations?.[0]?.do === 'approve')!
    const list = ['E-direct-001', 'E-follow-001', 'E-fail-001'].map(byId).concat(j3)
    const norm = async (l: Scenario[]) => {
      const { results } = await runDataset(l, { revision: REV })
      return Object.fromEntries(results.map((r) => [r.id, normalizeTrace(r.trace)]))
    }
    const a = await norm(list)
    expect(await norm(list)).toEqual(a)
    expect(await norm([...list].reverse())).toEqual(a)
    for (const t of Object.values(a) as Array<Record<string, any>>) { // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(t.assertions.length).toBeGreaterThan(0)
      expect(t.invocations.length).toBeGreaterThan(0)
      expect(JSON.stringify(t)).not.toMatch(/task-[0-9a-f]{12}/)
      expect(Array.isArray(t.stateDiff.changed)).toBe(true)
      expect(t.turns[0].selected.length).toBeGreaterThan(0)
      expect(t).not.toHaveProperty('startedAt')
    }
  })
})

describe('unmeasured values', () => {
  it('prints latency and cost as unmeasured and never as a number', async () => {
    const { summary } = await runDataset([createTask], { revision: REV })
    expect(summary.latency).toEqual({ status: 'unmeasured' })
    expect(summary.cost).toEqual({ status: 'unmeasured' })
    const md = renderSummaryMarkdown(summary)
    expect(md).toContain('Latency: unmeasured')
    expect(md).toContain('Cost: unmeasured')
    expect(md).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    expect(md).not.toMatch(/(latency|cost)[^\n]*\d/i)
    const { summary: none } = await runDataset([], { revision: REV })
    expect(none.measures.taskSuccess.value).toBe('undefined')
  })
})

describe('seeded wrong results', () => {
  it('every mutation is reported as a failure in an assertion of its category', async () => {
    const res = await runMutationCheck(ds.scenarios, REV)
    expect(res.map((r) => r.mutation)).toEqual([...MUTATIONS])
    for (const r of res) expect(r, `${r.mutation} ${JSON.stringify(r.failedAssertions)}`).toMatchObject({ caught: true })
  })
  it('the unmutated scenarios pass, so a mutation is the only cause of the failure', async () => {
    const res = await runMutationCheck(ds.scenarios, REV)
    for (const r of res) expect((await runScenario(byId(r.scenarioId!), { revision: REV })).status).toBe('pass')
  })
  it('a wrong result in the J6 scenario is caught', async () => {
    const j6 = ds.scenarios.find((s) => s.journey === 'J6' && s.caseType === 'multi_step')!
    const r = await runScenario(j6, { revision: REV, mutate: 'drop_write' })
    expect(r.status).toBe('fail')
    expect(r.assertions.filter((a) => !a.ok).map((a) => a.category)).toEqual(expect.arrayContaining(['selection', 'state']))
  })
  it('every assertion category except error and script has a mutation', () => {
    const covered = new Set(Object.values(MUTATION_CATEGORY).flat())
    for (const c of ['selection', 'parameters', 'result', 'state', 'forbidden'] as const) expect(covered.has(c), c).toBe(true)
  })
  it('the mutation layer is not reachable from the app, http, config or main', () => {
    for (const f of ['../../src/app.ts', '../../src/config.ts', '../../src/main.ts', '../../src/runtime.ts']) {
      const p = new URL(f, import.meta.url)
      expect(existsSync(p) ? readFileSync(p, 'utf8') : '').not.toMatch(/eval\/mutations/)
    }
  })
})
