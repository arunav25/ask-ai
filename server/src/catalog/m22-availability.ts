import { z } from 'zod'
import { SCHED_LIMITS, type CalendarTimeRule } from '../domain/scheduling.js'
import { addDays, parseDate, startOfLocalDay } from '../domain/policy.js'
import { defineAction, defineModule } from '../registry/index.js'
import { checkVersion, fail, id, mapStorageErrors, must, repos } from './_shared/core.js'
import { assertActiveCalendar, editCalendar } from './_scheduling/ops.js'
import { calendarSummary, expectedVersion, hhmm, isoInstant, localDate, slot, text, toCalendar } from './_scheduling/schemas.js'
import { computeSlots, findConflicts, loadSlotInputs } from './_scheduling/slots.js'
import { minutesOf, zonedToUtc } from './_scheduling/time.js'
import type { ExecutionContext } from '../registry/index.js'

const M = 'M22'
const calId = { calendarId: id }
const windowIn = z.object({ weekday: z.number().int().min(0).max(6), start: hhmm, end: hhmm }).strict()
const windowOut = z.object({ weekday: z.number().int(), start: z.string(), end: z.string() })
const ruleOut = z.object({ id: z.string(), version: z.number().int(), calendarId: z.string(), kind: z.enum(['open', 'block']), startsAt: z.string(), endsAt: z.string(), note: z.string() })
const toRule = (r: CalendarTimeRule): z.infer<typeof ruleOut> => ({ id: r.id, version: r.version, calendarId: r.calendarId, kind: r.kind, startsAt: r.startsAt, endsAt: r.endsAt, note: r.note })
const bad = (key: string, message: string, code = 'invalid'): never => fail('validation_failed', message, { fieldErrors: [{ key, code, message }] })

const weekly = (ctx: ExecutionContext, calendarId: string) =>
  repos(ctx).availabilityRules.list({ where: { calendarId }, orderBy: 'weekday' }).sort((a, b) => a.weekday - b.weekday || a.startTime.localeCompare(b.startTime)).map((w) => ({ weekday: w.weekday, start: w.startTime, end: w.endTime }))

function removeRule(ctx: ExecutionContext, calendarId: string, ruleId: string, kind: 'open' | 'block') {
  return mapStorageErrors(() =>
    repos(ctx).transaction(() => {
      const r = repos(ctx)
      must(r.calendars, calendarId, 'calendar')
      const rule = r.calendarTimeRules.get(ruleId)
      if (!rule || rule.calendarId !== calendarId || rule.kind !== kind) fail('not_found', `${kind === 'open' ? 'date-specific availability' : 'time block'} not found.`, { entity: 'calendar time rule', id: ruleId })
      r.deleteRow('calendar_time_rules', rule.id)
      return { id: rule.id, calendarId, kind }
    }),
  )
}
const removedOut = z.object({ id: z.string(), calendarId: z.string(), kind: z.enum(['open', 'block']) })

