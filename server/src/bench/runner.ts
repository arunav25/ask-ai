import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ALL_FLAGS, BASELINE_FLAGS, type ImprovedFlags } from '../agent/improved/flags.js'
import { evalRegistry } from '../eval/harness.js'
import { type ScenarioResult, runScenario } from '../eval/runner.js'
import { type Scenario } from '../eval/schema.js'
import { normalizeTrace } from '../eval/trace.js'
import { addUsage, emptyUsage, type Pricing } from '../llm/cost.js'
import { requestCost } from './cost.js'
import { turnTiming } from './firstUseful.js'
import { groupOf } from './metrics.js'
import { BENCH_LABEL, type BenchStatus, type BenchTrace, type PathName } from './types.js'

export const PATH_ENV: Record<PathName, Record<string, string>> = {
  baseline: { ASK_AI_IMPROVED: 'false' },
  improved: { ASK_AI_IMPROVED: 'true' },
}
export const PATH_FLAGS: Record<PathName, Readonly<ImprovedFlags>> = { baseline: BASELINE_FLAGS, improved: ALL_FLAGS }

export interface BenchOptions {
  paths: PathName[]
  reps: number
  timeoutMs: number
  outDir: string
  pricing: Pricing
  revision: number
  /** Tests only. Runs before each turn, so a slow turn can hit the timeout. */
  beforeTurn?: (s: Scenario, turn: number) => Promise<void>
}

export const traceFile = (outDir: string, path: PathName, id: string, rep: number): string => join(outDir, 'traces', path, rep === 1 ? `${id}.json` : `${id}.rep${rep}.json`)

const round = (n: number): number => Math.round(n * 10) / 10

/** Builds the benchmark trace of one run. Timing comes from the run wrapper and the agent trace views, never from a model. */
export function toBenchTrace(s: Scenario, r: ScenarioResult, path: PathName, rep: number, o: Pick<BenchOptions, 'timeoutMs' | 'pricing'>): BenchTrace {
  const timedOut = r.status === 'error' && /^timeout after/.test(r.errorReason ?? '')
  const views = r.views ?? []
  const turnMs = r.wall?.turnMs ?? []
  const confirmMs = r.wall?.confirmMs ?? []
  const turns = s.turns.map((_, i) => {
    const missing = turnMs[i] === undefined
    return turnTiming(views[i], missing ? o.timeoutMs : turnMs[i]!, confirmMs[i] ?? 0, timedOut && missing)
  })
  let usage = emptyUsage
  let retries = 0
  for (const v of views) {
    usage = addUsage(usage, v.planner.tokens ?? emptyUsage)
    retries += v.planner.repairs + v.steps.reduce((n, st) => n + Math.max(0, (st.attempts ?? 1) - 1), 0)
  }
  const completion = turns.reduce((n, t) => n + t.completionMs, 0)
  const status: BenchStatus = timedOut ? 'timeout' : r.status
  const failed = r.assertions.filter((a) => !a.ok)
  return {
    label: BENCH_LABEL,
    provider: 'mock',
    path,
    rep,
    scenarioId: s.id,
    group: groupOf(s),
    caseType: s.caseType,
    requests: s.turns.length,
    flags: PATH_FLAGS[path],
    eval: r.trace,
    timing: {
      turns: turns.map((t) => ({ ...t, firstUsefulMs: t.firstUsefulMs === null ? null : round(t.firstUsefulMs), completionMs: round(t.completionMs), confirmWaitMs: round(t.confirmWaitMs) })),
      workflowMs: round(completion + turns.reduce((n, t) => n + t.confirmWaitMs, 0)),
      firstUsefulMs: turns[0]?.firstUsefulMs == null ? null : round(turns[0].firstUsefulMs),
      completionMs: round(completion),
      timedOut,
    },
    usage: { status: 'mock-derived', calls: views.reduce((n, v) => n + v.planner.calls, 0), retries, input: usage.input, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, output: usage.output },
    costMicros: requestCost(usage, o.pricing),
    status,
    scores: r.scores,
    ...(status === 'pass' ? {} : { failureReason: r.errorReason ?? failed.map((a) => `${a.category}:${a.id}`).join(', ') }),
  }
}

/** Replays the same scenarios, in the same order, on each path. Each run is a fresh app and data dir (cold). */
export async function runBench(list: Scenario[], o: BenchOptions): Promise<BenchTrace[]> {
  const registry = await evalRegistry()
  const out: BenchTrace[] = []
  for (const path of o.paths) {
    for (let rep = 1; rep <= o.reps; rep++) {
      for (const s of list) {
        const r = await runScenario(s, { revision: o.revision, timeoutMs: o.timeoutMs, env: PATH_ENV[path], beforeTurn: o.beforeTurn }, registry)
        const t = toBenchTrace(s, r, path, rep, o)
        const file = traceFile(o.outDir, path, s.id, rep)
        mkdirSync(join(file, '..'), { recursive: true })
        writeFileSync(file, `${JSON.stringify({ ...t, eval: normalizeTrace(t.eval) })}\n`)
        out.push(t)
      }
    }
  }
  return out
}
