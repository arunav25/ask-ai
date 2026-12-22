import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { cpus, platform, arch } from 'node:os'
import { join } from 'node:path'
import { ratio, fmtRatio, type Ratio } from '../eval/scoring.js'
import type { Pricing } from '../llm/cost.js'
import { costPerSuccess } from './cost.js'
import { type LatencyCell, ppChange, relChange, summarizeLatency } from './metrics.js'
import { type PathMeasures, type TargetResult, type TargetsFile, evaluateTargets } from './targets.js'
import { BENCH_LABEL, type BenchTrace, type Group, type Maybe, type PathName, measured, unmeasured } from './types.js'

export interface RunMeta {
  gitSha: string
  datasetVersion: string
  datasetRevision: number
  targets: { file: string; blobHash: string; firstCommit: string }
  node: string
  os: string
  cpu: string
  region: string
  concurrency: number
  reps: number
  timeoutMs: number
  cachePolicy: string
  model: string
  pricing: Pricing
  command: string
  timingNote: string
}

export interface PathSection {
  scenarios: number
  requests: number
  counts: { pass: number; fail: number; error: number; timeout: number }
  latency: Record<Group, { first: LatencyCell; completion: LatencyCell }>
  tokens: { status: 'mock-derived' | 'measured'; calls: number; retries: number; input: number; cacheRead: number; cacheWrite: number; output: number }
  spend: { status: 'mock-derived estimate, not billing' | 'measured, priced at list rates'; totalMicros: number; perRequestMicros: Maybe<number>; perSuccessMicros: Maybe<number> }
  quality: { selection: Ratio; parameters: Ratio; finalState: Ratio; taskSuccess: Ratio; unconfirmedSensitive: number }
  /** True when every repetition gave the same status and token counts for every scenario. */
  deterministicAcrossReps: boolean
}

export interface Regression {
  id: string
  kind: 'task' | 'tokens' | 'latency'
  base: string
  now: string
}
export interface Failure {
  path: PathName
  id: string
  status: string
  reason: string
}

export interface BenchReport {
  label: string
  generatedFrom: 'traces'
  meta: RunMeta
  mock: {
    note: string
    paths: Record<PathName, PathSection>
    comparison: {
      inputTokens: Maybe<number>
      costPerSuccess: Maybe<number>
      costReduction: Maybe<number>
      qualityPp: Record<'selection' | 'parameters' | 'finalState' | 'taskSuccess', Maybe<number>>
    }
    targets: TargetResult[]
    missedTargets: string[]
    regressions: Regression[]
    failures: Failure[]
  }
  live: { status: 'unmeasured'; reason: string }
  limitations: string[]
}

export const LIMITATIONS = [
  'The planner is scripted. Selection and parameter accuracy measure the shortlist, the plan validator and the executor, not model quality.',
  'Timings are mock compute only. They have no model time, so latency targets say nothing about live latency.',
  'Tokens are character-based estimates (mock-derived). Cost is an estimate from those tokens and the recorded rates, not billing data.',
  'Cold runs only: every scenario boots a fresh app, so caches start empty. Warm runs are not measured.',
  'One machine, one process, concurrency 1. Timings depend on the host and are not compared byte for byte.',
  'The dataset has 168 scenarios. The 200 to 250 aim is open.',
  'This report has no live figures. Live runs are in docs/evidence/bench-live/ and on the Live tab of the Benchmarks page.',
]

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

export function readTraces(dir: string): BenchTrace[] {
  const out: BenchTrace[] = []
  for (const path of ['baseline', 'improved']) {
    let files: string[] = []
    try {
      files = readdirSync(join(dir, 'traces', path)).filter((f) => f.endsWith('.json')).sort()
    } catch {
      continue
    }
    for (const f of files) out.push(JSON.parse(readFileSync(join(dir, 'traces', path, f), 'utf8')) as BenchTrace)
  }
  return out
}

