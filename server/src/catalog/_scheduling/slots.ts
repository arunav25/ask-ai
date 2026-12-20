import type { AvailabilityRule, Calendar, CalendarTimeRule } from '../../domain/scheduling.js'
import { toRowCamel } from '../../storage/rowMap.js'
import type { ExecutionContext } from '../../registry/index.js'
import { fail } from '../_shared/core.js'
import { localDaysBetween, weekdayOf, zonedToUtcLenient } from './time.js'

const MIN = 60_000
const DAY = 86_400_000

export interface Slot { startsAt: string; endsAt: string }
export interface BookedRow { id: string; startsAt: string; endsAt: string; repId: string }
export interface SlotInputs {
  calendar: Calendar
  rules: AvailabilityRule[]
  overrides: CalendarTimeRule[]
  /** Appointments with status 'booked' only, for the calendar host. Cancelled and completed rows never block. */
  booked: BookedRow[]
  now: Date
}
interface Span { s: number; e: number }

const ms = (iso: string): number => Date.parse(iso)
const iso = (t: number): string => new Date(t).toISOString()
const hit = (a: Span, b: Span): boolean => a.s < b.e && b.s < a.e

/** Working windows (UTC ms) that touch [from, to): weekly rules per local day plus date-specific `open` windows. Merged. */
export function workingWindows(i: SlotInputs, from: Date, to: Date): Span[] {
  const tz = i.calendar.timezone
  const spans: Span[] = []
  for (const day of localDaysBetween(from, to, tz)) {
    for (const r of i.rules) {
      if (r.weekday !== weekdayOf(day)) continue
      const s = zonedToUtcLenient(day, r.startTime, tz).getTime()
      const e = zonedToUtcLenient(day, r.endTime, tz).getTime()
      if (e > s) spans.push({ s, e })
    }
  }
  for (const o of i.overrides) if (o.kind === 'open') spans.push({ s: ms(o.startsAt), e: ms(o.endsAt) })
  spans.sort((a, b) => a.s - b.s || a.e - b.e)
  const merged: Span[] = []
  for (const sp of spans) {
    const last = merged[merged.length - 1]
    if (last && sp.s <= last.e) last.e = Math.max(last.e, sp.e)
    else merged.push({ ...sp })
  }
  return merged
}

const blocksOf = (i: SlotInputs): CalendarTimeRule[] => i.overrides.filter((o) => o.kind === 'block')
const paddedBooked = (i: SlotInputs): Array<Span & { id: string }> =>
  i.booked.map((b) => ({ id: b.id, s: ms(b.startsAt) - i.calendar.bufferBeforeMinutes * MIN, e: ms(b.endsAt) + i.calendar.bufferAfterMinutes * MIN }))

/**
 * slots = (weekly windows + open overrides) - blocks - padded booked appointments - slots before now+notice or after now+horizon.
 * Step equals the duration. All ranges are half open, so back to back bookings with no buffer are allowed.
 */
export function computeSlots(i: SlotInputs, w: { from: Date; to: Date; durationMinutes?: number; limit: number }): { slots: Slot[]; truncated: boolean } {
  const dur = (w.durationMinutes ?? i.calendar.durationMinutes) * MIN
  const earliest = Math.max(w.from.getTime(), i.now.getTime() + i.calendar.minNoticeMinutes * MIN)
  const latest = Math.min(w.to.getTime(), i.now.getTime() + i.calendar.maxHorizonDays * DAY)
  const blocks = blocksOf(i).map((b) => ({ s: ms(b.startsAt), e: ms(b.endsAt) }))
  const busy = [...blocks, ...paddedBooked(i)]
  const slots: Slot[] = []
  let truncated = false
  for (const win of workingWindows(i, w.from, w.to)) {
    for (let s = win.s; s + dur <= win.e; s += dur) {
      if (s < earliest || s >= latest) continue
      if (busy.some((b) => hit({ s, e: s + dur }, b))) continue
      if (slots.length >= w.limit) {
        truncated = true
        break
      }
      slots.push({ startsAt: iso(s), endsAt: iso(s + dur) })
    }
    if (truncated) break
  }
  return { slots, truncated }
}

