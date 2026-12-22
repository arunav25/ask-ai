import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runBenchCli } from '../../src/bench/cli.js'
import type { LiveReport } from '../../src/bench/live/report.js'
import { runEval } from '../../src/eval/cli.js'
import { REPO_ROOT, loadDataset } from '../../src/eval/loader.js'
import { LIVE_ENV, type Step, fakeLive, perDay429, perMinute429, tmpRoot, virtualScheduler } from './fakeLive.js'

const liveDirs = () =>
  ['bench-live', 'eval-live'].flatMap((k) => {
    const d = join(REPO_ROOT, 'docs', 'evidence', k)
    return existsSync(d) ? readdirSync(d).map((f) => `${k}/${f}`) : []
  })
// Committed live runs may exist; the tests must not add to them.
const liveDirsBefore = liveDirs()

const ds = loadDataset()
const IDS = ['E-direct-001', 'E-direct-002', 'E-multi-001']
const list = ds.scenarios.filter((s) => IDS.includes(s.id))
const roots: string[] = []
const root = () => (roots[roots.push(tmpRoot()) - 1]!)
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))

const cap = () => {
  const o = { out: [] as string[], err: [] as string[] }
  return { o, io: { out: (s: string) => o.out.push(s), err: (s: string) => o.err.push(s) } }
}
const BASE = ['--provider', 'gemini', '--budget-usd', '5', '--ids', IDS.join(',')]
const dirOf = (repoRoot: string, label: string, kind = 'bench') => join(repoRoot, 'docs', 'evidence', `${kind}-live`, label)
const reportOf = (repoRoot: string, label: string) => JSON.parse(readFileSync(join(dirOf(repoRoot, label), 'report.json'), 'utf8')) as LiveReport
const allText = (d: string): string => readdirSync(d).map((f) => (statSync(join(d, f)).isDirectory() ? allText(join(d, f)) : readFileSync(join(d, f), 'utf8'))).join('\n')

async function bench(repoRoot: string, extra: string[], f = fakeLive({ scenarios: list, latencyMs: 15 }), env: Record<string, string> = {}) {
  const c = cap()
  const sched = virtualScheduler()
  const code = await runBenchCli([...BASE, ...extra], c.io, { ...LIVE_ENV, ...env }, { repoRoot, provider: f.provider, scheduler: sched })
  return { code, ...c.o, f, sched }
}

describe('live bench, end to end with a fake provider', () => {
  const r = root()
  it('runs baseline and improved on the same scenarios, with real wall time, ledger tokens and cost, and a LIVE header', async () => {
    const latencyBefore = Date.now()
    const res = await bench(r, ['--label', 'full'])
    expect(res.code).toBe(0)
    expect(res.out.join('\n')).toMatch(/estimate: 3 scenarios x 2 path\(s\)/)
    const rep = reportOf(r, 'full')
    expect(rep.label).toBe('LIVE BENCHMARK')
    expect(rep.partial).toBeUndefined()
    for (const p of ['baseline', 'improved'] as const) {
      const s = rep.results.paths[p]
      expect(s.scenarios).toBe(3)
      expect(s.counts.pass).toBe(3)
      expect(s.tokens).toMatchObject({ status: 'measured', calls: 3, input: 3000, output: 300 })
      // 1000 in x $1/MTok + 100 out x $2/MTok = 1200 micro-USD a call
      expect(s.spend.totalMicros).toBe(3600)
      const lat = s.latency.direct.completion
      expect(lat.p50.status === 'measured' && lat.p50.value >= 15).toBe(true)
      const first = s.latency.direct.first
      expect(first.p50.status === 'measured' && lat.p50.status === 'measured' && first.p50.value <= lat.p50.value).toBe(true)
    }
    expect(rep.spend.totalMicros).toBe(7200)
    expect(Date.now() - latencyBefore).toBeLessThan(120_000)
    const md = readFileSync(join(dirOf(r, 'full'), 'report.md'), 'utf8')
    for (const needle of ['LIVE BENCHMARK', 'Provider gemini, model fake-model', 'https://example.test/prices', '2026-12-01', 'priced at list rates', 'not from the Claude block of targets.json', 'Concurrency 1', 'max requests per minute unlimited', 'cache cold', 'region', 'Git ', '--provider gemini']) expect(md).toContain(needle)
    expect(rep.meta.gitSha).toMatch(/^[0-9a-f]{40}$|^n\/a$/)
  }, 120_000)

  it('writes only inside bench-live/<label>/, never the mock evidence or latest.json, and no key anywhere', () => {
    expect(readdirSync(join(r, 'docs', 'evidence'))).toEqual(['bench-live'])
    expect(existsSync(join(r, 'docs', 'benchmarks'))).toBe(false)
    expect(allText(dirOf(r, 'full'))).not.toContain('test-key-123')
    const man = JSON.parse(readFileSync(join(dirOf(r, 'full'), 'run.json'), 'utf8'))
    expect(man).toMatchObject({ provider: 'gemini', model: 'fake-model', kind: 'bench' })
    expect(JSON.stringify(man)).not.toContain('test-key')
  })

  it('refuses to overwrite a folder, and to resume with a different selection or provider', async () => {
    const c = await bench(r, ['--label', 'full'])
    expect(c.code).toBe(2)
    expect(c.err.join()).toMatch(/--resume full/)
    const cap2 = cap()
    const code = await runBenchCli(['--provider', 'gemini', '--budget-usd', '5', '--ids', 'E-direct-001', '--resume', 'full'], cap2.io, LIVE_ENV, { repoRoot: r, provider: fakeLive({ scenarios: list }).provider })
    expect(code).toBe(2)
    expect(cap2.o.err.join()).toMatch(/different selection/)
    const none = await bench(r, ['--resume', 'does-not-exist'])
    expect(none.code).toBe(2)
  })
})