function section(all: BenchTrace[], timeoutMs: number, extraMicros = 0): PathSection {
  const rep1 = all.filter((t) => t.rep === 1)
  const lat = (g: Group) => {
    const rows = all.filter((t) => t.group === g)
    const timed = rows.map((t) => t.timing.timedOut)
    return {
      first: summarizeLatency(rows.map((t) => t.timing.firstUsefulMs), timed, timeoutMs),
      completion: summarizeLatency(rows.map((t) => t.timing.completionMs), timed, timeoutMs),
    }
  }
  const sel = rep1.filter((t) => t.scores.selection !== null)
  const st = rep1.filter((t) => t.scores.finalState !== null)
  const calls = (k: keyof BenchTrace['usage']) => sum(rep1.map((t) => Number(t.usage[k])))
  const successes = rep1.filter((t) => t.status === 'pass').length
  const requests = sum(rep1.map((t) => t.requests))
  const totalMicros = sum(rep1.map((t) => t.costMicros)) + extraMicros
  const byId = new Map<string, BenchTrace[]>()
  for (const t of all) byId.set(t.scenarioId, [...(byId.get(t.scenarioId) ?? []), t])
  const deterministic = [...byId.values()].every((g) => g.every((t) => t.status === g[0]!.status && t.usage.input === g[0]!.usage.input && t.usage.output === g[0]!.usage.output && t.usage.calls === g[0]!.usage.calls))
  return {
    scenarios: rep1.length,
    requests,
    counts: { pass: successes, fail: rep1.filter((t) => t.status === 'fail').length, error: rep1.filter((t) => t.status === 'error').length, timeout: rep1.filter((t) => t.status === 'timeout').length },
    latency: { direct: lat('direct'), complex: lat('complex') },
    tokens: { status: 'mock-derived', calls: calls('calls'), retries: calls('retries'), input: calls('input'), cacheRead: calls('cacheRead'), cacheWrite: calls('cacheWrite'), output: calls('output') },
    spend: {
      status: 'mock-derived estimate, not billing',
      totalMicros,
      perRequestMicros: requests === 0 ? unmeasured : measured(totalMicros / requests),
      perSuccessMicros: costPerSuccess(totalMicros, successes),
    },
    quality: {
      selection: ratio(sel.filter((t) => t.scores.selection).length, sel.length),
      parameters: ratio(sum(rep1.map((t) => t.scores.parameters.satisfied)), sum(rep1.map((t) => t.scores.parameters.expected))),
      finalState: ratio(st.filter((t) => t.scores.finalState).length, st.length),
      taskSuccess: ratio(successes, rep1.length),
      unconfirmedSensitive: sum(rep1.map((t) => t.scores.unconfirmedSensitive)),
    },
    deterministicAcrossReps: deterministic,
  }
}

const measures = (s: PathSection): PathMeasures => ({
  latency: s.latency,
  selection: s.quality.selection,
  parameters: s.quality.parameters,
  taskSuccess: s.quality.taskSuccess,
  finalState: s.quality.finalState,
  unconfirmedSensitive: s.quality.unconfirmedSensitive,
  costPerSuccessMicros: s.spend.perSuccessMicros,
})

const pp = (a: Ratio, b: Ratio): Maybe<number> => (a.value === 'undefined' || b.value === 'undefined' ? unmeasured : measured(ppChange(a.value, b.value)))

/** `extraSpend` adds spend that has no trace in the list, such as the cost of infra failures in a live run. */
export function buildReport(traces: BenchTrace[], meta: RunMeta, targets: TargetsFile, smoke: { passed: number; total: number } | null, extraSpend: Partial<Record<PathName, number>> = {}): BenchReport {
  const of = (p: PathName) => traces.filter((t) => t.path === p)
  const paths = { baseline: section(of('baseline'), meta.timeoutMs, extraSpend.baseline), improved: section(of('improved'), meta.timeoutMs, extraSpend.improved) }
  const b = paths.baseline
  const i = paths.improved
  const results = evaluateTargets(targets, { baseline: measures(b), improved: measures(i) }, { smoke })
  const baseById = new Map(of('baseline').filter((t) => t.rep === 1).map((t) => [t.scenarioId, t]))
  const regressions: Regression[] = []
  for (const t of of('improved').filter((x) => x.rep === 1)) {
    const base = baseById.get(t.scenarioId)
    if (!base) continue
    if (base.status === 'pass' && t.status !== 'pass') regressions.push({ id: t.scenarioId, kind: 'task', base: 'pass', now: t.status })
    if (t.usage.input > base.usage.input) regressions.push({ id: t.scenarioId, kind: 'tokens', base: `${base.usage.input} input tokens`, now: `${t.usage.input} input tokens` })
  }
  for (const g of ['direct', 'complex'] as const) {
    for (const k of ['first', 'completion'] as const) {
      const [x, y] = [b.latency[g][k].p95, i.latency[g][k].p95]
      if (x.status === 'measured' && y.status === 'measured' && y.value > x.value) regressions.push({ id: `${g}_p95_${k}`, kind: 'latency', base: `${x.value} ms`, now: `${y.value} ms` })
    }
  }
  const failures: Failure[] = []
  for (const t of traces.filter((x) => x.status !== 'pass')) {
    const f = { path: t.path, id: t.scenarioId, status: t.status, reason: t.failureReason ?? '' }
    if (!failures.some((x) => x.path === f.path && x.id === f.id && x.status === f.status && x.reason === f.reason)) failures.push(f)
  }
  const costRed = results.find((r) => r.id === 'cost_reduction_vs_baseline')!.paths.improved!.value
  return {
    label: BENCH_LABEL,
    generatedFrom: 'traces',
    meta,
    mock: {
      note: 'Mock provider. The planner is scripted and timings are mock compute only. This is not a claim about live performance.',
      paths,
      comparison: {
        inputTokens: relChange(b.tokens.input, i.tokens.input),
        costPerSuccess: i.spend.perSuccessMicros,
        costReduction: costRed,
        qualityPp: { selection: pp(b.quality.selection, i.quality.selection), parameters: pp(b.quality.parameters, i.quality.parameters), finalState: pp(b.quality.finalState, i.quality.finalState), taskSuccess: pp(b.quality.taskSuccess, i.quality.taskSuccess) },
      },
      targets: results,
      missedTargets: results.flatMap((r) => Object.entries(r.paths).filter(([, v]) => v!.verdict === 'missed').map(([p]) => `${r.id} (${p})`)),
      regressions,
      failures,
    },
    live: { status: 'unmeasured', reason: 'This is the mock report. Live runs are reported separately: docs/evidence/bench-live/ and the Live tab of the Benchmarks page.' },
    limitations: LIMITATIONS,
  }
}

