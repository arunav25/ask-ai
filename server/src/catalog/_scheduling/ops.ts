import type { Calendar } from '../../domain/scheduling.js'
import type { ExecutionContext } from '../../registry/index.js'
import { checkVersion, fail, mapStorageErrors, must, nowIso, repos } from '../_shared/core.js'

export type CalendarPatch = Partial<Omit<Calendar, 'id' | 'workspaceId' | 'version' | 'createdAt' | 'updatedAt'>>

export function futureBookedCount(ctx: ExecutionContext, calendarId: string): number {
  return ctx.storage.get<{ n: number }>("SELECT COUNT(*) AS n FROM appointments WHERE workspace_id = ? AND calendar_id = ? AND status = 'booked' AND starts_at >= ?", ctx.workspace.id, calendarId, nowIso(ctx))?.n ?? 0
}

export function assertActiveCalendar(cal: Calendar, attempted: string): void {
  if (cal.status !== 'active') fail('invalid_state', `The calendar is archived; cannot ${attempted}.`, { entity: 'calendar', id: cal.id, current: cal.status })
}

/** Version-checked edit of an active calendar. Runs in one transaction. */
export function editCalendar(ctx: ExecutionContext, calendarId: string, expectedVersion: number, attempted: string, patch: (cal: Calendar) => CalendarPatch): Calendar {
  return mapStorageErrors(() =>
    repos(ctx).transaction(() => {
      const r = repos(ctx)
      const cal = must(r.calendars, calendarId, 'calendar')
      assertActiveCalendar(cal, attempted)
      checkVersion(cal, expectedVersion, 'calendar')
      return r.calendars.update(cal.id, expectedVersion, patch(cal))
    }),
  )
}

export interface EventCounts { registered: number; checkedIn: number; waitlisted: number; seatsLeft: number }
export function eventCounts(ctx: ExecutionContext, eventId: string, capacity: number): EventCounts {
  const rows = ctx.storage.all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM event_registrations WHERE workspace_id = ? AND event_id = ? GROUP BY status', ctx.workspace.id, eventId)
  const n = (s: string): number => rows.find((r) => r.status === s)?.n ?? 0
  const registered = n('registered')
  const checkedIn = n('checked_in')
  return { registered, checkedIn, waitlisted: n('waitlisted'), seatsLeft: Math.max(0, capacity - registered - checkedIn) }
}
