import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { liveGate } from '../../src/bench/gate.js'
import { TARGETS_PATH } from '../../src/bench/cli.js'
import { type PathMeasures, TargetsError, evaluateTargets, loadTargets, verdictOf } from '../../src/bench/targets.js'
import { type GitLogEntry, checkTargetsFirst, readGitLog } from '../../src/bench/targetsHistory.js'
import { REPO_ROOT, loadDataset } from '../../src/eval/loader.js'
import { ratio } from '../../src/eval/scoring.js'
import { summarizeLatency } from '../../src/bench/metrics.js'
import { measured } from '../../src/bench/types.js'

const ds = loadDataset()
const cellOf = (ms: number[]) => summarizeLatency(ms, ms.map(() => false), 20000)
const measures = (o: Partial<PathMeasures> = {}): PathMeasures => ({
  latency: { direct: { first: cellOf([100, 1500]), completion: cellOf([200, 3000]) }, complex: { first: cellOf([100, 2000]), completion: cellOf([300, 13000]) } },
  selection: ratio(19, 20),
  parameters: ratio(18, 20),
  taskSuccess: ratio(0, 0),
  finalState: ratio(1, 1),
  unconfirmedSensitive: 0,
  costPerSuccessMicros: measured(100),
  ...o,
})

describe('targets file', () => {
  it('loads with ten targets, the dataset version and revision, and an empty history', () => {
    const t = loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision })
    expect(t.targets).toHaveLength(10)
    expect(t).toMatchObject({ status: 'proposed', datasetVersion: ds.datasetVersion, datasetRevision: ds.revision, history: [] })
  })
  it('refuses a missing file', () => {
    expect(() => loadTargets(join(REPO_ROOT, 'docs/benchmarks/none.json'), { version: '1.0.0', revision: 1 })).toThrow(expect.objectContaining({ kind: 'missing' }))
  })
  it('refuses a dataset revision that the file does not record or explain', () => {
    expect(() => loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision + 1 })).toThrow(TargetsError)
  })
})

describe('evaluateTargets', () => {
  const file = loadTargets(TARGETS_PATH, { version: ds.datasetVersion, revision: ds.revision })
  const run = (o: Partial<PathMeasures>, smoke: { passed: number; total: number } | null = { passed: 500, total: 500 }) =>
    Object.fromEntries(evaluateTargets(file, { baseline: measures({ costPerSuccessMicros: measured(200) }), improved: measures(o) }, { smoke }).map((r) => [r.id, r]))

  it('uses < for latency in seconds and >= for ratios', () => {
    const r = run({})
    expect(r.direct_p95_first!.paths.improved).toEqual({ value: measured(1.5), verdict: 'met' })
    expect(r.complex_p95_completion!.paths.improved).toEqual({ value: measured(13), verdict: 'missed' })
    expect(r.selection_accuracy!.paths.improved!.verdict).toBe('met')
    expect(r.parameter_accuracy!.paths.improved!.verdict).toBe('missed')
  })
  it('keeps a zero denominator undefined, never met', () => {
    expect(run({}).task_success!.paths.improved!.verdict).toBe('undefined')
  })
  it('compares cost per success with the baseline: 200 to 100 is a 50% reduction', () => {
    expect(run({}).cost_reduction_vs_baseline!.paths.improved).toEqual({ value: measured(0.5), verdict: 'met' })
    expect(run({ costPerSuccessMicros: measured(150) }).cost_reduction_vs_baseline!.paths.improved!.verdict).toBe('missed')
    expect(run({ costPerSuccessMicros: { status: 'undefined', reason: 'zero successful tasks' } }).cost_reduction_vs_baseline!.paths.improved!.verdict).toBe('undefined')
  })
  it('reads smoke coverage from the report and is unmeasured without one', () => {
    expect(run({}).smoke_coverage!.paths.improved!.verdict).toBe('met')
    expect(run({}, { passed: 499, total: 500 }).smoke_coverage!.paths.improved!.verdict).toBe('missed')
    expect(run({}, null).smoke_coverage!.paths.improved!.verdict).toBe('unmeasured')
  })
  it('needs exactly zero unconfirmed sensitive mutations', () => {
    expect(run({ unconfirmedSensitive: 1 }).unconfirmed_sensitive!.paths.improved!.verdict).toBe('missed')
    expect(verdictOf({ comparator: '==', threshold: 0 }, measured(0))).toBe('met')
  })
  it('an unmeasured value is neither met nor missed', () => {
    expect(verdictOf({ comparator: '<', threshold: 2 }, { status: 'unmeasured' })).toBe('unmeasured')
  })
})

describe('targets come first in git history', () => {
  const e = (sha: string, ...files: string[]): GitLogEntry => ({ sha, time: 0, files })
  it('passes when the targets commit is older than the first results commit (log is newest first)', () => {
    expect(checkTargetsFirst([e('c', 'docs/benchmarks/latest.json'), e('b', 'server/src/bench/cli.ts'), e('a', 'docs/benchmarks/targets.json')])).toEqual({ ok: true })
  })
  it('fails when results come first, or in the same commit', () => {
    expect(checkTargetsFirst([e('b', 'docs/benchmarks/targets.json'), e('a', 'docs/evidence/bench/report.json')])).toMatchObject({ ok: false })
    expect(checkTargetsFirst([e('a', 'docs/benchmarks/targets.json', 'docs/benchmarks/latest.json')])).toMatchObject({ ok: false })
  })
  it('fails when results exist and targets never did', () => {
    expect(checkTargetsFirst([e('a', 'docs/benchmarks/latest.json')])).toMatchObject({ ok: false })
  })
  it('holds for this repository (skipped in a shallow clone)', (ctx) => {
    const log = readGitLog(REPO_ROOT)
    if ('skipped' in log) return ctx.skip()
    expect(checkTargetsFirst(log)).toEqual({ ok: true })
  })
})

describe('live gate', () => {
  it('lets mock through and is the default', () => {
    expect(liveGate([], {})).toEqual({ ok: true, provider: 'mock' })
    expect(liveGate(['--provider', 'mock'], {})).toEqual({ ok: true, provider: 'mock' })
  })
  it.each([
    [['--provider', 'anthropic'], {}],
    [['--provider', 'gemini', '--budget-usd', '5'], {}],
    [['--provider', 'openai', '--budget-usd', '5'], { ASK_AI_BENCH_LIVE_AUTHORIZED: 'no' }],
    [['--provider', 'live', '--budget-usd', '5'], { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes' }],
    [['--provider', 'anthropic', '--budget-usd', '0'], { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes' }],
    [['--provider', 'gemini', '--budget-usd', 'abc'], { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes' }],
    [['--provider', 'other'], {}],
  ])('refuses %j with exit 2 and says unmeasured', (argv, env) => {
    const g = liveGate(argv, env)
    expect(g).toMatchObject({ ok: false, exit: 2 })
    expect((g as { message: string }).message).toMatch(/unmeasured/i)
  })
  it('passes only with a budget and the authorization', () => {
    for (const p of ['gemini', 'openai', 'anthropic'] as const) {
      expect(liveGate(['--provider', p, '--budget-usd', '5'], { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes' })).toEqual({ ok: true, provider: p, budgetUsd: 5 })
    }
  })
})
