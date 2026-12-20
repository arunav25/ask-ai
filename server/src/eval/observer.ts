import { type FaultEffect, type FaultPlan, type FaultRule, createFaultPlan } from '../agent/recovery/faults.js'
import type { Invocation } from './matcher.js'

export interface Observer {
  plan: FaultPlan
  invocations(): Invocation[]
  setTurn(n: number): void
}

/**
 * Records every handler dispatch with its real arguments, using the existing fault hook.
 * A retry of the same action with the same arguments counts as one logical invocation with more attempts.
 */
export function createObserver(rules: FaultRule[]): Observer {
  const inner = createFaultPlan(rules)
  const seen: Invocation[] = []
  let turn = 0
  const plan: FaultPlan = {
    get dispatchCount() {
      return inner.dispatchCount
    },
    get hits() {
      return inner.hits
    },
    match(actionId, input): FaultEffect | undefined {
      const effect = inner.match(actionId, input)
      const last = seen[seen.length - 1]
      if (last && last.turn === turn && last.actionId === actionId && JSON.stringify(last.args) === JSON.stringify(input)) {
        last.attempts++
      } else {
        seen.push({ seq: seen.length + 1, actionId, args: input, attempts: 1, turn })
      }
      if (effect) seen[seen.length - 1]!.injected = effect.kind
      return effect
    },
  }
  return { plan, invocations: () => seen, setTurn: (n) => void (turn = n) }
}
