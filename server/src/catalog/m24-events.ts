import { z } from 'zod'
import { EVENT_STATUSES, type EventRegistration, SCHED_LIMITS, type SchedEvent } from '../domain/scheduling.js'
import { localDateOf, parseDate, startOfLocalDay, formatDate } from '../domain/policy.js'
import { defineAction, defineModule } from '../registry/index.js'
import { checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, nowIso, page, pageInput, queryPage, repos } from './_shared/core.js'
import { type EventCounts, eventCounts } from './_scheduling/ops.js'
import { eventSummary, isoInstant, localDate, text, title, toEvent } from './_scheduling/schemas.js'
import type { ExecutionContext } from '../registry/index.js'

const M = 'M24'
const eventId = { eventId: id }
const capacity = z.number().int().min(1).max(SCHED_LIMITS.capacityMax)
const countsOut = z.object({ registered: z.number().int(), checkedIn: z.number().int(), waitlisted: z.number().int(), seatsLeft: z.number().int() })
const regOut = z.object({
  id: z.string(), version: z.number().int(), eventId: z.string(), contactId: z.string(), status: z.enum(['registered', 'waitlisted', 'cancelled', 'checked_in']),
  waitlistPosition: z.number().int().nullable(), registeredAt: z.string(), checkedInAt: z.string().nullable(),
})
const toReg = (g: EventRegistration): z.infer<typeof regOut> => ({
  id: g.id, version: g.version, eventId: g.eventId, contactId: g.contactId, status: g.status, waitlistPosition: g.waitlistPosition, registeredAt: g.registeredAt, checkedInAt: g.checkedInAt,
})
const bad = (key: string, message: string, code = 'invalid'): never => fail('validation_failed', message, { fieldErrors: [{ key, code, message }] })
const live = (g: EventRegistration): boolean => g.status !== 'cancelled'

function loadEvent(ctx: ExecutionContext, eventId: string): SchedEvent {
  return must(repos(ctx).events, eventId, 'event')
}
function scheduledEvent(ctx: ExecutionContext, eventId: string, attempted: string): SchedEvent {
  const e = loadEvent(ctx, eventId)
  if (e.status !== 'scheduled') fail('invalid_state', `The event is ${e.status}; cannot ${attempted}.`, { entity: 'event', id: e.id, current: e.status })
  return e
}
function liveContact(ctx: ExecutionContext, contactId: string): void {
  const c = must(repos(ctx).contacts, contactId, 'contact')
  if (c.archived) fail('invalid_state', 'The contact is archived.', { entity: 'contact', id: c.id })
}
const registration = (ctx: ExecutionContext, eventId: string, contactId: string): EventRegistration | undefined => repos(ctx).eventRegistrations.find({ eventId, contactId })
const requireRegistration = (ctx: ExecutionContext, eventId: string, contactId: string): EventRegistration =>
  registration(ctx, eventId, contactId) ?? fail('not_found', 'The contact has no registration for this event.', { entity: 'registration', id: contactId })

/** Closes the gap that a waitlisted row leaves. Positions stay dense and 1-based. */
function closeGap(ctx: ExecutionContext, eventId: string, removedPosition: number): void {
  ctx.storage.run(
    "UPDATE event_registrations SET waitlist_position = waitlist_position - 1, version = version + 1, updated_at = ? WHERE workspace_id = ? AND event_id = ? AND status = 'waitlisted' AND waitlist_position > ?",
    nowIso(ctx), ctx.workspace.id, eventId, removedPosition,
  )
}
const withCounts = (ctx: ExecutionContext, e: SchedEvent) => ({ ...toEvent(e), counts: eventCounts(ctx, e.id, e.capacity) satisfies EventCounts })

