import { fmtRatio, type Ratio } from '../../eval/scoring.js'
import { type BenchReport, type PathSection, type RunMeta, buildReport, cell, f, goal, pct, shown, usd } from '../report.js'
import type { TargetsFile } from '../targets.js'
import { type BenchTrace, type InfraKind, LIVE_LABEL, type Maybe, type PathName, measured } from '../types.js'
import type { StopReason } from './guard.js'
import type { RunManifest, SpendRow } from './manifest.js'

export const PARTIAL_TEXT: Record<StopReason, string> = { budget: 'PARTIAL: budget reached', quota: 'PARTIAL: provider quota reached' }
const PATHS: PathName[] = ['baseline', 'improved']
const KINDS: InfraKind[] = ['quota', 'rate_limited', 'timeout', 'provider_down']
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

export interface LiveReport {
  label: typeof LIVE_LABEL
  partial?: { reason: StopReason; text: string; resume: string }
  meta: RunMeta & { provider: string; maxRpm: number | null; budgetUsd: number; start: string; end: string; warnings: string[] }
  pricing: { source: string; asOf: string; note: string; targetsJsonPricing: 'not used' }
  results: BenchReport['mock']
  infra: { total: number; byKind: Record<InfraKind, number>; byPath: Record<PathName, number>; excludedPairs: string[] }
  spend: { totalMicros: number; budgetMicros: number; overshootMicros: number; byPath: Record<PathName, number>; perSuccessMicros: Record<PathName, Maybe<number>> }
  queueWaitMs: { total: number; byPath: Record<PathName, number> }
  limitations: string[]
}

export const LIVE_LIMITATIONS = [
  'The model is real, so selection and parameter accuracy include model quality. Scenario assertions were written against scripted plans; a mock-only assertion (script.consumed) is not applied live.',
  'Wall-clock time includes provider network and model time. Time spent waiting for --max-rpm or a run-wide rate-limit pause is removed from the timings and reported as queue wait.',
  'Tokens come from the ledger (provider-reported usage). Cost is those tokens times the ASK_AI_PRICE_* list rates. It is not billing data, and a free-tier project is billed $0.',
  'Infra failures (quota, rate limit, timeout, provider down) are not task failures. They are left out of quality rates and latency, and their cost stays in total spend. A scenario with an infra failure on one path is left out on both paths.',
  'Cold runs only: every scenario boots a fresh app. Provider-side prompt caching is reported through measured cache tokens.',
  'Seeds are best effort: the dataset fixes clocks and ids, but providers may not honour a sampling seed, so repeat runs can differ.',
  'The targets in docs/benchmarks/targets.json are unchanged. Their cost reference is not used: live cost uses the provider config pricing.',
]

