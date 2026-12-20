import type { RetrievalOutcome } from './coverage.js'

export interface RunMetrics {
  scenarioId: string
  /** Mock input tokens summed over the model calls of the request. */
  promptTokens: number
  calls: number
  latencyMs: number
  selectionOk: boolean
  outcome?: RetrievalOutcome | 'n/a'
}
export type RegressionKind = 'selection' | 'tokens' | 'calls' | 'latency'
export interface ComparisonRow {
  id: string
  base: RunMetrics
  imp: RunMetrics
  dTokens: number
  /** null when the baseline is 0. */
  dTokensPct: number | null
  regressions: RegressionKind[]
}
export interface Comparison {
  rows: ComparisonRow[]
  totals: {
    scenarios: number
    meanTokensBase: number
    meanTokensImp: number
    dMeanTokens: number
    dMeanTokensPct: number | null
    selectionBase: number
    selectionImp: number
    meanCallsBase: number
    meanCallsImp: number
  }
  /** One line per regression. Never filtered. */
  regressions: string[]
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const pct = (d: number, base: number) => (base === 0 ? null : d / base)

/** Compares two runs of the same scenarios. Throws when the scenario sets differ. Lists every regression. */
export function compareRuns(base: readonly RunMetrics[], imp: readonly RunMetrics[]): Comparison {
  const ids = (rs: readonly RunMetrics[]) => rs.map((r) => r.scenarioId).sort().join('|')
  if (ids(base) !== ids(imp)) throw new Error('baseline and improved runs must cover the same scenarios')
  const byId = new Map(imp.map((r) => [r.scenarioId, r]))
  const rows = base.map((b): ComparisonRow => {
    const i = byId.get(b.scenarioId) as RunMetrics
    const regressions: RegressionKind[] = []
    if (b.selectionOk && !i.selectionOk) regressions.push('selection')
    if (i.promptTokens > b.promptTokens) regressions.push('tokens')
    if (i.calls > b.calls) regressions.push('calls')
    if (i.latencyMs > b.latencyMs) regressions.push('latency')
    const d = i.promptTokens - b.promptTokens
    return { id: b.scenarioId, base: b, imp: i, dTokens: d, dTokensPct: pct(d, b.promptTokens), regressions }
  })
  const mb = mean(base.map((r) => r.promptTokens))
  const mi = mean(imp.map((r) => r.promptTokens))
  return {
    rows,
    totals: {
      scenarios: rows.length,
      meanTokensBase: mb,
      meanTokensImp: mi,
      dMeanTokens: mi - mb,
      dMeanTokensPct: pct(mi - mb, mb),
      selectionBase: base.filter((r) => r.selectionOk).length / Math.max(1, base.length),
      selectionImp: imp.filter((r) => r.selectionOk).length / Math.max(1, imp.length),
      meanCallsBase: mean(base.map((r) => r.calls)),
      meanCallsImp: mean(imp.map((r) => r.calls)),
    },
    regressions: rows.flatMap((r) => r.regressions.map((k) => `${r.id}: ${k} (baseline ${r.base[k === 'selection' ? 'selectionOk' : k === 'tokens' ? 'promptTokens' : k === 'calls' ? 'calls' : 'latencyMs']} -> improved ${r.imp[k === 'selection' ? 'selectionOk' : k === 'tokens' ? 'promptTokens' : k === 'calls' ? 'calls' : 'latencyMs']})`)),
  }
}

/** Markdown table. Labelled as a mock estimate. */
export function renderComparison(c: Comparison, meta: { label: string; flags: string }): string {
  const f = (n: number) => n.toFixed(1)
  const p = (n: number | null) => (n === null ? 'n/a' : `${(n * 100).toFixed(1)}%`)
  const t = c.totals
  return [
    `# Improved vs baseline (${meta.label})`,
    '',
    `Flags on the improved run: ${meta.flags}. Token counts are mock estimates (characters / 4), not real tokenization. Latency is not compared here: the mock provider has no model time.`,
    '',
    '| Metric | Baseline | Improved | Change |',
    '| --- | --- | --- | --- |',
    `| Scenarios | ${t.scenarios} | ${t.scenarios} | |`,
    `| Mean prompt tokens per request | ${f(t.meanTokensBase)} | ${f(t.meanTokensImp)} | ${f(t.dMeanTokens)} (${p(t.dMeanTokensPct)}) |`,
    `| Mean model calls per request | ${f(t.meanCallsBase)} | ${f(t.meanCallsImp)} | ${f(t.meanCallsImp - t.meanCallsBase)} |`,
    `| Action in shortlist | ${p(t.selectionBase)} | ${p(t.selectionImp)} | ${((t.selectionImp - t.selectionBase) * 100).toFixed(1)} points |`,
    '',
    `Regressions: ${c.regressions.length ? '' : 'none'}`,
    ...c.regressions.map((r) => `- ${r}`),
    '',
    '| Scenario | Baseline tokens | Improved tokens | Change | Regressions |',
    '| --- | --- | --- | --- | --- |',
    ...c.rows.map((r) => `| ${r.id} | ${r.base.promptTokens} | ${r.imp.promptTokens} | ${r.dTokens} (${p(r.dTokensPct)}) | ${r.regressions.join(', ') || '-'} |`),
    '',
  ].join('\n')
}
