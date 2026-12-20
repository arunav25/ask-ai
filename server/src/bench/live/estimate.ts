import { evalRegistry } from '../../eval/harness.js'
import { runScenario } from '../../eval/runner.js'
import type { Scenario } from '../../eval/schema.js'
import { PATH_ENV } from '../runner.js'
import type { PathName } from '../types.js'

export interface CallEstimate {
  scenarios: number
  paths: PathName[]
  reps: number
  /** Planner calls the mock run makes. Retries and repairs add more live. */
  calls: number
  perPath: Partial<Record<PathName, number>>
}

/** Runs the selection once on the offline mock to count model calls. It makes no provider call. */
export async function estimateCalls(list: Scenario[], paths: PathName[], reps: number, revision: number): Promise<CallEstimate> {
  const registry = await evalRegistry()
  const perPath: Partial<Record<PathName, number>> = {}
  for (const p of paths) {
    let n = 0
    for (const s of list) {
      const r = await runScenario(s, { revision, env: PATH_ENV[p] }, registry)
      n += (r.views ?? []).reduce((a, v) => a + v.planner.calls, 0)
    }
    perPath[p] = n * reps
  }
  return { scenarios: list.length, paths, reps, calls: Object.values(perPath).reduce((a, b) => a + b, 0), perPath }
}

export function describeEstimate(e: CallEstimate, maxRpm?: number): string[] {
  const out = [
    `estimate: ${e.scenarios} scenarios x ${e.paths.length} path(s) x ${e.reps} rep(s) = about ${e.calls} model calls (from the mock run; retries and repairs add more)`,
    `compare with your provider's requests-per-day quota before you start; a daily quota stops the run and --resume continues it`,
  ]
  if (maxRpm) out.push(`at --max-rpm ${maxRpm} the calls take at least ${Math.ceil(e.calls / maxRpm)} minute(s)`)
  return out
}
