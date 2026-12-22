import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { MAX_REPORT_BYTES } from './benchmarks.js'

/** A measured value or the reason it has none, as the live reports write it. */
type Maybe = { status: 'measured'; value: number } | { status: string }
interface Ratio { num: number; den: number }
interface PathSummary {
  taskSuccess: Ratio
  directFirstMs: { p50: Maybe; p95: Maybe }
  complexCompletionMs: { p50: Maybe; p95: Maybe }
  perSuccessMicros: Maybe
}
export interface LiveRunSummary {
  /** The run's folder under docs/evidence/bench-live, which names its settings. */
  name: string
  provider: string
  model: string
  start: string
  scenarios: number
  spendMicros: number
  infraFailures: number
  /** True when the folder has RUN-SETTINGS.md: settings the report header does not record. */
  hasRunSettings: boolean
  missedTargets: string[]
  paths: { baseline: PathSummary; improved: PathSummary }
}

const PATHS = ['baseline', 'improved'] as const
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const at = (v: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), v)
const maybe = (v: unknown): Maybe =>
  isObj(v) && v.status === 'measured' && typeof v.value === 'number' ? { status: 'measured', value: v.value } : { status: isObj(v) && typeof v.status === 'string' ? v.status : 'unmeasured' }
const ratio = (v: unknown): Ratio | null => (isObj(v) && typeof v.num === 'number' && typeof v.den === 'number' ? { num: v.num, den: v.den } : null)
const pair = (v: unknown) => ({ p50: maybe(at(v, 'p50')), p95: maybe(at(v, 'p95')) })

/** Picks the figures the Live tab shows. Returns null for anything that is not a live report. */
export function summarizeLiveReport(name: string, report: unknown, hasRunSettings: boolean): LiveRunSummary | null {
  if (at(report, 'label') !== 'LIVE BENCHMARK') return null
  const meta = at(report, 'meta')
  const paths = {} as LiveRunSummary['paths']
  for (const p of PATHS) {
    const r = at(report, 'results', 'paths', p)
    const taskSuccess = ratio(at(r, 'quality', 'taskSuccess'))
    if (!taskSuccess) return null
    paths[p] = {
      taskSuccess,
      directFirstMs: pair(at(r, 'latency', 'direct', 'first')),
      complexCompletionMs: pair(at(r, 'latency', 'complex', 'completion')),
      perSuccessMicros: maybe(at(report, 'spend', 'perSuccessMicros', p)),
    }
  }
  const missed = at(report, 'results', 'missedTargets')
  return {
    name,
    provider: String(at(meta, 'provider') ?? ''),
    model: String(at(meta, 'model') ?? ''),
    start: String(at(meta, 'start') ?? ''),
    scenarios: Number(at(report, 'results', 'paths', 'improved', 'scenarios') ?? 0),
    spendMicros: Number(at(report, 'spend', 'totalMicros') ?? 0),
    infraFailures: Number(at(report, 'infra', 'total') ?? 0),
    hasRunSettings,
    missedTargets: Array.isArray(missed) ? missed.filter((m): m is string => typeof m === 'string') : [],
    paths,
  }
}

/** Reads every committed live report. A folder that is missing, oversized or not a live report is skipped. */
export function readLiveRuns(dir: string): LiveRunSummary[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const runs: LiveRunSummary[] = []
  for (const name of names.sort()) {
    const file = join(dir, name, 'report.json')
    try {
      if (statSync(file).size > MAX_REPORT_BYTES) continue
      let settings = false
      try {
        settings = statSync(join(dir, name, 'RUN-SETTINGS.md')).isFile()
      } catch {
        settings = false
      }
      const run = summarizeLiveReport(name, JSON.parse(readFileSync(file, 'utf8')), settings)
      if (run) runs.push(run)
    } catch {
      continue
    }
  }
  return runs.sort((a, b) => a.start.localeCompare(b.start))
}

/** Serves summaries of the committed live runs. The directory is fixed by the server; the request never reaches the filesystem. */
export function benchmarksLiveRoute(app: FastifyInstance, deps: { dir: string }): void {
  app.get('/api/benchmarks/live', async () => ({ runs: readLiveRuns(deps.dir) }))
}
