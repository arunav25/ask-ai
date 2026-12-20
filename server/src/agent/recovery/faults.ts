import type { ExecutionContext } from '../../registry/types.js'

/**
 * Test-only fault injection for handler dispatch. Nothing in production code builds one: only test helpers and
 * server/src/e2e/main.ts (which refuses production) pass a plan into `buildApp`.
 */
export type FaultEffect =
  | { kind: 'fail_transient' }
  | { kind: 'fail_definite'; reason?: string }
  /** Never settles. The retry policy timeout fires. */
  | { kind: 'timeout' }
  /** The handler commits, then the caller sees a generic handler error. */
  | { kind: 'commit_then_fail' }
  /** Runs before the handler, for example to bump a record version. */
  | { kind: 'before'; run: (ctx: ExecutionContext, input: unknown) => void }

export interface FaultRule {
  actionId?: string
  /** 1-based index among dispatches of the matching action. */
  callIndex?: number | number[]
  /** Matches when this string appears in the JSON of the input. */
  targetId?: string
  /** Stop firing after this many hits. */
  times?: number
  effect: FaultEffect
}
export interface FaultPlan {
  /** Called once per dispatch. Returns the effect to apply, if any. */
  match(actionId: string, input: unknown): FaultEffect | undefined
  readonly dispatchCount: ReadonlyMap<string, number>
  readonly hits: number
}

export function createFaultPlan(rules: FaultRule[]): FaultPlan {
  const counts = new Map<string, number>()
  const fired = new Map<FaultRule, number>()
  let hits = 0
  return {
    dispatchCount: counts,
    get hits() {
      return hits
    },
    match(actionId, input) {
      const n = (counts.get(actionId) ?? 0) + 1
      counts.set(actionId, n)
      for (const r of rules) {
        if (r.actionId && r.actionId !== actionId) continue
        if (r.callIndex !== undefined && ![r.callIndex].flat().includes(n)) continue
        if (r.targetId && !JSON.stringify(input ?? null).includes(r.targetId)) continue
        const f = fired.get(r) ?? 0
        if (r.times !== undefined && f >= r.times) continue
        fired.set(r, f + 1)
        hits++
        return r.effect
      }
      return undefined
    },
  }
}
