import type { PathName } from '../../src/bench/types.js'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { TARGETS_PATH, confineBenchOut, parseBenchArgs, runBenchCli } from '../../src/bench/cli.js'
import { buildReport, collectMeta, readTraces, renderMarkdown } from '../../src/bench/report.js'
import { runBench } from '../../src/bench/runner.js'
import { loadTargets } from '../../src/bench/targets.js'
import { UsageError } from '../../src/eval/args.js'
import { REPO_ROOT, loadDataset } from '../../src/eval/loader.js'

const ds = loadDataset()
const IDS = ['E-direct-001', 'E-direct-051', 'E-fail-001', 'E-follow-014', 'E-multi-015', 'E-multi-005']
const list = ds.scenarios.filter((s) => IDS.includes(s.id))
const targets = loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision })
const dirs: string[] = []
const tmp = () => (dirs[dirs.push(mkdtempSync(join(tmpdir(), 'askai-bench-'))) - 1]!)
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

const opts = (outDir: string) => ({ paths: ['baseline', 'improved'] as PathName[], reps: 2, timeoutMs: 20_000, outDir, pricing: targets.pricing, revision: ds.revision })
const meta = (reps: number) => collectMeta({ repoRoot: REPO_ROOT, datasetVersion: ds.datasetVersion, datasetRevision: ds.revision, targetsFile: TARGETS_PATH, reps, timeoutMs: 20_000, pricing: targets.pricing, command: 'test' })

