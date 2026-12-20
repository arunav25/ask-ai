import { POLICY, type RepCandidate, type UnassignedReason, pickRep } from './policy.js'

export interface AssignableLead {
  id: string
  version: number
  /** Current owner. A fan-out leaves an owned lead alone, so a repeated request changes nothing. */
  ownerId?: string | null
}
export interface Assignment {
  leadId: string
  leadVersion: number
  ownerId: string
}
export interface Unassigned {
  leadId: string
  reason: UnassignedReason
  /** Why a check stopped it. No personal data. */
  detail?: string
}
/** A member row of the team workload read (M49.A09). */
export interface RepMember {
  userId: string
  userActive: boolean
  memberActive: boolean
  availableToday: boolean
  onTimeOff: boolean
  openTasks: number
}

/**
 * Gives each lead, in the order given, to the least loaded eligible rep. Counts assignments made in this run.
 * A lead stays unassigned when nobody is eligible. `rep_overloaded` means reps exist but all are at the limit.
 */
export function assignLeads(leads: readonly AssignableLead[], reps: readonly RepCandidate[]): { assignments: Assignment[]; unassigned: Unassigned[] } {
  const run = new Map<string, number>()
  const assignments: Assignment[] = []
  const unassigned: Unassigned[] = []
  const anyAvailable = reps.some((r) => r.active && !r.unavailable)
  for (const l of leads) {
    const owner = pickRep([...reps], run)
    if (owner === null) unassigned.push({ leadId: l.id, reason: anyAvailable ? 'rep_overloaded' : 'no_eligible_rep' })
    else {
      run.set(owner, (run.get(owner) ?? 0) + 1)
      assignments.push({ leadId: l.id, leadVersion: l.version, ownerId: owner })
    }
  }
  return { assignments, unassigned }
}

export const repCandidatesOf = (members: readonly RepMember[]): RepCandidate[] =>
  members.map((m) => ({ userId: m.userId, active: m.userActive && m.memberActive, unavailable: !m.availableToday || m.onTimeOff, openTasks: m.openTasks }))

export interface ExpandResult {
  assignments: Assignment[]
  /** Every audience lead that is not in `assignments`, once. */
  unassigned: Unassigned[]
  /** Leads of the audience that the search did not return (its page was smaller than the total). They are over the cap. */
  notRead: number
}

/**
 * The J4 assignment, in code. Excluded and already owned leads are dropped, the first `cap` of the rest are assigned by `assignLeads`
 * and the others are over the cap. A planner never supplies an owner: only the audience and the reps are read.
 */
export function expandAssignment(i: {
  audience: readonly AssignableLead[]
  audienceTotal: number
  reps: readonly RepCandidate[]
  exclusions: ReadonlySet<string>
  cap?: number
}): ExpandResult {
  const cap = i.cap ?? POLICY.maxFanOutLeads
  const unassigned: Unassigned[] = []
  const kept: AssignableLead[] = []
  for (const l of i.audience) {
    if (i.exclusions.has(l.id)) unassigned.push({ leadId: l.id, reason: 'skipped_by_guard', detail: 'You excluded this lead earlier.' })
    else if (l.ownerId) unassigned.push({ leadId: l.id, reason: 'skipped_by_guard', detail: 'The lead already has an owner.' })
    else kept.push(l)
  }
  const first = kept.slice(0, cap)
  for (const l of kept.slice(cap)) unassigned.push({ leadId: l.id, reason: 'over_cap' })
  const res = assignLeads(first, i.reps)
  unassigned.push(...res.unassigned)
  return { assignments: res.assignments, unassigned, notRead: Math.max(0, i.audienceTotal - i.audience.length) }
}