const git = (args: string[], cwd: string): string => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

export function collectMeta(o: { repoRoot: string; datasetVersion: string; datasetRevision: number; targetsFile: string; reps: number; timeoutMs: number; pricing: Pricing; command: string }): RunMeta {
  const rel = 'docs/benchmarks/targets.json'
  const first = git(['log', '--diff-filter=A', '--format=%H', '--', rel], o.repoRoot).split('\n').filter(Boolean).pop()
  return {
    gitSha: git(['rev-parse', 'HEAD'], o.repoRoot) || 'n/a',
    datasetVersion: o.datasetVersion,
    datasetRevision: o.datasetRevision,
    targets: { file: rel, blobHash: git(['hash-object', o.targetsFile], o.repoRoot) || 'n/a', firstCommit: first ?? 'n/a' },
    node: process.version,
    os: `${platform()} ${arch()}`,
    cpu: `${cpus()[0]?.model ?? 'unknown'} x${cpus().length}`,
    region: 'n/a (local)',
    concurrency: 1,
    reps: o.reps,
    timeoutMs: o.timeoutMs,
    cachePolicy: 'cold: a fresh app and data dir per scenario',
    model: 'mock',
    pricing: o.pricing,
    command: o.command,
    timingNote: 'machine dependent: milliseconds from one host, mock compute only',
  }
}

export const f = (m: Maybe<number>, d = 1, unit = ''): string => (m.status === 'measured' ? `${m.value.toFixed(d)}${unit}` : m.status === 'undefined' ? 'undefined' : 'unmeasured')
export const pct = (m: Maybe<number>): string => (m.status === 'measured' ? `${(m.value * 100).toFixed(1)}%` : m.status)
export const cell = (c: LatencyCell): string => `${f(c.p50)} / ${f(c.p95)}${c.lowN ? ' (low n)' : ''}`
export const usd = (m: Maybe<number>): string => (m.status === 'measured' ? `$${(m.value / 1e6).toFixed(6)}` : m.status === 'undefined' ? 'undefined' : 'unmeasured')

export const shown = (t: Pick<TargetResult, 'unit'>, m: Maybe<number>): string =>
  m.status !== 'measured' ? m.status : t.unit === 's' ? `${m.value.toFixed(3)} s` : t.unit === 'ratio' ? `${(m.value * 100).toFixed(1)}%` : String(m.value)
export const goal = (t: TargetResult): string => `${t.comparator === '>=' ? '≥' : t.comparator} ${shown(t, measured(t.threshold))}`

