import type { Registry } from '../../registry/registry.js'
import type { PlanStep } from '../types.js'

export type Wave = { kind: 'read'; steps: PlanStep[] } | { kind: 'single'; step: PlanStep }

const isRead = (registry: Registry, actionId: string): boolean => {
  const e = registry.get(actionId)
  return !!e && e.summary.effects.length > 0 && e.summary.effects.every((x) => x === 'read')
}

/**
 * Groups ordered steps. A wave is a run of consecutive read-only steps where none depends on
 * another in the same run. Every other step is a barrier and runs alone, in plan order. A read never
 * moves across a write, and writes keep their order, so the result equals the serial loop.
 */
export function planWaves(ordered: readonly PlanStep[], registry: Registry): Wave[] {
  const waves: Wave[] = []
  let run: PlanStep[] = []
  const flush = () => {
    if (run.length) waves.push({ kind: 'read', steps: run })
    run = []
  }
  for (const s of ordered) {
    if (!isRead(registry, s.actionId)) {
      flush()
      waves.push({ kind: 'single', step: s })
      continue
    }
    if (s.dependsOn.some((d) => run.some((r) => r.id === d))) flush()
    run.push(s)
  }
  flush()
  return waves
}

export interface PoolStats {
  maxInFlight: number
}
/** Runs tasks with at most `limit` in flight. Results keep task order. One failure does not cancel the rest. */
export async function runPool<T>(tasks: ReadonlyArray<() => Promise<T>>, limit: number, signal?: AbortSignal, stats?: PoolStats): Promise<Array<PromiseSettledResult<T>>> {
  const results = new Array<PromiseSettledResult<T>>(tasks.length)
  let next = 0
  let inFlight = 0
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const i = next++
      if (signal?.aborted) {
        results[i] = { status: 'rejected', reason: new Error('aborted') }
        continue
      }
      inFlight++
      if (stats) stats.maxInFlight = Math.max(stats.maxInFlight, inFlight)
      try {
        results[i] = { status: 'fulfilled', value: await (tasks[i] as () => Promise<T>)() }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      } finally {
        inFlight--
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, worker))
  return results
}
