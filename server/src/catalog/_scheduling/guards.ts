import { z } from 'zod'
import { INTAKE_FIELD_TYPES, type IntakeField, SCHED_LIMITS } from '../../domain/scheduling.js'
import type { Appointment, AppointmentStatus } from '../../domain/types.js'
import type { ExecutionContext } from '../../registry/index.js'
import { assertTransition, fail, newId, repos } from '../_shared/core.js'
import { checkNoticeAndHorizon, findConflicts, loadSlotInputs } from './slots.js'

const MIN = 60_000

export function assertApptTransition(current: AppointmentStatus, next: 'cancelled' | 'completed'): void {
  assertTransition('appointment', current, ['booked'], next === 'cancelled' ? 'cancel it' : 'complete it')
}

/** http and https only, no credentials, no control characters. */
export function safeHttpUrl(s: string): boolean {
  if (s.length > 500 || /\s/.test(s) || [...s].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return false
  try {
    const u = new URL(s)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.username === '' && u.password === '' && u.hostname !== ''
  } catch {
    return false
  }
}

export const intakeFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores, starting with a letter.'),
  label: z.string().trim().min(1).max(80),
  type: z.enum(INTAKE_FIELD_TYPES),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(60)).min(1).max(25).optional(),
}).strict()

/** Semantic checks that need more than one field. Returns the field errors, empty when valid. */
export function intakeFieldErrors(fields: readonly IntakeField[]): Array<{ key: string; code: string; message: string }> {
  const errs: Array<{ key: string; code: string; message: string }> = []
  const seen = new Set<string>()
  fields.forEach((f, n) => {
    if (seen.has(f.key)) errs.push({ key: `fields.${n}.key`, code: 'duplicate', message: `Duplicate key ${f.key}.` })
    seen.add(f.key)
    if (f.type === 'select' && !f.options?.length) errs.push({ key: `fields.${n}.options`, code: 'required', message: 'Select fields need options.' })
    if (f.type !== 'select' && f.options) errs.push({ key: `fields.${n}.options`, code: 'not_allowed', message: 'Only select fields take options.' })
  })
  return errs
}

export interface BookInput {
  calendarId: string
  contactId: string
  startsAt: string
  endsAt?: string
  leadId?: string | null
  hostUserId?: string
  title?: string
  location?: string
  notes?: string
  attendeeContactIds?: string[]
}

/** Shared insert path for M21.A01. Call inside a transaction. */
export function bookAppointment(ctx: ExecutionContext, i: BookInput): Appointment {
  const r = repos(ctx)
  const cal = r.calendars.get(i.calendarId) ?? fail('not_found', 'calendar not found.', { entity: 'calendar', id: i.calendarId })
  if (cal.status !== 'active') fail('invalid_state', 'The calendar is archived.', { entity: 'calendar', id: cal.id })
  const contact = r.contacts.get(i.contactId) ?? fail('not_found', 'contact not found.', { entity: 'contact', id: i.contactId })
  if (contact.archived) fail('invalid_state', 'The contact is archived.', { entity: 'contact', id: contact.id })
  if (i.leadId && !r.leads.get(i.leadId)) fail('not_found', 'lead not found.', { entity: 'lead', id: i.leadId })
  const hostId = i.hostUserId ?? cal.hostUserId
  const host = r.users.get(hostId) ?? fail('invalid_reference', 'The host user does not exist.', { entity: 'user', id: hostId })
  if (!host.active) fail('invalid_reference', 'The host user is inactive.', { entity: 'user', id: hostId })
  const guests = [...new Set(i.attendeeContactIds ?? [])].filter((c) => c !== contact.id)
  if (guests.length + 1 > SCHED_LIMITS.maxAttendees) fail('limit_exceeded', 'Too many attendees.', { limit: SCHED_LIMITS.maxAttendees })
  for (const g of guests) {
    const gc = r.contacts.get(g) ?? fail('not_found', 'contact not found.', { entity: 'contact', id: g })
    if (gc.archived) fail('invalid_state', 'An attendee contact is archived.', { entity: 'contact', id: g })
  }
  const start = new Date(i.startsAt)
  const end = new Date(i.endsAt ?? start.getTime() + cal.durationMinutes * MIN)
  const inputs = loadSlotInputs(ctx, cal.id, start, end, hostId)
  checkNoticeAndHorizon(cal, start, ctx.clock.now())
  const range = { startsAt: start.toISOString(), endsAt: end.toISOString() }
  const c = findConflicts(inputs, range)
  if (c.blocks.length || c.outsideHours) {
    fail('validation_failed', 'The time is outside the calendar availability.', { fieldErrors: [{ key: 'startsAt', code: c.blocks.length ? 'blocked' : 'outside_hours', message: 'The time is not available on this calendar.' }] })
  }
  if (c.appointments.length) fail('conflict', 'The host already has an appointment at this time.', { conflictingAppointmentIds: c.appointments.map((a) => a.id) })
  const appt = r.appointments.insert({
    id: newId('appt'), contactId: contact.id, leadId: i.leadId ?? null, repId: hostId, status: 'booked',
    startsAt: range.startsAt, endsAt: range.endsAt, calendarId: cal.id, title: i.title ?? '', location: i.location ?? '', notes: i.notes ?? '',
  })
  r.appointmentAttendees.insert({ appointmentId: appt.id, contactId: contact.id, role: 'guest', attendance: 'invited' })
  for (const g of guests) r.appointmentAttendees.insert({ appointmentId: appt.id, contactId: g, role: 'guest', attendance: 'invited' })
  return appt
}