export function buildLiveReport(o: {
  traces: BenchTrace[]
  spend: SpendRow[]
  meta: RunMeta
  manifest: RunManifest
  targets: TargetsFile
  smoke: { passed: number; total: number } | null
  partial?: { reason: StopReason }
  resumeCommand: string
  args: { maxRpm?: number; budgetUsd: number }
  end: string
  warnings: string[]
}): LiveReport {
  const infra = o.traces.filter((t) => t.status === 'infra')
  const infraIds = new Set(infra.map((t) => t.scenarioId))
  const used = o.traces.filter((t) => !infraIds.has(t.scenarioId))
  const spendOf = (p: PathName, rep1Only = false) => sum(o.spend.filter((r) => r.path === p && (!rep1Only || r.rep === 1)).map((r) => r.micros))
  const extra = Object.fromEntries(PATHS.map((p) => [p, spendOf(p, true) - sum(used.filter((t) => t.path === p && t.rep === 1).map((t) => t.costMicros))])) as Record<PathName, number>
  const rep = buildReport(used, o.meta, o.targets, o.smoke, extra)
  for (const p of PATHS) {
    rep.mock.paths[p].tokens.status = 'measured'
    rep.mock.paths[p].spend.status = 'measured, priced at list rates'
  }
  rep.mock.note = 'Live provider. Latency is wall-clock including model time. Tokens and cost come from the ledger. Target verdicts compare live values with the unchanged targets.'
  const byKind = Object.fromEntries(KINDS.map((k) => [k, infra.filter((t) => t.infraKind === k).length])) as Record<InfraKind, number>
  const totalMicros = sum(o.spend.map((r) => r.micros))
  const budgetMicros = Math.round(o.args.budgetUsd * 1e6)
  const wait = (p: PathName) => sum(o.traces.filter((t) => t.path === p).map((t) => t.live?.queueWaitMs ?? 0))
  return {
    label: LIVE_LABEL,
    ...(o.partial ? { partial: { reason: o.partial.reason, text: PARTIAL_TEXT[o.partial.reason], resume: o.resumeCommand } } : {}),
    meta: { ...o.meta, provider: o.manifest.provider, maxRpm: o.args.maxRpm ?? null, budgetUsd: o.args.budgetUsd, start: o.manifest.startedAt, end: o.end, warnings: o.warnings },
    pricing: {
      source: o.meta.pricing.source,
      asOf: o.meta.pricing.asOf,
      note: 'priced at list rates (ASK_AI_PRICE_*, paid-tier list prices). A free-tier project is billed $0 by the provider. --budget-usd applies to this computed cost.',
      targetsJsonPricing: 'not used',
    },
    results: rep.mock,
    infra: {
      total: infra.length,
      byKind,
      byPath: { baseline: infra.filter((t) => t.path === 'baseline').length, improved: infra.filter((t) => t.path === 'improved').length },
      excludedPairs: [...infraIds].sort(),
    },
    spend: {
      totalMicros,
      budgetMicros,
      overshootMicros: Math.max(0, totalMicros - budgetMicros),
      byPath: { baseline: spendOf('baseline'), improved: spendOf('improved') },
      perSuccessMicros: { baseline: rep.mock.paths.baseline.spend.perSuccessMicros, improved: rep.mock.paths.improved.spend.perSuccessMicros },
    },
    queueWaitMs: { total: wait('baseline') + wait('improved'), byPath: { baseline: wait('baseline'), improved: wait('improved') } },
    limitations: LIVE_LIMITATIONS,
  }
}

export function renderLiveMarkdown(r: LiveReport): string {
  const row = (cells: string[]) => `| ${cells.join(' | ')} |`
  const res = r.results
  const lat = PATHS.flatMap((p) =>
    (['direct', 'complex'] as const).flatMap((g) =>
      (['first', 'completion'] as const).map((k) => {
        const c = res.paths[p].latency[g][k]
        return row([p, g, k === 'first' ? 'first useful response' : 'completion', String(c.n), cell(c), String(c.timeouts), String(c.missingFirst)])
      }),
    ),
  )
  const tgt = res.targets.map((t) => row([t.label, goal(t), ...PATHS.map((p) => (t.paths[p] ? `${shown(t, t.paths[p]!.value)} ${t.paths[p]!.verdict}` : 'n/a'))]))
  const q = (k: keyof PathSection['quality']) => PATHS.map((p) => (k === 'unconfirmedSensitive' ? String(res.paths[p].quality[k]) : fmtRatio(res.paths[p].quality[k] as Ratio)))
  const m = r.meta
  return `# Live benchmark report

**${r.label}**
${r.partial ? `\n**${r.partial.text}**\n\nThe run stopped before every scenario finished. Continue with: \`${r.partial.resume}\`\n` : ''}
Provider ${m.provider}, model ${m.model}. Pricing source ${m.pricing.source}, as of ${m.pricing.asOf}: ${r.pricing.note} Pricing came from the provider config, not from the Claude block of targets.json (${r.pricing.targetsJsonPricing}). Rates per million tokens: input ${m.pricing.inputPerMTok}, output ${m.pricing.outputPerMTok}, cache read ${m.pricing.cacheReadPerMTok}, cache write ${m.pricing.cacheWritePerMTok}.

