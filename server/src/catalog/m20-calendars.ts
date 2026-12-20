import { z } from 'zod'
import { CALENDAR_STATUSES, CALENDAR_VISIBILITIES, SCHED_LIMITS } from '../domain/scheduling.js'
import { defineAction, defineModule } from '../registry/index.js'
import { checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, page, pageInput, queryPage, repos } from './_shared/core.js'
import { assertActiveCalendar, editCalendar, futureBookedCount } from './_scheduling/ops.js'
import { calendarSummary, text, timezone, toCalendar } from './_scheduling/schemas.js'
import type { Calendar } from '../domain/scheduling.js'
import { isValidTimezone } from './_scheduling/time.js'
import type { ExecutionContext } from '../registry/index.js'

const M = 'M20'
const calId = { calendarId: id }
const duration = z.number().int().min(SCHED_LIMITS.durationMin).max(SCHED_LIMITS.durationMax)
const buffer = z.number().int().min(0).max(SCHED_LIMITS.bufferMax)
const withFuture = calendarSummary.extend({ futureBookedCount: z.number().int() })

function assertTimezone(tz: string): void {
  if (!isValidTimezone(tz)) fail('validation_failed', 'Unknown time zone. Use an IANA name such as America/New_York.', { fieldErrors: [{ key: 'timezone', code: 'invalid', message: 'Not an IANA time zone.' }] })
}
function assertActiveHost(ctx: ExecutionContext, userId: string): void {
  const u = repos(ctx).users.get(userId)
  if (!u) fail('invalid_reference', 'The host user does not exist.', { entity: 'user', id: userId })
  if (!u.active) fail('invalid_reference', 'The host user is inactive.', { entity: 'user', id: userId })
}
const out = (ctx: ExecutionContext, c: Calendar) => ({ ...toCalendar(c), futureBookedCount: futureBookedCount(ctx, c.id) })