export interface Conflicts {
  appointments: Array<{ id: string; startsAt: string; endsAt: string }>
  blocks: Array<{ id: string; startsAt: string; endsAt: string; note: string }>
  outsideHours: boolean
}

export function findConflicts(i: SlotInputs, range: { startsAt: string; endsAt: string }, exceptAppointmentId?: string): Conflicts {
  const r = { s: ms(range.startsAt), e: ms(range.endsAt) }
  const appointments = paddedBooked(i)
    .filter((b) => b.id !== exceptAppointmentId && hit(r, b))
    .map((b) => i.booked.find((x) => x.id === b.id)!)
    .map((b) => ({ id: b.id, startsAt: b.startsAt, endsAt: b.endsAt }))
  const blocks = blocksOf(i).filter((b) => hit(r, { s: ms(b.startsAt), e: ms(b.endsAt) })).map((b) => ({ id: b.id, startsAt: b.startsAt, endsAt: b.endsAt, note: b.note }))
  const outsideHours = !workingWindows(i, new Date(r.s), new Date(r.e)).some((win) => win.s <= r.s && r.e <= win.e)
  return { appointments, blocks, outsideHours }
}

/** The only SQL that feeds the slot engine. Bounded by [from, to] plus the buffers. */
export function loadSlotInputs(ctx: ExecutionContext, calendarId: string, from: Date, to: Date, hostUserId?: string): SlotInputs {
  const ws = ctx.workspace.id
  const cal = ctx.storage.get<Record<string, unknown>>('SELECT * FROM calendars WHERE id = ? AND workspace_id = ?', calendarId, ws)
  if (!cal) fail('not_found', 'calendar not found.', { entity: 'calendar', id: calendarId })
  const calendar = toRowCamel<Calendar>(cal)
  const pad = (Math.max(calendar.bufferBeforeMinutes, calendar.bufferAfterMinutes) + 1) * MIN
  const lo = iso(from.getTime() - pad - DAY)
  const hi = iso(to.getTime() + pad + DAY)
  const rules = ctx.storage.all<Record<string, unknown>>('SELECT * FROM availability_rules WHERE calendar_id = ? AND workspace_id = ? ORDER BY weekday, start_time', calendarId, ws).map((r) => toRowCamel<AvailabilityRule>(r))
  const overrides = ctx.storage
    .all<Record<string, unknown>>('SELECT * FROM calendar_time_rules WHERE calendar_id = ? AND workspace_id = ? AND starts_at < ? AND ends_at > ? ORDER BY starts_at, id', calendarId, ws, hi, lo)
    .map((r) => toRowCamel<CalendarTimeRule>(r))
  const booked = ctx.storage
    .all<{ id: string; starts_at: string; ends_at: string; rep_id: string }>(
      "SELECT id, starts_at, ends_at, rep_id FROM appointments WHERE workspace_id = ? AND rep_id = ? AND status = 'booked' AND starts_at < ? AND ends_at > ? ORDER BY starts_at, id",
      ws, hostUserId ?? calendar.hostUserId, hi, lo,
    )
    .map((r) => ({ id: r.id, startsAt: r.starts_at, endsAt: r.ends_at, repId: r.rep_id }))
  return { calendar, rules, overrides, booked, now: ctx.clock.now() }
}

export function checkNoticeAndHorizon(cal: Calendar, start: Date, now: Date): void {
  if (start.getTime() < now.getTime() + cal.minNoticeMinutes * MIN) {
    fail('precondition_failed', `The start is inside the minimum booking notice of ${cal.minNoticeMinutes} minutes.`, { minNoticeMinutes: cal.minNoticeMinutes })
  }
  if (start.getTime() > now.getTime() + cal.maxHorizonDays * DAY) {
    fail('precondition_failed', `The start is beyond the booking horizon of ${cal.maxHorizonDays} days.`, { maxHorizonDays: cal.maxHorizonDays })
  }
}
