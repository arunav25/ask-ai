import { POLICY } from '../domain/policy.js'
import { DEFAULT_WORKSPACE } from '../registry/context.js'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { createQueries } from '../storage/queries.js'
import type { ScopeGuard } from './planFrame.js'

const lit = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/**
 * Enforces rep eligibility in code, whatever owner the model wrote. An owner must be an active, available rep.
 * A lead assignment (M03.A05) also counts against the rep's open-task limit, including assignments made earlier in
 * the same run. A task owner (M06.A01) must be eligible, since it follows the lead's owner.
 */
export function ownerGuard(db: Db, clock: Clock, workspaceId: string = DEFAULT_WORKSPACE.id): ScopeGuard {
  let reps: Map<string, number> | undefined
  const assigned = new Map<string, number>()
  const load = (): Map<string, number> => {
    if (!reps) reps = new Map(createQueries(db, workspaceId).eligibleReps(null, clock.now()).filter((c) => c.active && !c.unavailable).map((c) => [c.userId, c.openTasks]))
    return reps
  }
  return (actionId, args) => {
    if (actionId !== 'M03.A05' && actionId !== 'M06.A01') return undefined
    const owner = lit(args.ownerId)
    if (owner === undefined) return undefined
    const open = load().get(owner)
    if (open === undefined) return 'This user is not an eligible rep (inactive, unavailable or not a rep), so nothing was assigned.'
    // A task follows its lead's owner: an owner who is at the limit and got no lead in this run cannot own a new task.
    if (actionId === 'M06.A01') return open >= POLICY.overloadThreshold && !assigned.has(owner) ? 'This rep is at the open-task limit, so no task was created for them.' : undefined
    const now = open + (assigned.get(owner) ?? 0)
    if (now >= POLICY.overloadThreshold) return 'This rep is at the open-task limit, so the lead stays unassigned.'
    assigned.set(owner, (assigned.get(owner) ?? 0) + 1)
    return undefined
  }
}

/** Runs each guard in order. The first reason wins. */
export const chainGuards =
  (...guards: Array<ScopeGuard | undefined>): ScopeGuard | undefined => {
    const gs = guards.filter((g): g is ScopeGuard => g !== undefined)
    if (gs.length === 0) return undefined
    return (a, args) => {
      for (const g of gs) {
        const why = g(a, args)
        if (why) return why
      }
      return undefined
    }
  }
