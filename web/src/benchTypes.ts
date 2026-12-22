/** The part of the benchmark report that the page reads. Copied from server/src/bench/report.ts, not imported. */
export type Maybe<T> = { status: 'measured'; value: T } | { status: 'undefined'; reason: string } | { status: 'unmeasured' }
export interface Ratio {
  num: number
  den: number
  value: number | 'undefined'
}
export interface LatencyCell {
  n: number
  p50: Maybe<number>
  p95: Maybe<number>
  timeouts: number
  missingFirst: number
  lowN: boolean
}
export interface PathSection {
  scenarios: number
  requests: number
  counts: { pass: number; fail: number; error: number; timeout: number }
  latency: Record<'direct' | 'complex', { first: LatencyCell; completion: LatencyCell }>
  tokens: { calls: number; retries: number; input: number; cacheRead: number; cacheWrite: number; output: number }
  spend: { totalMicros: number; perRequestMicros: Maybe<number>; perSuccessMicros: Maybe<number> }
  quality: { selection: Ratio; parameters: Ratio; finalState: Ratio; taskSuccess: Ratio; unconfirmedSensitive: number }
}
export interface TargetResult {
  id: string
  label: string
  comparator: string
  threshold: number
  unit: 's' | 'ratio' | 'count'
  basis: string
  paths: Partial<Record<'baseline' | 'improved', { value: Maybe<number>; verdict: 'met' | 'missed' | 'unmeasured' | 'undefined' }>>
}
export interface BenchReport {
  label: string
  meta: { gitSha: string; datasetVersion: string; datasetRevision: number; reps: number; timeoutMs: number; cachePolicy: string; model: string; command: string; timingNote: string; pricing: { currency: string; source: string; asOf: string } }
  mock: {
    note: string
    paths: Record<'baseline' | 'improved', PathSection>
    comparison: { inputTokens: Maybe<number>; costReduction: Maybe<number> }
    targets: TargetResult[]
    missedTargets: string[]
    regressions: Array<{ id: string; kind: string; base: string; now: string }>
    failures: Array<{ path: string; id: string; status: string; reason: string }>
  }
  live: { status: 'unmeasured'; reason: string }
  limitations: string[]
}

/** A measured value, or the reason it has none, as the live reports write it. */
export type LiveMaybe = { status: 'measured'; value: number } | { status: string }
export interface LivePathSummary {
  taskSuccess: { num: number; den: number }
  directFirstMs: { p50: LiveMaybe; p95: LiveMaybe }
  complexCompletionMs: { p50: LiveMaybe; p95: LiveMaybe }
  perSuccessMicros: LiveMaybe
}
/** One committed live run, summarized by GET /api/benchmarks/live. */
export interface LiveRunSummary {
  name: string
  provider: string
  model: string
  start: string
  scenarios: number
  spendMicros: number
  infraFailures: number
  hasRunSettings: boolean
  missedTargets: string[]
  paths: { baseline: LivePathSummary; improved: LivePathSummary }
}
