import { z } from 'zod'
import { SCHED_LIMITS } from '../domain/scheduling.js'
import { parseDate, startOfLocalDay } from '../domain/policy.js'
import { APPOINTMENT_STATUSES, type Appointment } from '../domain/types.js'
import { toRowCamel } from '../storage/rowMap.js'
import { defineAction, defineModule } from '../registry/index.js'
import { checkVersion, fail, id, mapStorageErrors, must, nowIso, pageInput, repos } from './_shared/core.js'
import { assertApptTransition, bookAppointment } from './_scheduling/guards.js'
import { apptSummary, attendeeOut, expectedVersion, isoInstant, localDate, text, toAppt } from './_scheduling/schemas.js'
import { checkNoticeAndHorizon, findConflicts, loadSlotInputs } from './_scheduling/slots.js'
import type { ExecutionContext } from '../registry/index.js'

const M = 'M21'
const apptId = { appointmentId: id }
const bad = (key: string, message: string, code = 'invalid'): never => fail('validation_failed', message, { fieldErrors: [{ key, code, message }] })

const attendeeView = (a: { id: string; version: number; appointmentId: string; contactId: string; role: 'host' | 'guest'; attendance: 'invited' | 'attended' | 'no_show' }) =>
  ({ id: a.id, version: a.version, appointmentId: a.appointmentId, contactId: a.contactId, role: a.role, attendance: a.attendance })
const attendeeCount = (ctx: ExecutionContext, appointmentId: string): number => repos(ctx).appointmentAttendees.count({ appointmentId })

/** Re-checks hours, notice, horizon and host conflicts for a new range of an existing appointment. */
function assertRangeFree(ctx: ExecutionContext, a: Appointment, hostId: string, startsAt: string, endsAt: string, opts: { hours: boolean }): void {
  if (!a.calendarId) fail('invalid_state', 'The appointment is not linked to a calendar.', { entity: 'appointment', id: a.id })
  const r = repos(ctx)
  const cal = must(r.calendars, a.calendarId, 'calendar')
  const inputs = loadSlotInputs(ctx, cal.id, new Date(startsAt), new Date(endsAt), hostId)
  if (opts.hours) {
    checkNoticeAndHorizon(cal, new Date(startsAt), ctx.clock.now())
    const c = findConflicts(inputs, { startsAt, endsAt }, a.id)
    if (c.blocks.length || c.outsideHours) bad('startsAt', 'The time is not available on this calendar.', c.blocks.length ? 'blocked' : 'outside_hours')
    if (c.appointments.length) fail('conflict', 'The host already has an appointment at this time.', { conflictingAppointmentIds: c.appointments.map((x) => x.id) })
  } else {
    const c = findConflicts(inputs, { startsAt, endsAt }, a.id)
    if (c.appointments.length) fail('conflict', 'The new host already has an appointment at this time.', { conflictingAppointmentIds: c.appointments.map((x) => x.id) })
  }
}

const searchInput = z.object({
  status: z.enum(APPOINTMENT_STATUSES).optional(), hostUserId: id.optional(), calendarId: id.optional(), contactId: id.optional(), leadId: id.optional(),
  leadIds: z.array(id).min(1).max(SCHED_LIMITS.searchIds).optional(), contactIds: z.array(id).min(1).max(SCHED_LIMITS.searchIds).optional(),
  activeOnly: z.boolean().optional(), from: localDate.optional(), to: localDate.optional(), mode: z.enum(['records', 'ids']).default('records'), ...pageInput,
}).strict()
const searchOut = z.object({
  items: z.array(apptSummary), total: z.number().int(), limit: z.number().int(), offset: z.number().int(),
  ids: z.array(z.string()), leadIdsWithActive: z.array(z.string()),
})