export default defineModule({
  id: M,
  name: 'Availability',
  description: 'Weekly working hours, date-specific hours, time blocks, notice, horizon, open slots and conflict checks.',
  actions: [
    defineAction({
      id: 'M22.A01', moduleId: M, name: 'Set weekly working hours',
      description: 'Replaces the weekly working windows of a calendar (weekday 0=Sunday, local HH:MM). An empty list clears them. Use when: setting open hours. Returns: the windows.',
      input: z.object({ ...calId, expectedVersion, windows: z.array(windowIn).max(SCHED_LIMITS.maxWeeklyWindows) }).strict(),
      output: z.object({ calendarId: z.string(), version: z.number().int(), windows: z.array(windowOut) }),
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const cal = must(r.calendars, i.calendarId, 'calendar')
            assertActiveCalendar(cal, 'change its hours')
            checkVersion(cal, i.expectedVersion, 'calendar')
            const sorted = [...i.windows].sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start))
            sorted.forEach((w, n) => {
              if (w.start >= w.end) bad(`windows.${n}.end`, 'A window must end after it starts.', 'order')
              const prev = sorted[n - 1]
              if (prev && prev.weekday === w.weekday && minutesOf(w.start) < minutesOf(prev.end)) bad(`windows.${n}.start`, 'Windows on one weekday must not overlap.', 'overlap')
            })
            for (const old of r.availabilityRules.list({ where: { calendarId: cal.id } })) r.deleteRow('availability_rules', old.id)
            for (const w of sorted) r.availabilityRules.insert({ calendarId: cal.id, weekday: w.weekday, startTime: w.start, endTime: w.end })
            const updated = r.calendars.update(cal.id, i.expectedVersion, {})
            return { calendarId: cal.id, version: updated.version, windows: weekly(ctx, cal.id) }
          }),
        ),
    }),
    defineAction({
      id: 'M22.A02', moduleId: M, name: 'Get weekly working hours',
      description: 'Gets the weekly working windows and time zone of a calendar. Use when: checking open hours. Returns: the windows.',
      input: z.object(calId).strict(),
      output: z.object({ calendarId: z.string(), version: z.number().int(), timezone: z.string(), windows: z.array(windowOut) }),
      effects: ['read'],
      execute: async (i, ctx) => {
        const cal = must(repos(ctx).calendars, i.calendarId, 'calendar')
        return { calendarId: cal.id, version: cal.version, timezone: cal.timezone, windows: weekly(ctx, cal.id) }
      },
    }),
    defineAction({
      id: 'M22.A03', moduleId: M, name: 'Add date-specific availability',
      description: 'Adds an extra open window on one local date, such as a Saturday session. Use when: opening hours for a single day. Returns: the window.',
      input: z.object({ ...calId, date: localDate, start: hhmm, end: hhmm, note: text(SCHED_LIMITS.note).optional() }).strict(),
      output: ruleOut,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const cal = must(r.calendars, i.calendarId, 'calendar')
            assertActiveCalendar(cal, 'add availability')
            if (i.start >= i.end) bad('end', 'The window must end after it starts.', 'order')
            const day = parseDate(i.date)
            const s = zonedToUtc(day, i.start, cal.timezone)
            if (!s.ok) bad('start', 'That local time does not exist on this date (daylight saving gap).', s.reason)
            const e = zonedToUtc(day, i.end, cal.timezone)
            if (!e.ok) bad('end', 'That local time does not exist on this date (daylight saving gap).', e.reason)
            if (!s.ok || !e.ok) throw new Error('unreachable')
            const startsAt = s.utc.toISOString()
            const endsAt = e.utc.toISOString()
            if (r.calendarTimeRules.find({ calendarId: cal.id, kind: 'open', startsAt, endsAt })) fail('conflict', 'This window already exists.', { field: 'date' })
            return toRule(r.calendarTimeRules.insert({ calendarId: cal.id, kind: 'open', startsAt, endsAt, note: i.note ?? '' }))
          }),
        ),
    }),
    defineAction({
      id: 'M22.A04', moduleId: M, name: 'Remove date-specific availability',
      description: 'Removes one date-specific open window. Use when: closing an extra day. Returns: the removed window id.',
      input: z.object({ ...calId, ruleId: id }).strict(),
      output: removedOut,
      effects: ['destructive'],
      execute: async (i, ctx) => removeRule(ctx, i.calendarId, i.ruleId, 'open'),
    }),
    defineAction({
      id: 'M22.A05', moduleId: M, name: 'Block time range',
      description: 'Blocks a time range so no slot is offered. Existing bookings are reported, not cancelled. Use when: vacation, meetings. Returns: the block and affected bookings.',
      input: z.object({ ...calId, startsAt: isoInstant, endsAt: isoInstant, note: text(SCHED_LIMITS.note).optional() }).strict(),
      output: ruleOut.extend({ affectedBookedAppointmentIds: z.array(z.string()), affectedBookedCount: z.number().int() }),
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const cal = must(r.calendars, i.calendarId, 'calendar')
            assertActiveCalendar(cal, 'block time')
            const startsAt = new Date(i.startsAt).toISOString()
            const endsAt = new Date(i.endsAt).toISOString()
            if (endsAt <= startsAt) bad('endsAt', 'The block must end after it starts.', 'order')
            const row = r.calendarTimeRules.insert({ calendarId: cal.id, kind: 'block', startsAt, endsAt, note: i.note ?? '' })
            const hit = ctx.storage.all<{ id: string }>(
              "SELECT id FROM appointments WHERE workspace_id = ? AND rep_id = ? AND status = 'booked' AND starts_at < ? AND ends_at > ? ORDER BY starts_at, id",
              ctx.workspace.id, cal.hostUserId, endsAt, startsAt,
            )
            return { ...toRule(row), affectedBookedAppointmentIds: hit.slice(0, SCHED_LIMITS.affectedListed).map((h) => h.id), affectedBookedCount: hit.length }
          }),
        ),
    }),
    defineAction({
      id: 'M22.A06', moduleId: M, name: 'Remove time block',
      description: 'Removes one time block so its range can be booked again. Use when: lifting a block. Returns: the removed block id.',
      input: z.object({ ...calId, ruleId: id }).strict(),
      output: removedOut,
      effects: ['destructive'],
      execute: async (i, ctx) => removeRule(ctx, i.calendarId, i.ruleId, 'block'),
    }),
    defineAction({
      id: 'M22.A07', moduleId: M, name: 'Set minimum booking notice',
      description: 'Sets how many minutes ahead a booking must be made (0 to 43200). Use when: stopping last-minute bookings. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion, minutes: z.number().int().min(0).max(SCHED_LIMITS.noticeMaxMinutes) }).strict(),
      output: calendarSummary,
      effects: ['write'],
      execute: async (i, ctx) => toCalendar(editCalendar(ctx, i.calendarId, i.expectedVersion, 'change its notice', () => ({ minNoticeMinutes: i.minutes }))),
    }),
    defineAction({
      id: 'M22.A08', moduleId: M, name: 'Set maximum booking horizon',
      description: 'Sets how many days ahead bookings are allowed (1 to 365). Use when: limiting how far out people can book. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion, days: z.number().int().min(1).max(SCHED_LIMITS.horizonMaxDays) }).strict(),
      output: calendarSummary,
      effects: ['write'],
      execute: async (i, ctx) => toCalendar(editCalendar(ctx, i.calendarId, i.expectedVersion, 'change its horizon', () => ({ maxHorizonDays: i.days }))),
    }),
    defineAction({
      id: 'M22.A09', moduleId: M, name: 'Find available slots',
      description: 'Finds free appointment slots from a local date, up to 31 days, honoring hours, blocks, bookings, buffers, notice and horizon. Use when: offering times. Returns: slots.',
      input: z.object({
        ...calId, from: localDate, days: z.number().int().min(1).max(SCHED_LIMITS.slotWindowDays).default(7),
        durationMinutes: z.number().int().min(SCHED_LIMITS.durationMin).max(SCHED_LIMITS.durationMax).optional(), limit: z.number().int().min(1).max(SCHED_LIMITS.maxSlots).default(50),
      }).strict(),
      output: z.object({ calendarId: z.string(), timezone: z.string(), slots: z.array(slot), truncated: z.boolean() }),
      effects: ['read'],
      execute: async (i, ctx) => {
        const cal = must(repos(ctx).calendars, i.calendarId, 'calendar')
        assertActiveCalendar(cal, 'offer slots')
        const day = parseDate(i.from)
        const from = startOfLocalDay(day, cal.timezone)
        const to = startOfLocalDay(addDays(day, i.days), cal.timezone)
        const inputs = loadSlotInputs(ctx, cal.id, from, to)
        const res = computeSlots(inputs, { from, to, limit: i.limit, ...(i.durationMinutes !== undefined && { durationMinutes: i.durationMinutes }) })
        return { calendarId: cal.id, timezone: cal.timezone, ...res }
      },
    }),
    defineAction({
      id: 'M22.A10', moduleId: M, name: 'Check scheduling conflicts',
      description: 'Checks a time range for booked appointments, blocks and hours outside availability. Cancelled bookings are ignored. Use when: before booking or moving. Returns: conflicts.',
      input: z.object({ calendarId: id.optional(), hostUserId: id.optional(), startsAt: isoInstant, endsAt: isoInstant, ignoreAppointmentId: id.optional() }).strict()
        .refine((v) => v.calendarId !== undefined || v.hostUserId !== undefined, { message: 'Give calendarId or hostUserId.', path: ['calendarId'] }),
      output: z.object({
        conflict: z.boolean(), outsideHours: z.boolean(),
        appointments: z.array(z.object({ id: z.string(), startsAt: z.string(), endsAt: z.string() })),
        blocks: z.array(z.object({ id: z.string(), startsAt: z.string(), endsAt: z.string(), note: z.string() })),
      }),
      effects: ['read'],
      execute: async (i, ctx) => {
        const range = { startsAt: new Date(i.startsAt).toISOString(), endsAt: new Date(i.endsAt).toISOString() }
        if (range.endsAt <= range.startsAt) bad('endsAt', 'The range must end after it starts.', 'order')
        const r = repos(ctx)
        if (i.hostUserId) must(r.users, i.hostUserId, 'user')
        if (i.calendarId) {
          const inputs = loadSlotInputs(ctx, i.calendarId, new Date(range.startsAt), new Date(range.endsAt), i.hostUserId)
          const c = findConflicts(inputs, range, i.ignoreAppointmentId)
          return { conflict: c.appointments.length > 0 || c.blocks.length > 0, ...c }
        }
        const rows = ctx.storage.all<{ id: string; starts_at: string; ends_at: string }>(
          "SELECT id, starts_at, ends_at FROM appointments WHERE workspace_id = ? AND rep_id = ? AND status = 'booked' AND starts_at < ? AND ends_at > ? AND id <> ? ORDER BY starts_at, id",
          ctx.workspace.id, i.hostUserId as string, range.endsAt, range.startsAt, i.ignoreAppointmentId ?? '',
        )
        const appointments = rows.map((a) => ({ id: a.id, startsAt: a.starts_at, endsAt: a.ends_at }))
        return { conflict: appointments.length > 0, outsideHours: false, appointments, blocks: [] }
      },
    }),
  ],
})
