import { describe, expect, it } from 'vitest'
import { runEval, runEvalCoverage } from '../../src/eval/cli.js'
import { runDataset } from '../../src/eval/dataset.js'
import { loadDataset } from '../../src/eval/loader.js'
import { runScenario } from '../../src/eval/runner.js'

const ds = loadDataset()

describe('the whole dataset on the mock provider', () => {
  it('runs every scenario, none skipped, and all pass with no unconfirmed sensitive mutation', async () => {
    const { summary, results } = await runDataset(ds.scenarios, { revision: ds.revision })
    expect(summary.counts.total).toBe(ds.scenarios.length)
    expect(summary.counts.total).toBeGreaterThanOrEqual(100)
    const failing = results.filter((r) => r.status !== 'pass').map((r) => `${r.id}: ${r.assertions.filter((a) => !a.ok).map((a) => a.id)}`)
    expect(failing).toEqual([])
    expect(summary).toMatchObject({ label: 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK', provider: 'mock', latency: { status: 'unmeasured' }, cost: { status: 'unmeasured' } })
    expect(summary.measures.unconfirmedSensitiveMutations).toBe(0)
    expect(new Set(summary.results.map((r) => r.caseType)).size).toBe(7)
    for (const r of results) expect(r.trace).toMatchObject({ provider: 'mock', label: 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK' })
  }, 240_000)

  it('J6 leaves exactly the eligible reminders as drafts and sends nothing', async () => {
    const j6 = ds.scenarios.find((s) => s.journey === 'J6' && s.caseType === 'multi_step')!
    const sqlChecks = j6.stateAssertions.filter((a) => a.kind === 'sql')
    expect(sqlChecks.length).toBeGreaterThanOrEqual(4)
    const r = await runScenario(j6, { revision: ds.revision })
    expect(r.status).toBe('pass')
    const drafted = r.trace.invocations.filter((i) => i.actionId === 'M13.A01').map((i) => (i.args as { invoiceId: string }).invoiceId)
    expect(drafted.sort()).toEqual(['inv-j6-d16', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d20-never-reminded'])
    expect(r.trace.invocations.some((i) => i.actionId === 'M13.A03' || i.actionId === 'M28.A08')).toBe(false)
  })
})

describe('CLI', () => {
  const run = async (fn: typeof runEval, argv: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = await fn(argv, { out: (s) => out.push(s), err: (s) => err.push(s) })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  it('exits 0 for a passing selection and labels the output as mock with unmeasured latency and cost', async () => {
    const r = await run(runEval, ['--provider', 'mock', '--ids', 'E-direct-001,E-fail-001'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    expect(r.out).toContain('latency: unmeasured')
    expect(r.out).toContain('cost: unmeasured')
    expect(r.out).toContain('unconfirmed sensitive mutations: 0')
  })
  it('refuses a live provider without budget and authorization, without a fallback', async () => {
    const r = await run(runEval, ['--provider', 'anthropic'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('--budget-usd')
  })
  it('rejects bad usage with exit 2', async () => {
    expect((await run(runEval, ['--bogus'])).code).toBe(2)
    expect((await run(runEval, ['--ids', 'E-direct-999'])).code).toBe(2)
    expect((await run(runEval, ['--out', '/tmp/elsewhere'])).code).toBe(2)
  })
  it('exits 1 for a seeded wrong result, which proves the runner reports it', async () => {
    const r = await run(runEval, ['--seed-wrong', 'swap_action'])
    expect(r.code).toBe(1)
    expect(r.out).toContain('swap_action: caught')
  })
  it('prints the coverage report and exits 0 on the committed dataset', async () => {
    const r = await run(runEvalCoverage, [])
    expect(r.code).toBe(0)
    expect(r.out).toContain('Problems')
    expect(r.out).toContain('| M50 |')
  })
})
