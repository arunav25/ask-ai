import type { ScenarioResult } from '../../eval/runner.js'
import type { Scenario } from '../../eval/schema.js'
import { toBenchTrace } from '../runner.js'
import { type BenchProvider, type BenchTrace, type InfraKind, LIVE_LABEL, type PathName } from '../types.js'
import type { Pricing } from '../../llm/cost.js'

const round = (n: number): number => Math.round(n * 10) / 10

/**
 * The benchmark trace of one live run. Wall time includes model time. Time spent waiting for --max-rpm or a run-wide
 * pause is taken out of the timings and recorded as queueWaitMs. Usage and cost come from the ledger, not from estimates.
 */
export function toLiveTrace(
  s: Scenario,
  r: ScenarioResult,
  path: PathName,
  rep: number,
  o: { timeoutMs: number; pricing: Pricing; provider: BenchProvider; model: string; queueWaitMs: number[]; infraKind: InfraKind | null },
): BenchTrace {
  const q = (i: number): number => o.queueWaitMs[i] ?? 0
  const wall = r.wall ? { ...r.wall, turnMs: r.wall.turnMs.map((ms, i) => Math.max(0, ms - q(i))) } : r.wall
  const base = toBenchTrace(s, { ...r, wall }, path, rep, o)
  const turns = base.timing.turns.map((t, i) => ({ ...t, firstUsefulMs: t.firstUsefulMs === null ? null : round(Math.max(0, t.firstUsefulMs - q(i))) }))
  const llm = r.llm
  const queueTotal = o.queueWaitMs.reduce((n, x) => n + (x ?? 0), 0)
  return {
    ...base,
    label: LIVE_LABEL,
    provider: o.provider,
    timing: { ...base.timing, turns, firstUsefulMs: turns[0]?.firstUsefulMs ?? null },
    usage: llm ? { ...base.usage, status: 'measured', calls: llm.calls, input: llm.usage.input, cacheRead: llm.usage.cacheRead, cacheWrite: llm.usage.cacheWrite, output: llm.usage.output } : base.usage,
    costMicros: llm ? llm.costMicros : base.costMicros,
    ...(o.infraKind ? { status: 'infra' as const, infraKind: o.infraKind, failureReason: `${o.infraKind}: ${(llm?.failedCodes ?? []).join(', ') || r.errorReason || 'provider unavailable'}` } : {}),
    live: { model: o.model, queueWaitMs: round(queueTotal), llmCalls: llm?.calls ?? 0, failedRequests: llm?.failedCodes.length ?? 0 },
  }
}
