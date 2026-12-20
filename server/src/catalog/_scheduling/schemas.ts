import { z } from 'zod'
import {
  type Calendar, CALENDAR_STATUSES, CALENDAR_VISIBILITIES, SCHED_LIMITS, type SchedEvent, EVENT_STATUSES, ATTENDANCE_STATES, ATTENDEE_ROLES,
} from '../../domain/scheduling.js'
import { APPOINTMENT_STATUSES, type Appointment } from '../../domain/types.js'
import { expectedVersion, id, isoInstant } from '../_shared/core.js'

export { expectedVersion, id, isoInstant }
export const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD').refine((s) => { const t = Date.parse(`${s}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s }, 'must be a real calendar date')
export const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM (24 hour)')
export const text = (max: number) => z.string().trim().max(max)
export const title = z.string().trim().min(1).max(SCHED_LIMITS.title)
export const timezone = z.string().trim().min(1).max(64)

export const calendarSummary = z.object({
  id: z.string(), version: z.number().int(), name: z.string(), description: z.string(), timezone: z.string(), hostUserId: z.string(),
  durationMinutes: z.number().int(), bufferBeforeMinutes: z.number().int(), bufferAfterMinutes: z.number().int(),
  minNoticeMinutes: z.number().int(), maxHorizonDays: z.number().int(),
  visibility: z.enum(CALENDAR_VISIBILITIES), status: z.enum(CALENDAR_STATUSES),
})
export const toCalendar = (c: Calendar): z.infer<typeof calendarSummary> => ({
  id: c.id, version: c.version, name: c.name, description: c.description, timezone: c.timezone, hostUserId: c.hostUserId,
  durationMinutes: c.durationMinutes, bufferBeforeMinutes: c.bufferBeforeMinutes, bufferAfterMinutes: c.bufferAfterMinutes,
  minNoticeMinutes: c.minNoticeMinutes, maxHorizonDays: c.maxHorizonDays, visibility: c.visibility, status: c.status,
})

export const apptSummary = z.object({
  id: z.string(), version: z.number().int(), calendarId: z.string().nullable(), contactId: z.string(), leadId: z.string().nullable(), hostUserId: z.string(),
  status: z.enum(APPOINTMENT_STATUSES), startsAt: z.string(), endsAt: z.string(), title: z.string(), location: z.string(), notes: z.string(),
  cancelledReason: z.string().nullable(), completedAt: z.string().nullable(),
})
export const toAppt = (a: Appointment): z.infer<typeof apptSummary> => ({
  id: a.id, version: a.version, calendarId: a.calendarId, contactId: a.contactId, leadId: a.leadId, hostUserId: a.repId, status: a.status,
  startsAt: a.startsAt, endsAt: a.endsAt, title: a.title, location: a.location, notes: a.notes, cancelledReason: a.cancelledReason, completedAt: a.completedAt,
})
export const attendeeOut = z.object({ id: z.string(), version: z.number().int(), appointmentId: z.string(), contactId: z.string(), role: z.enum(ATTENDEE_ROLES), attendance: z.enum(ATTENDANCE_STATES) })

export const slot = z.object({ startsAt: z.string(), endsAt: z.string() })

export const eventSummary = z.object({
  id: z.string(), version: z.number().int(), title: z.string(), description: z.string(), startsAt: z.string(), endsAt: z.string(), location: z.string(),
  capacity: z.number().int(), status: z.enum(EVENT_STATUSES), organizerUserId: z.string(),
})
export const toEvent = (e: SchedEvent): z.infer<typeof eventSummary> => ({
  id: e.id, version: e.version, title: e.title, description: e.description, startsAt: e.startsAt, endsAt: e.endsAt, location: e.location,
  capacity: e.capacity, status: e.status, organizerUserId: e.organizerUserId,
})