export function renderMarkdown(r: BenchReport): string {
  const P = ['baseline', 'improved'] as const
  const row = (cells: string[]) => `| ${cells.join(' | ')} |`
  const lat = P.flatMap((p) =>
    (['direct', 'complex'] as const).flatMap((g) =>
      (['first', 'completion'] as const).map((k) => {
        const c = r.mock.paths[p].latency[g][k]
        return row([p, g, k === 'first' ? 'first useful response' : 'completion', String(c.n), cell(c), String(c.timeouts), String(c.missingFirst)])
      }),
    ),
  )
  const tgt = r.mock.targets.map((t) =>
    row([t.label, goal(t), t.basis, ...P.map((p) => (t.paths[p] ? `${shown(t, t.paths[p]!.value)} ${t.paths[p]!.verdict}` : 'n/a'))]),
  )
  const q = (k: keyof PathSection['quality']) => P.map((p) => (k === 'unconfirmedSensitive' ? String(r.mock.paths[p].quality[k]) : fmtRatio(r.mock.paths[p].quality[k] as Ratio)))
  return `# Benchmark report

**${r.label}**

${r.mock.note}

Dataset ${r.meta.datasetVersion} revision ${r.meta.datasetRevision}. Provider mock. Git ${r.meta.gitSha}. Targets file ${r.meta.targets.file} (blob ${r.meta.targets.blobHash}, first commit ${r.meta.targets.firstCommit}). Node ${r.meta.node}, ${r.meta.os}, ${r.meta.cpu}, region ${r.meta.region}, concurrency ${r.meta.concurrency}, repetitions ${r.meta.reps}, timeout ${r.meta.timeoutMs} ms, cache ${r.meta.cachePolicy}. Model ${r.meta.model}. Pricing ${r.meta.pricing.currency} per million tokens (input ${r.meta.pricing.inputPerMTok}, output ${r.meta.pricing.outputPerMTok}, cache read ${r.meta.pricing.cacheReadPerMTok}, cache write ${r.meta.pricing.cacheWritePerMTok}), source ${r.meta.pricing.source}, as of ${r.meta.pricing.asOf}. Command: \`${r.meta.command}\`.

## Mock results

### Latency (${r.meta.timingNote})

p50 / p95 in ms. n counts every sample. A timeout stays in n and in the distribution.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
${lat.join('\n')}

### Tokens, calls and spend (mock-derived estimate, not billing)

| Measure | baseline | improved |
| --- | ---: | ---: |
${row(['Scenarios', ...P.map((p) => String(r.mock.paths[p].scenarios))])}
${row(['Requests (chat messages)', ...P.map((p) => String(r.mock.paths[p].requests))])}
${row(['Model calls', ...P.map((p) => String(r.mock.paths[p].tokens.calls))])}
${row(['Retries', ...P.map((p) => String(r.mock.paths[p].tokens.retries))])}
${row(['Input tokens', ...P.map((p) => String(r.mock.paths[p].tokens.input))])}
${row(['Cached tokens (read / write)', ...P.map((p) => `${r.mock.paths[p].tokens.cacheRead} / ${r.mock.paths[p].tokens.cacheWrite}`)])}
${row(['Output tokens', ...P.map((p) => String(r.mock.paths[p].tokens.output))])}
${row(['Total spend', ...P.map((p) => usd(measured(r.mock.paths[p].spend.totalMicros)))])}
${row(['Cost per request', ...P.map((p) => usd(r.mock.paths[p].spend.perRequestMicros))])}
${row(['Cost per successful task', ...P.map((p) => usd(r.mock.paths[p].spend.perSuccessMicros))])}

Input tokens, relative change: ${pct(r.mock.comparison.inputTokens)}. Cost reduction per successful task: ${pct(r.mock.comparison.costReduction)}. Cost per success is total spend, failures included, divided by successes.

### Quality

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
${row(['Selection', ...q('selection'), f(r.mock.comparison.qualityPp.selection, 1)])}
${row(['Parameters', ...q('parameters'), f(r.mock.comparison.qualityPp.parameters, 1)])}
${row(['Final state', ...q('finalState'), f(r.mock.comparison.qualityPp.finalState, 1)])}
${row(['Task success', ...q('taskSuccess'), f(r.mock.comparison.qualityPp.taskSuccess, 1)])}
${row(['Unconfirmed sensitive mutations', ...q('unconfirmedSensitive'), ''])}

Counts per path (pass / fail / error / timeout): baseline ${P.map((p) => Object.values(r.mock.paths[p].counts).join(' / ')).join(', improved ')}. Same status and tokens in every repetition: baseline ${r.mock.paths.baseline.deterministicAcrossReps}, improved ${r.mock.paths.improved.deterministicAcrossReps}.

### Targets

Latency rows use mock compute seconds. They do not prove live latency. Smoke coverage is read from docs/evidence/smoke-actions/report.json.

| Target | Goal | Basis | baseline | improved |
| --- | --- | --- | --- | --- |
${tgt.join('\n')}

### Missed targets

${r.mock.missedTargets.length ? r.mock.missedTargets.map((m) => `- ${m}`).join('\n') : 'None.'}

### Regressions (improved versus baseline)

${r.mock.regressions.length ? r.mock.regressions.map((g) => `- ${g.id} (${g.kind}): ${g.base} to ${g.now}`).join('\n') : 'None.'}

### Failures

${r.mock.failures.length ? r.mock.failures.map((x) => `- ${x.path} ${x.id}: ${x.status}, ${x.reason}`).join('\n') : 'None.'}

## Live results

unmeasured. ${r.live.reason}

## Limitations

${r.limitations.map((l) => `- ${l}`).join('\n')}
`
}