describe('budget', () => {
  it('stops before a scenario that could exceed the budget and marks the report PARTIAL: budget reached', async () => {
    const r = root()
    // 1200 micro-USD a scenario; 0.0025 USD = 2500 micros allows two scenarios, not a third.
    const c = cap()
    const f2 = fakeLive({ scenarios: list })
    const code = await runBenchCli(['--provider', 'gemini', '--budget-usd', '0.0025', '--ids', IDS.join(','), '--label', 'b2'], c.io, LIVE_ENV, { repoRoot: r, provider: f2.provider, scheduler: virtualScheduler() })
    expect(code).toBe(0)
    const rep = reportOf(r, 'b2')
    expect(rep.partial).toMatchObject({ reason: 'budget', text: 'PARTIAL: budget reached' })
    expect(rep.spend.totalMicros).toBe(2400)
    expect(rep.spend.overshootMicros).toBe(0)
    expect(f2.calls()).toBe(2)
    expect(c.o.out.join('\n')).toContain('PARTIAL: budget reached')
    expect(c.o.out.join('\n')).toContain('--resume b2')
    expect(readFileSync(join(dirOf(r, 'b2'), 'report.md'), 'utf8')).toContain('PARTIAL: budget reached')
  }, 120_000)

  it('resume skips finished scenarios, carries the earlier spend, and the merged result equals one uninterrupted run', async () => {
    const r = root()
    const c1 = cap()
    const a = fakeLive({ scenarios: list })
    await runBenchCli(['--provider', 'gemini', '--budget-usd', '0.0025', '--ids', IDS.join(','), '--label', 'seg'], c1.io, LIVE_ENV, { repoRoot: r, provider: a.provider, scheduler: virtualScheduler() })
    expect(a.calls()).toBe(2)
    const b = fakeLive({ scenarios: list })
    const c2 = cap()
    // Same budget again: 2400 micros are already spent, so nothing more may start.
    expect(await runBenchCli(['--provider', 'gemini', '--budget-usd', '0.0025', '--ids', IDS.join(','), '--resume', 'seg'], c2.io, LIVE_ENV, { repoRoot: r, provider: b.provider, scheduler: virtualScheduler() })).toBe(0)
    expect(b.calls()).toBe(0)
    const c3 = cap()
    const d = fakeLive({ scenarios: list })
    expect(await runBenchCli(['--provider', 'gemini', '--budget-usd', '5', '--ids', IDS.join(','), '--resume', 'seg'], c3.io, LIVE_ENV, { repoRoot: r, provider: d.provider, scheduler: virtualScheduler() })).toBe(0)
    expect(d.calls()).toBe(4)
    const merged = reportOf(r, 'seg')
    expect(merged.partial).toBeUndefined()
    const whole = await bench(r, ['--label', 'whole'])
    expect(whole.code).toBe(0)
    const w = reportOf(r, 'whole')
    for (const p of ['baseline', 'improved'] as const) expect({ ...merged.results.paths[p].tokens, ...merged.results.paths[p].counts }).toEqual({ ...w.results.paths[p].tokens, ...w.results.paths[p].counts })
    expect(merged.spend.totalMicros).toBe(w.spend.totalMicros)
  }, 180_000)
})