Dataset ${m.datasetVersion} revision ${m.datasetRevision}. Git ${m.gitSha}. Concurrency ${m.concurrency}, max requests per minute ${m.maxRpm ?? 'unlimited'}, budget $${m.budgetUsd}, repetitions ${m.reps}, timeout ${m.timeoutMs} ms, cache ${m.cachePolicy}, region ${m.region}. Node ${m.node}, ${m.os}, ${m.cpu}. Started ${m.start}, ended ${m.end}. Command: \`${m.command}\`.
${m.warnings.length ? `\nWarnings: ${m.warnings.join(' ')}\n` : ''}
## Results

### Latency (wall-clock, model time included)

p50 / p95 in ms. Queue wait is excluded. Infra failures are excluded.

| Path | Group | Clock | n | p50 / p95 | Timeouts | Missing first |
| --- | --- | --- | ---: | --- | ---: | ---: |
${lat.join('\n')}

### Tokens, calls and spend (ledger, priced at list rates)

| Measure | baseline | improved |
| --- | ---: | ---: |
${row(['Scenarios (infra excluded)', ...PATHS.map((p) => String(res.paths[p].scenarios))])}
${row(['Model calls', ...PATHS.map((p) => String(res.paths[p].tokens.calls))])}
${row(['Retries', ...PATHS.map((p) => String(res.paths[p].tokens.retries))])}
${row(['Input tokens', ...PATHS.map((p) => String(res.paths[p].tokens.input))])}
${row(['Cached tokens (read / write)', ...PATHS.map((p) => `${res.paths[p].tokens.cacheRead} / ${res.paths[p].tokens.cacheWrite}`)])}
${row(['Output tokens', ...PATHS.map((p) => String(res.paths[p].tokens.output))])}
${row(['Spend, infra failures included', ...PATHS.map((p) => usd(measured(r.spend.byPath[p])))])}
${row(['Cost per successful task', ...PATHS.map((p) => usd(res.paths[p].spend.perSuccessMicros))])}

Total spend $${(r.spend.totalMicros / 1e6).toFixed(6)} of a $${(r.spend.budgetMicros / 1e6).toFixed(2)} budget${r.spend.overshootMicros ? ` (over by $${(r.spend.overshootMicros / 1e6).toFixed(6)}: jobs already running when the budget was reached)` : ''}. Input tokens, relative change: ${pct(res.comparison.inputTokens)}. Cost reduction per successful task: ${pct(res.comparison.costReduction)}. Queue wait total ${Math.round(r.queueWaitMs.total)} ms (baseline ${Math.round(r.queueWaitMs.byPath.baseline)}, improved ${Math.round(r.queueWaitMs.byPath.improved)}).

### Quality (infra failures excluded)

| Measure | baseline | improved | Change (pp) |
| --- | ---: | ---: | ---: |
${row(['Selection', ...q('selection'), f(res.comparison.qualityPp.selection, 1)])}
${row(['Parameters', ...q('parameters'), f(res.comparison.qualityPp.parameters, 1)])}
${row(['Final state', ...q('finalState'), f(res.comparison.qualityPp.finalState, 1)])}
${row(['Task success', ...q('taskSuccess'), f(res.comparison.qualityPp.taskSuccess, 1)])}
${row(['Unconfirmed sensitive mutations', ...q('unconfirmedSensitive'), ''])}

Counts per path (pass / fail / error / timeout): baseline ${Object.values(res.paths.baseline.counts).join(' / ')}, improved ${Object.values(res.paths.improved.counts).join(' / ')}.

### Infra failures (not task failures)

${r.infra.total} in total: ${KINDS.map((k) => `${k} ${r.infra.byKind[k]}`).join(', ')}. By path: baseline ${r.infra.byPath.baseline}, improved ${r.infra.byPath.improved}. Scenarios left out of the comparison: ${r.infra.excludedPairs.length ? r.infra.excludedPairs.join(', ') : 'none'}.

### Targets

Thresholds are the committed values in docs/benchmarks/targets.json, unchanged.

| Target | Goal | baseline | improved |
| --- | --- | --- | --- |
${tgt.join('\n')}

### Missed targets

${res.missedTargets.length ? res.missedTargets.map((x) => `- ${x}`).join('\n') : 'None.'}

### Regressions (improved versus baseline)

${res.regressions.length ? res.regressions.map((g) => `- ${g.id} (${g.kind}): ${g.base} to ${g.now}`).join('\n') : 'None.'}

### Failures

${res.failures.length ? res.failures.map((x) => `- ${x.path} ${x.id}: ${x.status}, ${x.reason}`).join('\n') : 'None.'}

## Limitations

${r.limitations.map((l) => `- ${l}`).join('\n')}
`
}
