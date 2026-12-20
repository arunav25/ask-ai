import { type ScenarioResult, type ScenarioStatus } from './runner.js'
import { fmtRatio, ratio, type Ratio } from './scoring.js'
import { DATASET_VERSION, EVAL_LABEL, type Scenario, type Unmeasured, UNMEASURED } from './schema.js'

export interface Breakdown {
  taskSuccess: Ratio
  selection: Ratio
  parameters: Ratio
}
export interface EvalSummary {
  label: typeof EVAL_LABEL
  provider: 'mock'
  datasetVersion: string
  revision: number
  counts: { total: number; pass: number; fail: number; error: number }
  measures: { selection: Ratio; parameters: Ratio; taskSuccess: Ratio; finalState: Ratio; unconfirmedSensitiveMutations: number }
  breakdowns: Record<'caseType' | 'split' | 'complexity', Record<string, Breakdown>>
  latency: Unmeasured
  cost: Unmeasured
  tokens: { status: 'mock-derived'; calls: number; input: number; output: number }
  results: Array<{ id: string; status: ScenarioStatus; split: string; caseType: string; failed: string[] }>
}

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

function breakdown(rs: Array<{ r: ScenarioResult; s: Scenario }>): Breakdown {
  const sel = rs.filter(({ r }) => r.scores.selection !== null)
  return {
    taskSuccess: ratio(rs.filter(({ r }) => r.status === 'pass').length, rs.length),
    selection: ratio(sel.filter(({ r }) => r.scores.selection).length, sel.length),
    parameters: ratio(sum(rs.map(({ r }) => r.scores.parameters.satisfied)), sum(rs.map(({ r }) => r.scores.parameters.expected))),
  }
}

export function summarize(list: Scenario[], results: ScenarioResult[], revision: number): EvalSummary {
  const pairs = results.map((r) => ({ r, s: list.find((x) => x.id === r.id)! }))
  const by = (key: 'caseType' | 'split' | 'complexity') => {
    const out: Record<string, Breakdown> = {}
    for (const k of [...new Set(pairs.map((p) => p.s[key]))].sort()) out[k] = breakdown(pairs.filter((p) => p.s[key] === k))
    return out
  }
  const all = breakdown(pairs)
  const withState = pairs.filter(({ r }) => r.scores.finalState !== null)
  return {
    label: EVAL_LABEL,
    provider: 'mock',
    datasetVersion: DATASET_VERSION,
    revision,
    counts: { total: results.length, pass: results.filter((r) => r.status === 'pass').length, fail: results.filter((r) => r.status === 'fail').length, error: results.filter((r) => r.status === 'error').length },
    measures: { ...all, finalState: ratio(withState.filter(({ r }) => r.scores.finalState).length, withState.length), unconfirmedSensitiveMutations: sum(results.map((r) => r.scores.unconfirmedSensitive)) },
    breakdowns: { caseType: by('caseType'), split: by('split'), complexity: by('complexity') },
    latency: UNMEASURED,
    cost: UNMEASURED,
    tokens: { status: 'mock-derived', calls: sum(results.map((r) => r.trace.usage.calls)), input: sum(results.map((r) => r.trace.usage.input)), output: sum(results.map((r) => r.trace.usage.output)) },
    results: pairs.map(({ r, s }) => ({ id: r.id, status: r.status, split: s.split, caseType: s.caseType, failed: r.assertions.filter((a) => !a.ok).map((a) => a.id) })),
  }
}

export function renderSummaryMarkdown(s: EvalSummary): string {
  const rows = (b: Record<string, Breakdown>) => Object.entries(b).map(([k, v]) => `| ${k} | ${fmtRatio(v.taskSuccess)} | ${fmtRatio(v.selection)} | ${fmtRatio(v.parameters)} |`).join('\n')
  const failing = s.results.filter((r) => r.status !== 'pass')
  return `# Evaluation summary

**${s.label}**

Provider: mock. Dataset ${s.datasetVersion}, revision ${s.revision}. The planner output is scripted, so this checks the executor, validator, policy and state handling. It does not measure model quality.

- Scenarios: ${s.counts.total} (pass ${s.counts.pass}, fail ${s.counts.fail}, error ${s.counts.error})
- Selection: ${fmtRatio(s.measures.selection)}
- Parameters: ${fmtRatio(s.measures.parameters)}
- Task success: ${fmtRatio(s.measures.taskSuccess)}
- Final state: ${fmtRatio(s.measures.finalState)}
- Unconfirmed sensitive mutations: ${s.measures.unconfirmedSensitiveMutations}
- Latency: unmeasured
- Cost: unmeasured
- Mock-derived tokens (character based, not billing data): ${s.tokens.calls} calls, ${s.tokens.input} in, ${s.tokens.output} out

## By case type

| Case type | Task success | Selection | Parameters |
| --- | --- | --- | --- |
${rows(s.breakdowns.caseType)}

## By split

| Split | Task success | Selection | Parameters |
| --- | --- | --- | --- |
${rows(s.breakdowns.split)}

## By complexity

| Complexity | Task success | Selection | Parameters |
| --- | --- | --- | --- |
${rows(s.breakdowns.complexity)}

## Failures

${failing.length ? failing.map((f) => `- ${f.id}: ${f.status}, ${f.failed.join(', ')}`).join('\n') : 'None.'}
`
}