describe('429 handling', () => {
  it('backs off on a per-minute 429 and honours the longer of Retry-After and RetryInfo', async () => {
    const r = root()
    const f = fakeLive({ scenarios: list.slice(0, 1), script: [{ status: 429, retryAfter: '2', body: perMinute429('21s') }] })
    const res = await bench(r, ['--label', 'pm', '--ids', 'E-direct-001'], f)
    expect(res.code).toBe(0)
    expect(res.sched.sleeps.some((ms) => ms >= 21_000)).toBe(true)
    const rep = reportOf(r, 'pm')
    expect(rep.partial).toBeUndefined()
    expect(rep.results.paths.baseline.counts.pass).toBe(1)
    expect(rep.infra.total).toBe(0)
    expect(f.calls()).toBe(3)
  }, 60_000)

  it('stops on a daily quota with no further call, writes PARTIAL: provider quota reached and prints the resume command', async () => {
    const r = root()
    const f = fakeLive({ scenarios: list, script: ['ok', 'ok', { status: 429, body: perDay429('30s') }] })
    const res = await bench(r, ['--label', 'day'], f)
    expect(res.code).toBe(0)
    expect(f.calls()).toBe(3)
    const rep = reportOf(r, 'day')
    expect(rep.partial).toMatchObject({ reason: 'quota', text: 'PARTIAL: provider quota reached' })
    expect(rep.partial!.resume).toBe('npm run bench -- --provider gemini --budget-usd 5 --resume day --ids E-direct-001,E-direct-002,E-multi-001 --concurrency 1')
    expect(res.out.join('\n')).toContain(`resume: ${rep.partial!.resume}`)
    expect(rep.infra).toMatchObject({ total: 1, byKind: { quota: 1 } })
    // The interrupted scenario is retried by --resume and the run completes.
    const g = fakeLive({ scenarios: list })
    const c = cap()
    expect(await runBenchCli(['--provider', 'gemini', '--budget-usd', '5', '--ids', IDS.join(','), '--resume', 'day', '--concurrency', '1'], c.io, LIVE_ENV, { repoRoot: r, provider: g.provider, scheduler: virtualScheduler() })).toBe(0)
    expect(g.calls()).toBe(4)
    const done = reportOf(r, 'day')
    expect(done.partial).toBeUndefined()
    expect(done.infra.total).toBe(0)
    expect(done.results.paths.improved.counts.pass).toBe(3)
  }, 120_000)

  it('treats a retry delay over 5 minutes as a daily quota', async () => {
    const r = root()
    const f = fakeLive({ scenarios: list, script: [{ status: 429, body: perMinute429('301s') }] })
    const res = await bench(r, ['--label', 'long', '--ids', 'E-direct-001'], f)
    expect(res.code).toBe(0)
    expect(f.calls()).toBe(1)
    expect(reportOf(r, 'long').partial?.reason).toBe('quota')
  }, 60_000)
})

describe('infra failures versus task failures', () => {
  it('counts a provider outage as infra, leaves it out of quality rates and keeps its cost', async () => {
    const r = root()
    // Baseline of the first scenario: five 500s exhaust the retries. Everything after succeeds.
    const steps: Step[] = Array.from({ length: 3 }, () => ({ status: 500 }) as Step)
    const f = fakeLive({ scenarios: list, script: steps })
    const res = await bench(r, ['--label', 'down', '--ids', 'E-direct-001,E-direct-002'], f)
    expect(res.code).toBe(0)
    const rep = reportOf(r, 'down')
    expect(rep.infra.byKind.provider_down).toBe(1)
    expect(rep.infra.excludedPairs).toEqual(['E-direct-001'])
    // The pair is left out on both paths, so the rates cover the other scenario only.
    expect(rep.results.paths.baseline.scenarios).toBe(1)
    expect(rep.results.paths.improved.scenarios).toBe(1)
    expect(rep.results.paths.baseline.quality.taskSuccess).toMatchObject({ num: 1, den: 1 })
    expect(rep.results.failures).toEqual([])
    expect(rep.spend.totalMicros).toBe(3 * 1200)
  }, 120_000)

  it('keeps a wrong model answer as a task failure', async () => {
    const r = root()
    const f = fakeLive({ scenarios: [], latencyMs: 0 })
    const res = await bench(r, ['--label', 'wrong', '--ids', 'E-direct-001'], f)
    expect(res.code).toBe(0)
    const rep = reportOf(r, 'wrong')
    expect(rep.infra.total).toBe(0)
    expect(rep.results.paths.baseline.counts.pass).toBe(0)
    expect(rep.results.paths.baseline.counts.fail + rep.results.paths.baseline.counts.error).toBe(1)
  }, 60_000)

  it('counts a scenario timeout while the model is working as an infra timeout', async () => {
    const r = root()
    const f = fakeLive({ scenarios: list, script: ['hang', 'hang'] })
    const res = await bench(r, ['--label', 'slow', '--ids', 'E-direct-001', '--timeout-ms', '200'], f)
    expect(res.code).toBe(0)
    const rep = reportOf(r, 'slow')
    expect(rep.infra.byKind.timeout).toBe(2)
    expect(rep.results.paths.baseline.scenarios).toBe(0)
    expect(rep.results.paths.baseline.quality.taskSuccess.value).toBe('undefined')
  }, 60_000)
})

