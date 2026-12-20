import { type RepCandidate, pickRep } from './policy.js'

export interface AssignableLead {
  id: string
  version: number
}
export interface Assignment {
  leadId: string
  leadVersion: number
  ownerId: string
}
export interface Unassigned {
  leadId: string
  reason: 'no_eligible_rep' | 'rep_overloaded'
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