export default defineModule({
  id: M,
  name: 'Events',
  description: 'Events with capacity: registration, waitlist, promotion and check-in of contacts.',
  actions: [
    defineAction({
      id: 'M24.A01', moduleId: M, name: 'Create event',
      description: 'Creates an event with a time range and a capacity. Use when: planning a webinar or workshop. Returns: the event.',
      input: z.object({
        title, description: text(SCHED_LIMITS.description).optional(), startsAt: isoInstant, endsAt: isoInstant, location: text(SCHED_LIMITS.location).optional(),
        capacity, organizerUserId: id, status: z.enum(['draft', 'scheduled']).default('scheduled'),
      }).strict(),
      output: eventSummary,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const startsAt = new Date(i.startsAt).toISOString()
            const endsAt = new Date(i.endsAt).toISOString()
            if (endsAt <= startsAt) bad('endsAt', 'The event must end after it starts.', 'order')
            const u = repos(ctx).users.get(i.organizerUserId) ?? fail('invalid_reference', 'The organizer does not exist.', { entity: 'user', id: i.organizerUserId })
            if (!u.active) fail('invalid_reference', 'The organizer is inactive.', { entity: 'user', id: u.id })
            return toEvent(repos(ctx).events.insert({ title: i.title, description: i.description ?? '', startsAt, endsAt, location: i.location ?? '', capacity: i.capacity, status: i.status, organizerUserId: u.id }))
          }),
        ),
    }),
    defineAction({
      id: 'M24.A02', moduleId: M, name: 'Get event details',
      description: 'Gets one event with registered, checked-in and waitlisted counts and seats left. Use when: checking an event. Returns: the event.',
      input: z.object(eventId).strict(),
      output: eventSummary.extend({ counts: countsOut }),
      effects: ['read'],
      execute: async (i, ctx) => withCounts(ctx, loadEvent(ctx, i.eventId)),
    }),
    defineAction({
      id: 'M24.A03', moduleId: M, name: 'Search events',
      description: 'Searches events by status, title text, local date range or free seats. Use when: finding events. Returns: a page of events with counts.',
      input: z.object({ status: z.enum(EVENT_STATUSES).optional(), q: z.string().trim().min(1).max(100).optional(), from: localDate.optional(), to: localDate.optional(), hasSeats: z.boolean().optional(), ...pageInput }).strict(),
      output: envelope(eventSummary.extend({ counts: countsOut })),
      effects: ['read'],
      execute: async (i, ctx) => {
        if (i.from && i.to && i.from >= i.to) bad('to', 'to must be after from.', 'order')
        const tz = repos(ctx).workspace.get().timezone
        const esc = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`)
        const seats = "capacity > (SELECT COUNT(*) FROM event_registrations g WHERE g.event_id = events.id AND g.status IN ('registered','checked_in'))"
        const conds: Parameters<typeof queryPage>[2] = [
          i.status ? ['status = ?', i.status] : undefined,
          i.q ? ["title LIKE ? ESCAPE '\\'", `%${esc(i.q)}%`] : undefined,
          i.from ? ['starts_at >= ?', startOfLocalDay(parseDate(i.from), tz).toISOString()] : undefined,
          i.to ? ['starts_at < ?', startOfLocalDay(parseDate(i.to), tz).toISOString()] : undefined,
          i.hasSeats === true ? [seats] : i.hasSeats === false ? [`NOT (${seats})`] : undefined,
        ]
        const { rows, total } = queryPage<SchedEvent>(ctx, 'events', conds, 'starts_at, id', i)
        return page(rows.map((e) => withCounts(ctx, e)), total, i)
      },
    }),
    defineAction({
      id: 'M24.A04', moduleId: M, name: 'Update event details',
      description: 'Changes the title, description, location or times of a draft or scheduled event. Use when: editing an event. Returns: the event.',
      input: z.object({ ...eventId, expectedVersion, title: title.optional(), description: text(SCHED_LIMITS.description).optional(), location: text(SCHED_LIMITS.location).optional(), startsAt: isoInstant.optional(), endsAt: isoInstant.optional() }).strict()
        .refine((v) => [v.title, v.description, v.location, v.startsAt, v.endsAt].some((x) => x !== undefined), { message: 'Give at least one change.', path: ['title'] }),
      output: eventSummary,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const e = loadEvent(ctx, i.eventId)
            if (e.status === 'cancelled' || e.status === 'completed') fail('invalid_state', `The event is ${e.status}; it cannot change.`, { entity: 'event', id: e.id, current: e.status })
            checkVersion(e, i.expectedVersion, 'event')
            const startsAt = i.startsAt ? new Date(i.startsAt).toISOString() : e.startsAt
            const endsAt = i.endsAt ? new Date(i.endsAt).toISOString() : e.endsAt
            if (endsAt <= startsAt) bad('endsAt', 'The event must end after it starts.', 'order')
            return toEvent(repos(ctx).events.update(e.id, i.expectedVersion, {
              startsAt, endsAt, ...(i.title !== undefined && { title: i.title }), ...(i.description !== undefined && { description: i.description }), ...(i.location !== undefined && { location: i.location }),
            }))
          }),
        ),
    }),
    defineAction({
      id: 'M24.A05', moduleId: M, name: 'Set event capacity',
      description: 'Sets the seat count of an event. It cannot go below the registered count, and raising it never promotes anyone. Use when: changing seats. Returns: the event.',
      input: z.object({ ...eventId, expectedVersion, capacity }).strict(),
      output: eventSummary.extend({ counts: countsOut }),
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const e = loadEvent(ctx, i.eventId)
            if (e.status === 'cancelled' || e.status === 'completed') fail('invalid_state', `The event is ${e.status}; it cannot change.`, { entity: 'event', id: e.id, current: e.status })
            checkVersion(e, i.expectedVersion, 'event')
            const c = eventCounts(ctx, e.id, e.capacity)
            if (i.capacity < c.registered + c.checkedIn) fail('precondition_failed', `${c.registered + c.checkedIn} seats are taken; capacity cannot go below that.`, { taken: c.registered + c.checkedIn })
            return withCounts(ctx, repos(ctx).events.update(e.id, i.expectedVersion, { capacity: i.capacity }))
          }),
        ),
    }),
    defineAction({
      id: 'M24.A06', moduleId: M, name: 'Register attendee',
      description: 'Registers a contact for a scheduled event if a seat is free. A full event refuses; use the waitlist action. Use when: signing someone up. Returns: the registration.',
      input: z.object({ ...eventId, contactId: id }).strict(),
      output: regOut.extend({ seatsLeft: z.number().int() }),
      effects: ['write'],
      verify: { readActionId: 'M24.A02', readInput: (o) => ({ eventId: o.eventId }), compare: [] },
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const e = scheduledEvent(ctx, i.eventId, 'register attendees')
            liveContact(ctx, i.contactId)
            const existing = registration(ctx, e.id, i.contactId)
            if (existing && live(existing)) fail('conflict', `The contact is already ${existing.status}.`, { field: 'contactId', status: existing.status })
            if (eventCounts(ctx, e.id, e.capacity).seatsLeft <= 0) fail('limit_exceeded', 'Event is full: use M24.A08 to join the waitlist.', { capacity: e.capacity })
            const row = existing
              ? r.eventRegistrations.update(existing.id, existing.version, { status: 'registered', waitlistPosition: null, registeredAt: nowIso(ctx), checkedInAt: null })
              : r.eventRegistrations.insert({ eventId: e.id, contactId: i.contactId, status: 'registered', waitlistPosition: null, registeredAt: nowIso(ctx), checkedInAt: null })
            return { ...toReg(row), seatsLeft: eventCounts(ctx, e.id, e.capacity).seatsLeft }
          }),
        ),
    }),
    defineAction({
      id: 'M24.A07', moduleId: M, name: 'Cancel attendee registration',
      description: 'Cancels the registration of a contact. The seat frees up; nobody is promoted automatically. Use when: an attendee drops out. Returns: the registration.',
      input: z.object({ ...eventId, contactId: id }).strict(),
      output: regOut.extend({ seatsLeft: z.number().int() }),
      effects: ['destructive'],
      scope: { noun: 'registrations', targets: (a) => [`registration:${a.eventId}:${a.contactId}`] },
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const e = loadEvent(ctx, i.eventId)
            const g = requireRegistration(ctx, e.id, i.contactId)
            if (g.status === 'cancelled' || g.status === 'checked_in') fail('invalid_state', `The registration is ${g.status}; it cannot be cancelled.`, { entity: 'registration', id: g.id, current: g.status })
            const row = repos(ctx).eventRegistrations.update(g.id, g.version, { status: 'cancelled', waitlistPosition: null })
            if (g.status === 'waitlisted' && g.waitlistPosition !== null) closeGap(ctx, e.id, g.waitlistPosition)
            return { ...toReg(row), seatsLeft: eventCounts(ctx, e.id, e.capacity).seatsLeft }
          }),
        ),
    }),
    defineAction({
      id: 'M24.A08', moduleId: M, name: 'Add attendee to waitlist',
      description: 'Puts a contact on the waitlist of a full event, in order. Use when: the event has no free seat. Returns: the registration with its position.',
      input: z.object({ ...eventId, contactId: id }).strict(),
      output: regOut,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const e = scheduledEvent(ctx, i.eventId, 'join the waitlist')
            liveContact(ctx, i.contactId)
            const existing = registration(ctx, e.id, i.contactId)
            if (existing && live(existing)) fail('conflict', `The contact is already ${existing.status}.`, { field: 'contactId', status: existing.status })
            if (eventCounts(ctx, e.id, e.capacity).seatsLeft > 0) fail('precondition_failed', 'The event has free seats. Register the contact instead.', { eventId: e.id })
            const last = ctx.storage.get<{ p: number | null }>("SELECT MAX(waitlist_position) AS p FROM event_registrations WHERE workspace_id = ? AND event_id = ? AND status = 'waitlisted'", ctx.workspace.id, e.id)?.p ?? 0
            const patch = { status: 'waitlisted', waitlistPosition: last + 1, registeredAt: nowIso(ctx), checkedInAt: null } as const
            return toReg(existing ? r.eventRegistrations.update(existing.id, existing.version, patch) : r.eventRegistrations.insert({ eventId: e.id, contactId: i.contactId, ...patch }))
          }),
        ),
    }),
    defineAction({
      id: 'M24.A09', moduleId: M, name: 'Promote waitlisted attendee',
      description: 'Moves the first waitlisted contact (or a named one) to registered when a seat is free. Use when: a seat opens up. Returns: the registration.',
      input: z.object({ ...eventId, contactId: id.optional() }).strict(),
      output: regOut.extend({ seatsLeft: z.number().int() }),
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const e = scheduledEvent(ctx, i.eventId, 'promote attendees')
            const g = i.contactId
              ? requireRegistration(ctx, e.id, i.contactId)
              : repos(ctx).eventRegistrations.list({ where: { eventId: e.id, status: 'waitlisted' }, orderBy: 'waitlistPosition', limit: 1 })[0]
            if (!g || g.status !== 'waitlisted' || g.waitlistPosition === null) fail('not_found', 'Nobody on the waitlist matches.', { entity: 'registration', id: i.contactId ?? null })
            if (eventCounts(ctx, e.id, e.capacity).seatsLeft <= 0) fail('precondition_failed', 'The event has no free seat.', { capacity: e.capacity })
            const row = repos(ctx).eventRegistrations.update(g.id, g.version, { status: 'registered', waitlistPosition: null })
            closeGap(ctx, e.id, g.waitlistPosition)
            return { ...toReg(row), seatsLeft: eventCounts(ctx, e.id, e.capacity).seatsLeft }
          }),
        ),
    }),
    defineAction({
      id: 'M24.A10', moduleId: M, name: 'Check in attendee',
      description: 'Checks in a registered contact on the day of the event or while it runs. Use when: an attendee arrives. Returns: the registration.',
      input: z.object({ ...eventId, contactId: id }).strict(),
      output: regOut,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const e = scheduledEvent(ctx, i.eventId, 'check in attendees')
            const g = requireRegistration(ctx, e.id, i.contactId)
            if (g.status !== 'registered') fail('invalid_state', `The registration is ${g.status}; only a registered contact can check in.`, { entity: 'registration', id: g.id, current: g.status })
            const now = ctx.clock.now()
            const tz = repos(ctx).workspace.get().timezone
            const running = e.startsAt <= now.toISOString() && now.toISOString() < e.endsAt
            const today = formatDate(localDateOf(now, tz)) === formatDate(localDateOf(new Date(e.startsAt), tz))
            if (!running && !today) fail('precondition_failed', 'Check-in opens on the day of the event.', { startsAt: e.startsAt })
            return toReg(repos(ctx).eventRegistrations.update(g.id, g.version, { status: 'checked_in', checkedInAt: now.toISOString() }))
          }),
        ),
    }),
  ],
})