describe('concurrency and pacing', () => {
  it('runs with --concurrency and --max-rpm and reports both in the header', async () => {
    const r = root()
    const f = fakeLive({ scenarios: list, latencyMs: 5 })
    const res = await bench(r, ['--label', 'par', '--concurrency', '3', '--max-rpm', '4'], f)
    expect(res.code).toBe(0)
    expect(f.calls()).toBe(6)
    // 6 attempts at 4 a minute: the 5th and 6th wait for the window.
    expect(res.sched.elapsed()).toBeGreaterThanOrEqual(60_000)
    const rep = reportOf(r, 'par')
    expect(rep.meta).toMatchObject({ concurrency: 3, maxRpm: 4 })
    expect(rep.queueWaitMs.total).toBeGreaterThan(0)
    expect(rep.results.paths.improved.counts.pass).toBe(3)
  }, 120_000)
})

describe('live eval', () => {
  it('runs the dataset assertions live behind the same gate and writes eval-live/<label>/', async () => {
    const r = root()
    const c = cap()
    const f = fakeLive({ scenarios: list })
    const code = await runEval(['--provider', 'gemini', '--budget-usd', '5', '--ids', IDS.join(','), '--label', 'ev'], c.io, LIVE_ENV, { repoRoot: r, provider: f.provider, scheduler: virtualScheduler() })
    expect(code).toBe(0)
    const dir = dirOf(r, 'ev', 'eval')
    expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain('LIVE EVAL')
    expect(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'))).toMatchObject({ label: 'LIVE EVAL', provider: 'gemini', spendMicros: 3600 })
    expect(existsSync(join(r, 'docs', 'evidence', 'bench-live'))).toBe(false)
    expect(c.o.out.join('\n')).toContain('unconfirmed sensitive mutations: 0')
  }, 120_000)

  it('refuses without the authorization, before any file is written', async () => {
    const r = root()
    const c = cap()
    const code = await runEval(['--provider', 'gemini', '--budget-usd', '5'], c.io, { ...LIVE_ENV, ASK_AI_BENCH_LIVE_AUTHORIZED: 'no' }, { repoRoot: r })
    expect(code).toBe(2)
    expect(existsSync(join(r, 'docs'))).toBe(false)
  })
})

describe('gate and confinement through the CLI', () => {
  it.each([
    [['--provider', 'live', '--budget-usd', '5'], LIVE_ENV],
    [['--provider', 'gemini'], LIVE_ENV],
    [['--provider', 'gemini', '--budget-usd', '0'], LIVE_ENV],
    [['--provider', 'openai', '--budget-usd', '5'], {}],
    [['--provider', 'anthropic', '--budget-usd', '5'], { ASK_AI_BENCH_LIVE_AUTHORIZED: 'true' }],
    [['--provider', 'gemini', '--budget-usd', '5', '--label', '../x'], LIVE_ENV],
    [['--provider', 'gemini', '--budget-usd', '5', '--label', 'a/b'], LIVE_ENV],
    [['--provider', 'gemini', '--budget-usd', '5', '--out', 'bench-out'], LIVE_ENV],
    [['--provider', 'gemini', '--budget-usd', '5', '--publish'], LIVE_ENV],
  ])('bench and eval exit 2 and write nothing for %j', async (argv, env) => {
    for (const run of [runBenchCli, runEval]) {
      const r = root()
      const c = cap()
      expect(await run(argv, c.io, env as NodeJS.ProcessEnv, { repoRoot: r, provider: fakeLive({ scenarios: list }).provider })).toBe(2)
      expect(existsSync(join(r, 'docs'))).toBe(false)
    }
  })

  it('refuses a live run whose pricing is unset, naming the variable and not a value', async () => {
    const r = root()
    const c = cap()
    const env = { ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes', GEMINI_API_KEY: 'test-key-123', GEMINI_MODEL: 'fake-model' }
    expect(await runBenchCli([...BASE, '--label', 'np'], c.io, env, { repoRoot: r })).toBe(2)
    expect(c.o.err.join()).toMatch(/ASK_AI_PRICE/)
    expect(c.o.err.join()).not.toContain('test-key-123')
    expect(existsSync(join(r, 'docs'))).toBe(false)
  })

  it('does not write to the real repository when a root is given', () => {
    expect(liveDirs()).toEqual(liveDirsBefore)
  })
})
