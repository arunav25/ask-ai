import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { pricingSchema } from '../llm/cost.js'
import type { Ratio } from '../eval/scoring.js'
import { costReduction } from './cost.js'
import type { LatencyCell } from './metrics.js'
import { type Group, type Maybe, type PathName, measured, undef, unmeasured } from './types.js'

export class TargetsError extends Error {
  constructor(message: string, readonly kind: 'missing' | 'invalid' | 'revision' = 'invalid') {
    super(message)
  }
}

const target = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  comparator: z.enum(['<', '>=', '==']),
  threshold: z.number().finite(),
  unit: z.enum(['s', 'ratio', 'count']),
  group: z.enum(['direct', 'complex']).optional(),
})
export const targetsFileSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.literal('proposed'),
  datasetVersion: z.string().min(1),
  datasetRevision: z.number().int().min(1),
  recordedBefore: z.string(),
  rationale: z.string().min(1),
  pricing: pricingSchema,
  targets: z.array(target).length(10),
  history: z.array(z.object({ at: z.string(), targetId: z.string(), from: z.unknown(), to: z.unknown(), rationale: z.string().min(1), datasetRevision: z.number().int() })),
})
export type TargetsFile = z.infer<typeof targetsFileSchema>
export type Target = TargetsFile['targets'][number]

/** Refuses a missing or invalid file, and a dataset revision that the file does not record or explain in its history. */
export function loadTargets(path: string, dataset: { version: string; revision: number }): TargetsFile {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    throw new TargetsError(`targets file not found: ${path}. Targets must be committed before any benchmark run.`, 'missing')
  }
  const parsed = targetsFileSchema.safeParse(JSON.parse(raw))
  if (!parsed.success) throw new TargetsError(`targets file is invalid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  const t = parsed.data
  const explained = t.history.some((h) => h.datasetRevision === dataset.revision)
  if (t.datasetVersion !== dataset.version || (t.datasetRevision !== dataset.revision && !explained)) {
    throw new TargetsError(
      `targets record dataset ${t.datasetVersion} revision ${t.datasetRevision}, but the dataset is ${dataset.version} revision ${dataset.revision}. Add a history row with the reason.`,
      'revision',
    )
  }
  return t
}

export type TargetVerdict = 'met' | 'missed' | 'unmeasured' | 'undefined'
export type TargetBasis = 'mock-compute' | 'mock-derived' | 'smoke-report' | 'eval-check'

export interface PathMeasures {
  latency: Record<Group, { first: LatencyCell; completion: LatencyCell }>
  selection: Ratio
  parameters: Ratio
  taskSuccess: Ratio
  finalState: Ratio
  unconfirmedSensitive: number
  costPerSuccessMicros: Maybe<number>
}

export interface TargetResult {
  id: string
  label: string
  comparator: Target['comparator']
  threshold: number
  unit: Target['unit']
  basis: TargetBasis
  /** Per path. The cost target compares the two paths, so it has the improved entry only. */
  paths: Partial<Record<PathName, { value: Maybe<number>; verdict: TargetVerdict }>>
}

export function verdictOf(t: Pick<Target, 'comparator' | 'threshold'>, v: Maybe<number>): TargetVerdict {
  if (v.status !== 'measured') return v.status
  const ok = t.comparator === '<' ? v.value < t.threshold : t.comparator === '>=' ? v.value >= t.threshold : v.value === t.threshold
  return ok ? 'met' : 'missed'
}

const fromRatio = (r: Ratio): Maybe<number> => (r.value === 'undefined' ? undef('zero denominator') : measured(r.value))
const fromMs = (m: Maybe<number>): Maybe<number> => (m.status === 'measured' ? measured(m.value / 1000) : m)

/** Smoke coverage comes from the committed smoke report. It is never recomputed here. */
export function evaluateTargets(
  file: TargetsFile,
  m: Record<PathName, PathMeasures>,
  extern: { smoke: { passed: number; total: number } | null },
): TargetResult[] {
  const value = (id: string, p: PathName): { value: Maybe<number>; basis: TargetBasis } => {
    const x = m[p]
    switch (id) {
      case 'direct_p95_first': return { value: fromMs(x.latency.direct.first.p95), basis: 'mock-compute' }
      case 'direct_p95_completion': return { value: fromMs(x.latency.direct.completion.p95), basis: 'mock-compute' }
      case 'complex_p95_first': return { value: fromMs(x.latency.complex.first.p95), basis: 'mock-compute' }
      case 'complex_p95_completion': return { value: fromMs(x.latency.complex.completion.p95), basis: 'mock-compute' }
      case 'selection_accuracy': return { value: fromRatio(x.selection), basis: 'mock-derived' }
      case 'parameter_accuracy': return { value: fromRatio(x.parameters), basis: 'mock-derived' }
      case 'task_success': return { value: fromRatio(x.taskSuccess), basis: 'mock-derived' }
      case 'unconfirmed_sensitive': return { value: measured(x.unconfirmedSensitive), basis: 'eval-check' }
      default: throw new TargetsError(`unknown target id ${id}`)
    }
  }
  return file.targets.map((t): TargetResult => {
    const base = { id: t.id, label: t.label, comparator: t.comparator, threshold: t.threshold, unit: t.unit }
    if (t.id === 'smoke_coverage') {
      const v: Maybe<number> = extern.smoke ? measured(extern.smoke.passed) : unmeasured
      return { ...base, basis: 'smoke-report', paths: { improved: { value: v, verdict: extern.smoke && extern.smoke.total !== t.threshold ? 'missed' : verdictOf(t, v) } } }
    }
    if (t.id === 'cost_reduction_vs_baseline') {
      const v = costReduction(m.baseline.costPerSuccessMicros, m.improved.costPerSuccessMicros)
      return { ...base, basis: 'mock-derived', paths: { improved: { value: v, verdict: verdictOf(t, v) } } }
    }
    const paths: TargetResult['paths'] = {}
    let basis: TargetBasis = 'mock-derived'
    for (const p of ['baseline', 'improved'] as const) {
      const r = value(t.id, p)
      basis = r.basis
      paths[p] = { value: r.value, verdict: verdictOf(t, r.value) }
    }
    return { ...base, basis, paths }
  })
}
