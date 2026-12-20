import type { TicketPriority, TicketStatus } from './types.js'

/** Allowed ticket status moves. A closed ticket is final. */
export const TICKET_TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['pending', 'in_progress', 'resolved'],
  pending: ['open', 'in_progress', 'resolved'],
  in_progress: ['pending', 'resolved'],
  resolved: ['closed', 'open'],
  closed: [],
}

/** Documented defaults. The PRD gives no SLA targets. */
export const SLA_POLICY: Record<TicketPriority, { firstResponseHours: number; resolutionHours: number }> = {
  urgent: { firstResponseHours: 1, resolutionHours: 4 },
  high: { firstResponseHours: 4, resolutionHours: 24 },
  normal: { firstResponseHours: 8, resolutionHours: 72 },
  low: { firstResponseHours: 24, resolutionHours: 168 },
}
export const AT_RISK_FRACTION = 0.75

export type SlaState = 'on_track' | 'at_risk' | 'breached' | 'met'
export interface SlaClock {
  dueAt: string
  state: SlaState
}
export interface SlaResult {
  firstResponse: SlaClock
  resolution: SlaClock
  overall: SlaState
}

const HOUR = 3_600_000

function clock(createdMs: number, windowH: number, doneAt: string | null, now: Date): SlaClock {
  const windowMs = windowH * HOUR
  const dueAt = new Date(createdMs + windowMs).toISOString()
  if (doneAt !== null) {
    return { dueAt, state: Date.parse(doneAt) - createdMs <= windowMs ? 'met' : 'breached' }
  }
  const elapsed = now.getTime() - createdMs
  if (elapsed >= windowMs) return { dueAt, state: 'breached' }
  if (elapsed >= AT_RISK_FRACTION * windowMs) return { dueAt, state: 'at_risk' }
  return { dueAt, state: 'on_track' }
}

const RANK: Record<SlaState, number> = { met: 0, on_track: 1, at_risk: 2, breached: 3 }

/**
 * Elapsed >= window is breached, elapsed >= 0.75 x window is at risk.
 * A clock that was stopped in time is met. Resolved or closed tickets stop the resolution clock.
 */
export function slaStatus(
  t: { priority: TicketPriority; status: TicketStatus; createdAt: string; firstResponseAt: string | null; resolvedAt: string | null },
  now: Date,
): SlaResult {
  const p = SLA_POLICY[t.priority]
  const created = Date.parse(t.createdAt)
  const finished = t.status === 'resolved' || t.status === 'closed'
  const resolvedAt = finished ? (t.resolvedAt ?? t.createdAt) : null
  const firstDone = t.firstResponseAt ?? (finished ? resolvedAt : null)
  const firstResponse = clock(created, p.firstResponseHours, firstDone, now)
  const resolution = clock(created, p.resolutionHours, resolvedAt, now)
  const overall = RANK[firstResponse.state] >= RANK[resolution.state] ? firstResponse.state : resolution.state
  return { firstResponse, resolution, overall }
}