export default defineModule({
  id: M,
  name: 'Calendars',
  description: 'Calendars with a host, time zone, appointment length, buffers and visibility.',
  actions: [
    defineAction({
      id: 'M20.A01', moduleId: M, name: 'Create calendar',
      description: 'Creates a calendar with a host user and time zone. Use when: setting up a bookable calendar for a rep or team. Returns: the calendar.',
      input: z.object({
        name: z.string().trim().min(1).max(SCHED_LIMITS.title), description: text(SCHED_LIMITS.description).optional(), timezone, hostUserId: id,
        durationMinutes: duration.default(30), bufferBeforeMinutes: buffer.default(0), bufferAfterMinutes: buffer.default(0), visibility: z.enum(CALENDAR_VISIBILITIES).default('private'),
      }).strict(),
      output: calendarSummary,
      effects: ['write'],
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            assertTimezone(i.timezone)
            assertActiveHost(ctx, i.hostUserId)
            return toCalendar(repos(ctx).calendars.insert({
              name: i.name, description: i.description ?? '', timezone: i.timezone, hostUserId: i.hostUserId, durationMinutes: i.durationMinutes,
              bufferBeforeMinutes: i.bufferBeforeMinutes, bufferAfterMinutes: i.bufferAfterMinutes, minNoticeMinutes: 0, maxHorizonDays: 60,
              visibility: i.visibility, status: 'active',
            }))
          }),
        ),
    }),
    defineAction({
      id: 'M20.A02', moduleId: M, name: 'Get calendar settings',
      description: 'Gets the settings of one calendar, with its weekly window count and future booked appointments. Use when: checking calendar settings. Returns: the calendar.',
      input: z.object(calId).strict(),
      output: withFuture.extend({ weeklyWindowCount: z.number().int() }),
      effects: ['read'],
      execute: async (i, ctx) => {
        const r = repos(ctx)
        const c = must(r.calendars, i.calendarId, 'calendar')
        return { ...out(ctx, c), weeklyWindowCount: r.availabilityRules.count({ calendarId: c.id }) }
      },
    }),
    defineAction({
      id: 'M20.A03', moduleId: M, name: 'List calendars',
      description: 'Lists calendars, optionally by status, host or visibility. Use when: browsing calendars. Returns: a page of calendars.',
      input: z.object({ status: z.enum(CALENDAR_STATUSES).optional(), hostUserId: id.optional(), visibility: z.enum(CALENDAR_VISIBILITIES).optional(), ...pageInput }).strict(),
      output: envelope(calendarSummary),
      effects: ['read'],
      execute: async (i, ctx) => {
        const { rows, total } = queryPage<Calendar>(ctx, 'calendars', [
          i.status ? ['status = ?', i.status] : undefined, i.hostUserId ? ['host_user_id = ?', i.hostUserId] : undefined, i.visibility ? ['visibility = ?', i.visibility] : undefined,
        ], 'name, id', i)
        return page(rows.map(toCalendar), total, i)
      },
    }),
    defineAction({
      id: 'M20.A04', moduleId: M, name: 'Update calendar details',
      description: 'Renames a calendar or changes its description. Use when: editing calendar name or description. Returns: the calendar. Needs the version.',
      input: z.object({ ...calId, expectedVersion, name: z.string().trim().min(1).max(SCHED_LIMITS.title).optional(), description: text(SCHED_LIMITS.description).optional() }).strict()
        .refine((v) => v.name !== undefined || v.description !== undefined, { message: 'Give at least one change.', path: ['name'] }),
      output: calendarSummary,
      effects: ['write'],
      execute: async (i, ctx) => toCalendar(editCalendar(ctx, i.calendarId, i.expectedVersion, 'edit it', () => ({ ...(i.name !== undefined && { name: i.name }), ...(i.description !== undefined && { description: i.description }) }))),
    }),
    defineAction({
      id: 'M20.A05', moduleId: M, name: 'Set calendar timezone',
      description: 'Sets the time zone of a calendar. Existing appointments keep their instants. Use when: a calendar moves zones. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion, timezone }).strict(),
      output: withFuture,
      effects: ['write'],
      execute: async (i, ctx) => {
        assertTimezone(i.timezone)
        return out(ctx, editCalendar(ctx, i.calendarId, i.expectedVersion, 'change its time zone', () => ({ timezone: i.timezone })))
      },
    }),
    defineAction({
      id: 'M20.A06', moduleId: M, name: 'Assign calendar host',
      description: 'Sets the default host of a calendar. Booked appointments keep their host. Use when: handing a calendar to another rep. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion, hostUserId: id }).strict(),
      output: withFuture,
      effects: ['write'],
      execute: async (i, ctx) => {
        assertActiveHost(ctx, i.hostUserId)
        return out(ctx, editCalendar(ctx, i.calendarId, i.expectedVersion, 'change its host', () => ({ hostUserId: i.hostUserId })))
      },
    }),
    defineAction({
      id: 'M20.A07', moduleId: M, name: 'Set appointment duration',
      description: 'Sets the default appointment length in minutes (5 to 480). Use when: changing meeting length. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion, durationMinutes: duration }).strict(),
      output: calendarSummary,
      effects: ['write'],
      execute: async (i, ctx) => toCalendar(editCalendar(ctx, i.calendarId, i.expectedVersion, 'change its duration', () => ({ durationMinutes: i.durationMinutes }))),
    }),
    defineAction({
      id: 'M20.A08', moduleId: M, name: 'Set booking buffer',
      description: 'Sets the minutes kept free before and after each appointment (0 to 240). Use when: adding prep or travel time. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion, bufferBeforeMinutes: buffer, bufferAfterMinutes: buffer }).strict(),
      output: calendarSummary,
      effects: ['write'],
      execute: async (i, ctx) => toCalendar(editCalendar(ctx, i.calendarId, i.expectedVersion, 'change its buffer', () => ({ bufferBeforeMinutes: i.bufferBeforeMinutes, bufferAfterMinutes: i.bufferAfterMinutes }))),
    }),
    defineAction({
      id: 'M20.A09', moduleId: M, name: 'Set calendar visibility',
      description: 'Sets calendar visibility to private, team or public. Use when: sharing or hiding a calendar. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion, visibility: z.enum(CALENDAR_VISIBILITIES) }).strict(),
      output: calendarSummary,
      effects: ['write'],
      execute: async (i, ctx) => toCalendar(editCalendar(ctx, i.calendarId, i.expectedVersion, 'change its visibility', () => ({ visibility: i.visibility }))),
    }),
    defineAction({
      id: 'M20.A10', moduleId: M, name: 'Archive calendar',
      description: 'Archives a calendar. Blocked while it has future booked appointments or a published booking page. Use when: retiring a calendar. Returns: the calendar.',
      input: z.object({ ...calId, expectedVersion }).strict(),
      output: calendarSummary,
      effects: ['destructive'],
      scope: { noun: 'calendars', describe: { readActionId: 'M20.A02', readInput: (calendarId) => ({ calendarId }), label: (o) => `${o.name} (${o.status})`, matches: (o) => o.status === 'active' } },
      execute: async (i, ctx) =>
        mapStorageErrors(() =>
          repos(ctx).transaction(() => {
            const r = repos(ctx)
            const cal = must(r.calendars, i.calendarId, 'calendar')
            assertActiveCalendar(cal, 'archive it')
            checkVersion(cal, i.expectedVersion, 'calendar')
            const future = futureBookedCount(ctx, cal.id)
            if (future > 0) fail('precondition_failed', `The calendar has ${future} future booked appointments. Cancel or move them first.`, { futureBookedCount: future })
            const pages = r.bookingPages.count({ calendarId: cal.id, status: 'published' })
            if (pages > 0) fail('precondition_failed', `${pages} published booking page(s) use this calendar. Unpublish them first.`, { publishedBookingPages: pages })
            return toCalendar(r.calendars.update(cal.id, i.expectedVersion, { status: 'archived' }))
          }),
        ),
    }),
  ],
})
