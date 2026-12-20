import type { Plan, PlanStep } from '../types.js'
import type { Catalog } from './catalogCache.js'

/**
 * May a step use an action that the prompt showed only as a stub, without a correction round?
 * Fail closed: true only when the action is read-only and every required argument the stub lists is given.
 * A stub hides optional arguments and `returns`. `validatePlan` still checks argument types, unknown arguments
 * and reference paths against the registry for every tier, and any issue it finds earns the correction round.
 */
export function stubIsSafe(step: PlanStep, catalog: Catalog): boolean {
  const entry = catalog.entries.get(step.actionId)
  if (!entry || !entry.readOnly) return false
  if (entry.required.some((name) => !(name in step.args) || step.args[name] === undefined)) return false
  return true
}

/** Distinct stub action ids in the plan that need the full schema before they may be used. */
export function unsafeStubs(plan: Plan, stubIds: readonly string[], catalog: Catalog): string[] {
  const out = new Set<string>()
  for (const s of plan.steps ?? []) if (stubIds.includes(s.actionId) && !stubIsSafe(s, catalog)) out.add(s.actionId)
  return [...out]
}