export default defineModule({
  id: M,
  name: 'Appointments',
  description: 'Appointments on calendars: booking, search, rescheduling, cancellation, hosts, attendees and outcomes.',
  actions: [
    defineAction({
      id: 'M21.A01', moduleId: M, name: 'Create appointment',
      description: 'Books an appointment for a contact in a free slot of a calendar. Use when: scheduling a call or meeting. Returns: the appointment. Fails on double booking.',
      input: z.object({
        contactId: id, calendarId: id, startsAt: isoInstant, title: text(SCHED_LIMITS.title).optional(), location: text(SCHED_LIMITS.location).optional(),
        notes: text(SCHED_LIMITS.notes).optional(), leadId: id.optional(), hostUserId: id.optional(), attendeeContactIds: z.array(id).max(SCHED_LIMITS.maxAttendees - 1).optional(),
      }).strict(),
      output: apptSummary,
      effects: ['write'],
      verify: { readActionId: 'M21.A02', readInput: (o) => ({ appointmentId: o.id }), compare: ['status', 'startsAt', 'endsAt'] },
      execute: async (i, ctx) => mapStorageErrors(() => repos(ctx).transaction(() => toAppt(bookAppointment(ctx, i)))),
    }),
    defineAction({
      id: 'M21.A02', moduleId: M, name: 'Get appointment details',
      description: 'Gets one appointment with its attendees, calendar name and lead status. Use when: looking at an appointment. Returns: the appointment.',
      input: z.object(apptId).strict(),
      output: apptSummary.extend({
        calendarName: z.string().nullable(), leadStatus: z.string().nullable(),
        attendees: z.array(attendeeOut.extend({ name: z.string() })),
      }),
      effects: ['read'],
      execute: async (i, ctx) => {
        const r = repos(ctx)
        const a = must(r.appointments, i.appointmentId, 'appointment')
        const cal = a.calendarId ? r.calendars.get(a.calendarId) : undefined
        const lead = a.leadId ? r.leads.get(a.leadId) : undefined
        const attendees = r.appointmentAttendees.list({ where: { appointmentId: a.id }, orderBy: 'createdAt' }).map((t) => {
          const c = r.contacts.get(t.contactId)
          return { ...attendeeView(t), name: c ? `${c.firstName} ${c.lastName}` : '' }
        })
        return { ...toAppt(a), calendarName: cal?.name ?? null, leadStatus: lead?.status ?? null, attendees }
      },
    }),
    defineAction({
      id: 'M21.A03', moduleId: M, name: 'Search appointments',
      description: 'Searches appointments by status, host, calendar, contact, lead or local date range. activeOnly keeps booked ones. mode ids lists ids and leads with an active booking. Use when: finding or checking bookings.',
      input: searchInput,
      output: searchOut,
      effects: ['read'],
      execute: async (i, ctx) => {
        if (i.activeOnly && i.status && i.status !== 'booked') bad('status', 'activeOnly cannot be combined with another status.', 'conflict')
        const where = ['workspace_id = ?']
        const params: Array<string | number> = [ctx.workspace.id]
        const add = (sql: string, ...p: Array<string | number>): void => { where.push(sql); params.push(...p) }
        const status = i.activeOnly ? 'booked' : i.status
        if (status) add('status = ?', status)
        if (i.hostUserId) add('rep_id = ?', i.hostUserId)
        if (i.calendarId) add('calendar_id = ?', i.calendarId)
        if (i.contactId) add('contact_id = ?', i.contactId)
        if (i.leadId) add('lead_id = ?', i.leadId)
        if (i.leadIds) add(`lead_id IN (${i.leadIds.map(() => '?').join(',')})`, ...i.leadIds)
        if (i.contactIds) add(`contact_id IN (${i.contactIds.map(() => '?').join(',')})`, ...i.contactIds)
        if (i.from && i.to && i.from >= i.to) bad('to', 'to must be after from.', 'order')
        const tz = repos(ctx).workspace.get().timezone
        if (i.from) add('starts_at >= ?', startOfLocalDay(parseDate(i.from), tz).toISOString())
        if (i.to) add('starts_at < ?', startOfLocalDay(parseDate(i.to), tz).toISOString())
        const w = where.join(' AND ')
        const total = ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM appointments WHERE ${w}`, ...params)?.n ?? 0
        if (i.mode === 'ids') {
          const ids = ctx.storage.all<{ id: string }>(`SELECT id FROM appointments WHERE ${w} ORDER BY starts_at, id LIMIT ? OFFSET ?`, ...params, i.limit, i.offset).map((x) => x.id)
          const leads = ctx.storage.all<{ lead_id: string }>(`SELECT DISTINCT lead_id FROM appointments WHERE ${w} AND status = 'booked' AND lead_id IS NOT NULL ORDER BY lead_id`, ...params).map((x) => x.lead_id)
          return { items: [], total, limit: i.limit, offset: i.offset, ids, leadIdsWithActive: leads }
        }
        const items = ctx.storage.all<Record<string, unknown>>(`SELECT * FROM appointments WHERE ${w} ORDER BY starts_at, id LIMIT ? OFFSET ?`, ...params, i.limit, i.offset).map((x) => toAppt(toRowCamel<Appointment>(x)))
        return { items, total, limit: i.limit, offset: i.offset, ids: [], leadIdsWithActive: [] }
      },
    }),
    defineAction({
      id: 'M21.A04', moduleId: M, name: 'Reschedule appointment',
      description: 'Moves a booked appointment to a new start (same length unless endsAt is given). Use when: changing the time. Returns: the appointment. Fails on conflicts.',
      input: z.object({ ...apptId, expectedVersion, startsAt: isoInstant, endsAt: isoInstant.optional() }).strict(),
      output: apptSummary,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const a = must(r.appointments, i.appointmentId, 'appointment')
            if (a.status !== 'booked') fail('invalid_state', `The appointment is ${a.status}; only a booked appointment can move.`, { entity: 'appointment', id: a.id, current: a.status })
            checkVersion(a, i.expectedVersion, 'appointment')
            const startsAt = new Date(i.startsAt).toISOString()
            const endsAt = i.endsAt ? new Date(i.endsAt).toISOString() : new Date(Date.parse(startsAt) + (Date.parse(a.endsAt) - Date.parse(a.startsAt))).toISOString()
            if (endsAt <= startsAt) bad('endsAt', 'The appointment must end after it starts.', 'order')
            assertRangeFree(ctx, a, a.repId, startsAt, endsAt, { hours: true })
            return toAppt(r.appointments.update(a.id, i.expectedVersion, { startsAt, endsAt }))
          }),
        ),
    }),
    defineAction({
      id: 'M21.A05', moduleId: M, name: 'Cancel appointment',
      description: 'Cancels a booked appointment and records the reason. The slot is free again. Use when: a booking is called off. Returns: the appointment.',
      input: z.object({ ...apptId, expectedVersion, reason: z.string().trim().min(1).max(SCHED_LIMITS.reason) }).strict(),
      output: apptSummary,
      effects: ['destructive'],
      scope: { noun: 'appointments', targets: (a) => [`appointment:${a.appointmentId}`], describe: { readActionId: 'M21.A02', readInput: (appointmentId) => ({ appointmentId }), label: (o) => `${o.title || 'Appointment'} ${o.startsAt} (${o.status})`, matches: (o) => o.status === 'booked' } },
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const a = must(r.appointments, i.appointmentId, 'appointment')
            assertApptTransition(a.status, 'cancelled')
            checkVersion(a, i.expectedVersion, 'appointment')
            return toAppt(r.appointments.update(a.id, i.expectedVersion, { status: 'cancelled', cancelledReason: i.reason }))
          }),
        ),
    }),
    defineAction({
      id: 'M21.A06', moduleId: M, name: 'Assign appointment host',
      description: 'Changes the host of a booked appointment if the new host is free. Use when: handing an appointment to another rep. Returns: the appointment.',
      input: z.object({ ...apptId, expectedVersion, hostUserId: id }).strict(),
      output: apptSummary,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const a = must(r.appointments, i.appointmentId, 'appointment')
            const host = r.users.get(i.hostUserId) ?? fail('invalid_reference', 'The host user does not exist.', { entity: 'user', id: i.hostUserId })
            if (!host.active) fail('invalid_reference', 'The host user is inactive.', { entity: 'user', id: host.id })
            if (a.status !== 'booked') fail('invalid_state', `The appointment is ${a.status}; only a booked appointment can change host.`, { entity: 'appointment', id: a.id, current: a.status })
            checkVersion(a, i.expectedVersion, 'appointment')
            assertRangeFree(ctx, a, host.id, a.startsAt, a.endsAt, { hours: false })
            return toAppt(r.appointments.update(a.id, i.expectedVersion, { repId: host.id }))
          }),
        ),
    }),
    defineAction({
      id: 'M21.A07', moduleId: M, name: 'Add appointment attendee',
      description: 'Adds a contact as a guest of a booked appointment (up to 20). Use when: inviting another person. Returns: the attendee and count.',
      input: z.object({ ...apptId, expectedVersion, contactId: id }).strict(),
      output: z.object({ attendee: attendeeOut, attendeeCount: z.number().int(), appointmentVersion: z.number().int() }),
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const a = must(r.appointments, i.appointmentId, 'appointment')
            const c = must(r.contacts, i.contactId, 'contact')
            if (a.status !== 'booked') fail('invalid_state', `The appointment is ${a.status}; attendees can only join a booked one.`, { entity: 'appointment', id: a.id, current: a.status })
            if (c.archived) fail('invalid_state', 'The contact is archived.', { entity: 'contact', id: c.id })
            checkVersion(a, i.expectedVersion, 'appointment')
            if (r.appointmentAttendees.find({ appointmentId: a.id, contactId: c.id })) fail('conflict', 'The contact already attends this appointment.', { field: 'contactId' })
            if (attendeeCount(ctx, a.id) >= SCHED_LIMITS.maxAttendees) fail('limit_exceeded', 'The appointment has the maximum number of attendees.', { limit: SCHED_LIMITS.maxAttendees })
            const t = r.appointmentAttendees.insert({ appointmentId: a.id, contactId: c.id, role: 'guest', attendance: 'invited' })
            const updated = r.appointments.update(a.id, i.expectedVersion, {})
            return { attendee: attendeeView(t), attendeeCount: attendeeCount(ctx, a.id), appointmentVersion: updated.version }
          }),
        ),
    }),
    defineAction({
      id: 'M21.A08', moduleId: M, name: 'Remove appointment attendee',
      description: 'Removes a guest from an appointment. The primary contact and the last guest stay. Use when: someone cannot join. Returns: the attendee count.',
      input: z.object({ ...apptId, expectedVersion, contactId: id }).strict(),
      output: z.object({ removedContactId: z.string(), attendeeCount: z.number().int(), appointmentVersion: z.number().int() }),
      effects: ['destructive'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const a = must(r.appointments, i.appointmentId, 'appointment')
            checkVersion(a, i.expectedVersion, 'appointment')
            const t = r.appointmentAttendees.find({ appointmentId: a.id, contactId: i.contactId }) ?? fail('not_found', 'The contact is not an attendee.', { entity: 'attendee', id: i.contactId })
            if (a.contactId === i.contactId) fail('precondition_failed', 'The primary contact cannot be removed. Cancel the appointment instead.', { contactId: i.contactId })
            if (attendeeCount(ctx, a.id) <= 1) fail('precondition_failed', 'The last guest cannot be removed.', { contactId: i.contactId })
            r.deleteRow('appointment_attendees', t.id)
            const updated = r.appointments.update(a.id, i.expectedVersion, {})
            return { removedContactId: i.contactId, attendeeCount: attendeeCount(ctx, a.id), appointmentVersion: updated.version }
          }),
        ),
    }),
    defineAction({
      id: 'M21.A09', moduleId: M, name: 'Mark attendee no-show',
      description: 'Marks an attendee of a started appointment as a no-show. Use when: a guest did not come. Returns: the attendee.',
      input: z.object({ ...apptId, contactId: id, expectedVersion }).strict(),
      output: z.object({ attendee: attendeeOut, appointmentVersion: z.number().int() }),
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const a = must(r.appointments, i.appointmentId, 'appointment')
            if (a.status === 'cancelled') fail('invalid_state', 'The appointment is cancelled.', { entity: 'appointment', id: a.id, current: a.status })
            checkVersion(a, i.expectedVersion, 'appointment')
            if (a.startsAt > nowIso(ctx)) fail('precondition_failed', 'The appointment has not started yet.', { startsAt: a.startsAt })
            const t = r.appointmentAttendees.find({ appointmentId: a.id, contactId: i.contactId }) ?? fail('not_found', 'The contact is not an attendee.', { entity: 'attendee', id: i.contactId })
            const up = r.appointmentAttendees.update(t.id, t.version, { attendance: 'no_show' })
            const updated = r.appointments.update(a.id, i.expectedVersion, {})
            return { attendee: attendeeView(up), appointmentVersion: updated.version }
          }),
        ),
    }),
    defineAction({
      id: 'M21.A10', moduleId: M, name: 'Mark appointment completed',
      description: 'Marks a booked appointment as completed once it has started. Invited guests become attended. Use when: a meeting took place. Returns: the appointment.',
      input: z.object({ ...apptId, expectedVersion }).strict(),
      output: apptSummary,
      effects: ['write'],
      verify: { readActionId: 'M21.A02', readInput: (o) => ({ appointmentId: o.id }), compare: ['status'] },
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const a = must(r.appointments, i.appointmentId, 'appointment')
            assertApptTransition(a.status, 'completed')
            checkVersion(a, i.expectedVersion, 'appointment')
            if (a.startsAt > nowIso(ctx)) fail('precondition_failed', 'The appointment has not started yet.', { startsAt: a.startsAt })
            for (const t of r.appointmentAttendees.list({ where: { appointmentId: a.id, attendance: 'invited' } })) r.appointmentAttendees.update(t.id, t.version, { attendance: 'attended' })
            return toAppt(r.appointments.update(a.id, i.expectedVersion, { status: 'completed', completedAt: nowIso(ctx) }))
          }),
        ),
    }),
  ],
})