describe('bench run on a subset', () => {
  const out = tmp()
  let traces: Awaited<ReturnType<typeof runBench>>
  it('runs the same ids on both paths and writes one trace per scenario, path and repetition', async () => {
    traces = await runBench(list, opts(out))
    expect(traces).toHaveLength(IDS.length * 2 * 2)
    for (const p of ['baseline', 'improved']) {
      const ids = traces.filter((t) => t.path === p && t.rep === 1).map((t) => t.scenarioId)
      expect(ids).toEqual(list.map((s) => s.id))
      expect(readdirSync(join(out, 'traces', p)).length).toBe(IDS.length * 2)
    }
    expect(traces.every((t) => t.label.includes('NOT A LIVE BENCHMARK') && t.provider === 'mock')).toBe(true)
    expect(traces.filter((t) => t.path === 'baseline').every((t) => !Object.values(t.flags).some(Boolean))).toBe(true)
    expect(traces.filter((t) => t.path === 'improved').every((t) => Object.values(t.flags).every(Boolean))).toBe(true)
  }, 120_000)

  it('builds the report from the traces on disk, and the totals equal the sum of the traces', () => {
    const r = buildReport(readTraces(out), meta(2), targets, { passed: 500, total: 500 })
    const base = traces.filter((t) => t.path === 'baseline' && t.rep === 1)
    expect(r.mock.paths.baseline.scenarios).toBe(IDS.length)
    expect(r.mock.paths.baseline.tokens.input).toBe(base.reduce((n, t) => n + t.usage.input, 0))
    expect(r.mock.paths.baseline.spend.totalMicros).toBe(base.reduce((n, t) => n + t.costMicros, 0))
    expect(r.mock.paths.baseline.latency.direct.first.n).toBe(base.filter((t) => t.group === 'direct').length * 2)
    expect(r.mock.paths.baseline.counts.pass).toBe(IDS.length)
    expect(r.live).toMatchObject({ status: 'unmeasured' })
    expect(r.mock.paths.improved.quality.unconfirmedSensitive).toBe(0)
  })

  it('gives the same status and tokens in both repetitions', () => {
    const r = buildReport(readTraces(out), meta(2), targets, null)
    expect(r.mock.paths.baseline.deterministicAcrossReps).toBe(true)
    expect(r.mock.paths.improved.deterministicAcrossReps).toBe(true)
    expect(r.mock.targets.find((t) => t.id === 'smoke_coverage')!.paths.improved!.verdict).toBe('unmeasured')
  })

  it('lists a failed scenario, the regression and the missed target by id (a planted failure in the improved traces)', () => {
    const all = readTraces(out).map((t) => (t.path === 'improved' && t.scenarioId === 'E-multi-015' ? { ...t, status: 'fail' as const, failureReason: 'selection:turn0.actions', scores: { ...t.scores, taskSuccess: false } } : t))
    const r = buildReport(all, meta(2), targets, null)
    expect(r.mock.failures).toContainEqual({ path: 'improved', id: 'E-multi-015', status: 'fail', reason: 'selection:turn0.actions' })
    expect(r.mock.regressions).toContainEqual({ id: 'E-multi-015', kind: 'task', base: 'pass', now: 'fail' })
    expect(r.mock.paths.improved.counts.fail).toBeGreaterThanOrEqual(1)
    expect(r.mock.failures.filter((f) => f.id === 'E-multi-015')).toHaveLength(1)
    expect(r.mock.targets.find((t) => t.id === 'task_success')!.paths.improved!.verdict).toBe('missed')
    expect(r.mock.missedTargets).toContain('task_success (improved)')
    const md = renderMarkdown(r)
    expect(md).toContain('MOCK-LLM CHECK, NOT A LIVE BENCHMARK')
    expect(md).toContain('E-multi-015')
    expect(md).toMatch(/## Live results\s+unmeasured/)
  })
})

describe('timeouts', () => {
  it('count as samples and as failed tasks, never dropped', async () => {
    const out = tmp()
    const one = list.filter((s) => s.id === 'E-direct-001')
    const traces = await runBench(one, {
      ...opts(out),
      reps: 1,
      timeoutMs: 50,
      beforeTurn: (s) => (s.id === 'E-direct-001' ? new Promise((r) => setTimeout(r, 300)) : Promise.resolve()),
    })
    await new Promise((r) => setTimeout(r, 400))
    expect(traces.map((t) => t.status)).toEqual(['timeout', 'timeout'])
    const r = buildReport(readTraces(out), { ...meta(1), timeoutMs: 50 }, targets, null)
    const cell = r.mock.paths.baseline.latency.direct.completion
    expect(cell).toMatchObject({ n: 1, timeouts: 1, p95: { status: 'measured', value: 50 } })
    expect(r.mock.paths.baseline.quality.taskSuccess).toMatchObject({ num: 0, den: 1 })
    expect(r.mock.paths.baseline.spend.perSuccessMicros).toMatchObject({ status: 'undefined' })
    expect(renderMarkdown(r)).toMatch(/timeout/)
  }, 30_000)
})

describe('bench CLI', () => {
  const io = () => {
    const o = { out: [] as string[], err: [] as string[] }
    return { o, io: { out: (s: string) => o.out.push(s), err: (s: string) => o.err.push(s) } }
  }
  it('exits 2 for a live run without budget and authorization, before any run', async () => {
    const { o, io: i } = io()
    expect(await runBenchCli(['--provider', 'anthropic'], i, {})).toBe(2)
    expect(o.err.join()).toMatch(/unmeasured/)
    expect(await runBenchCli(['--provider', 'live', '--budget-usd', '5'], i, { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes' })).toBe(2)
    expect(o.err.join()).toMatch(/gemini, openai or anthropic/)
  })
  it('rejects warm runs, bad numbers and output outside bench-out', () => {
    expect(() => parseBenchArgs(['--cache', 'warm'])).toThrow(UsageError)
    expect(() => parseBenchArgs(['--reps', '0'])).toThrow(UsageError)
    expect(() => parseBenchArgs(['--bogus'])).toThrow(UsageError)
    expect(() => confineBenchOut('../elsewhere', REPO_ROOT)).toThrow(UsageError)
    expect(() => confineBenchOut('docs/evidence/bench', REPO_ROOT)).not.toThrow()
    expect(parseBenchArgs(['--', '--split', 'dev', '--reps', '3'])).toMatchObject({ split: 'dev', reps: 3 })
  })
  it('refuses a stale targets file (a copy with another dataset revision)', () => {
    const t = JSON.parse(readFileSync(TARGETS_PATH, 'utf8'))
    const f = join(tmp(), 't.json')
    writeFileSync(f, JSON.stringify({ ...t, datasetRevision: 99 }))
    expect(() => loadTargets(f, { version: ds.datasetVersion, revision: ds.revision })).toThrow(/history row/)
  })
})
