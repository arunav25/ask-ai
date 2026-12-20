import { describe, expect, it } from 'vitest'
import type { AvailabilityRule, Calendar } from '../../src/domain/scheduling.js'
import { dayBounds, parseDate } from '../../src/domain/policy.js'
import { intakeFieldErrors, safeHttpUrl } from '../../src/catalog/_scheduling/guards.js'
import { type SlotInputs, checkNoticeAndHorizon, computeSlots, findConflicts } from '../../src/catalog/_scheduling/slots.js'
import { isValidTimezone, localDaysBetween, weekdayOf, zonedToUtc } from '../../src/catalog/_scheduling/time.js'

const NY = 'America/New_York'
const d = parseDate

describe('scheduling time: DST safe conversion', () => {
  it('keeps 09:00 local across spring forward (2026-03-08)', () => {
    const iso = (date: string, t: string) => { const r = zonedToUtc(d(date), t, NY); return r.ok ? r.utc.toISOString() : r.reason }
    expect(iso('2026-03-07', '09:00')).toBe('2026-03-07T14:00:00.000Z')
    expect(iso('2026-03-09', '09:00')).toBe('2026-03-09T13:00:00.000Z')
  })
  it('rejects a local time inside the spring forward gap', () => {
    expect(zonedToUtc(d('2026-03-08'), '02:30', NY)).toEqual({ ok: false, reason: 'nonexistent_local_time' })
    expect(zonedToUtc(d('2026-03-08'), '03:00', NY)).toMatchObject({ ok: true })
  })
  it('takes the first occurrence of an ambiguous fall back time (2026-11-01)', () => {
    const r = zonedToUtc(d('2026-11-01'), '01:30', NY)
    expect(r).toMatchObject({ ok: true, ambiguous: true })
    expect(r.ok && r.utc.toISOString()).toBe('2026-11-01T05:30:00.000Z')
    expect(zonedToUtc(d('2026-11-02'), '01:30', NY)).toMatchObject({ ok: true, ambiguous: false })
  })
  it('local days are 23 and 25 hours long on the transition days', () => {
    const hours = (date: string) => { const b = dayBounds(d(date), NY); return (Date.parse(b.end) - Date.parse(b.start)) / 3_600_000 }
    expect(hours('2026-03-08')).toBe(23)
    expect(hours('2026-11-01')).toBe(25)
    expect(hours('2026-06-01')).toBe(24)
  })
  it('lists the local days that a range touches, without 24 hour drift', () => {
    const days = localDaysBetween(new Date('2026-03-07T05:00:00Z'), new Date('2026-03-10T04:00:00Z'), NY).map((x) => `${x.y}-${x.m}-${x.d}`)
    expect(days).toEqual(['2026-3-7', '2026-3-8', '2026-3-9'])
    expect(weekdayOf(d('2026-03-08'))).toBe(0)
  })
  it('validates time zone names', () => {
    expect(isValidTimezone('America/New_York')).toBe(true)
    expect(isValidTimezone('UTC')).toBe(true)
    expect(isValidTimezone('Mars/Base')).toBe(false)
    expect(isValidTimezone('')).toBe(false)
  })
})

const base = (over: Partial<Calendar> = {}): Calendar => ({
  id: 'c', workspaceId: 'default', version: 1, createdAt: 'x', updatedAt: 'x', name: 'c', description: '', timezone: NY, hostUserId: 'h',
  durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minNoticeMinutes: 0, maxHorizonDays: 365, visibility: 'private', status: 'active', ...over,
})
const rule = (weekday: number, startTime: string, endTime: string): AvailabilityRule => ({ id: `r${weekday}${startTime}`, workspaceId: 'default', version: 1, createdAt: 'x', updatedAt: 'x', calendarId: 'c', weekday, startTime, endTime })
const inputs = (over: Partial<SlotInputs> = {}, cal: Partial<Calendar> = {}): SlotInputs => ({
  calendar: base(cal), rules: [0, 1, 2, 3, 4, 5, 6].map((w) => rule(w, '09:00', '11:00')), overrides: [], booked: [], now: new Date('2026-03-01T12:00:00Z'), ...over,
})
const range = (from: string, to: string) => ({ from: new Date(from), to: new Date(to), limit: 100 })

describe('slot engine (frozen clock 2026-03-01)', () => {
  it('9am local slots are 14:00Z before and 13:00Z after the spring forward day', () => {
    const before = computeSlots(inputs(), range('2026-03-07T05:00:00Z', '2026-03-08T05:00:00Z')).slots.map((s) => s.startsAt)
    expect(before).toEqual(['2026-03-07T14:00:00.000Z', '2026-03-07T15:00:00.000Z'])
    const sunday = computeSlots(inputs(), range('2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z')).slots.map((s) => s.startsAt)
    expect(sunday).toEqual(['2026-03-08T13:00:00.000Z', '2026-03-08T14:00:00.000Z'])
    const after = computeSlots(inputs(), range('2026-03-09T04:00:00Z', '2026-03-10T04:00:00Z')).slots.map((s) => s.startsAt)
    expect(after[0]).toBe('2026-03-09T13:00:00.000Z')
  })
  it('9am local is 13:00Z before and 14:00Z after the fall back day', () => {
    const s = (a: string, b: string) => computeSlots(inputs({ now: new Date('2026-10-20T12:00:00Z') }), range(a, b)).slots[0]!.startsAt
    expect(s('2026-10-31T04:00:00Z', '2026-11-01T04:00:00Z')).toBe('2026-10-31T13:00:00.000Z')
    expect(s('2026-11-02T05:00:00Z', '2026-11-03T05:00:00Z')).toBe('2026-11-02T14:00:00.000Z')
  })
  it('cancelled bookings never reach the engine, booked ones remove slots', () => {
    const booked = [{ id: 'b', startsAt: '2026-03-09T13:00:00.000Z', endsAt: '2026-03-09T14:00:00.000Z', repId: 'h' }]
    const s = computeSlots(inputs({ booked }), range('2026-03-09T04:00:00Z', '2026-03-10T04:00:00Z')).slots.map((x) => x.startsAt)
    expect(s).toEqual(['2026-03-09T14:00:00.000Z'])
  })
  it('applies buffers, half-open adjacency and blocks', () => {
    const booked = [{ id: 'b', startsAt: '2026-03-09T14:00:00.000Z', endsAt: '2026-03-09T15:00:00.000Z', repId: 'h' }]
    const none = computeSlots(inputs({ booked }), range('2026-03-09T04:00:00Z', '2026-03-10T04:00:00Z')).slots.map((x) => x.startsAt)
    expect(none).toEqual(['2026-03-09T13:00:00.000Z']) // back to back is allowed
    const buffered = computeSlots(inputs({ booked }, { bufferBeforeMinutes: 15 }), range('2026-03-09T04:00:00Z', '2026-03-10T04:00:00Z')).slots
    expect(buffered).toEqual([])
    const blocked = computeSlots(inputs({ overrides: [{ id: 'k', workspaceId: 'default', version: 1, createdAt: 'x', updatedAt: 'x', calendarId: 'c', kind: 'block', startsAt: '2026-03-09T13:30:00.000Z', endsAt: '2026-03-09T13:31:00.000Z', note: '' }] }), range('2026-03-09T04:00:00Z', '2026-03-10T04:00:00Z')).slots.map((x) => x.startsAt)
    expect(blocked).toEqual(['2026-03-09T14:00:00.000Z'])
  })
  it('honors minimum notice and horizon at their edges', () => {
    const now = new Date('2026-03-09T11:00:00Z')
    const w = range('2026-03-09T04:00:00Z', '2026-03-10T04:00:00Z')
    expect(computeSlots(inputs({ now }, { minNoticeMinutes: 120 }), w).slots.map((s) => s.startsAt)).toEqual(['2026-03-09T13:00:00.000Z', '2026-03-09T14:00:00.000Z'])
    expect(computeSlots(inputs({ now }, { minNoticeMinutes: 121 }), w).slots.map((s) => s.startsAt)).toEqual(['2026-03-09T14:00:00.000Z'])
    const cal = base({ minNoticeMinutes: 120, maxHorizonDays: 1 })
    expect(() => checkNoticeAndHorizon(cal, new Date('2026-03-09T13:00:00Z'), now)).not.toThrow()
    expect(() => checkNoticeAndHorizon(cal, new Date('2026-03-09T12:59:00Z'), now)).toThrow(/notice/)
    expect(() => checkNoticeAndHorizon(cal, new Date('2026-03-10T11:01:00Z'), now)).toThrow(/horizon/)
  })
  it('reports conflicts and outside-hours ranges', () => {
    const booked = [{ id: 'b', startsAt: '2026-03-09T13:00:00.000Z', endsAt: '2026-03-09T14:00:00.000Z', repId: 'h' }]
    const i = inputs({ booked })
    expect(findConflicts(i, { startsAt: '2026-03-09T13:30:00.000Z', endsAt: '2026-03-09T14:30:00.000Z' }).appointments).toHaveLength(1)
    expect(findConflicts(i, { startsAt: '2026-03-09T13:30:00.000Z', endsAt: '2026-03-09T14:30:00.000Z' }, 'b').appointments).toHaveLength(0)
    expect(findConflicts(i, { startsAt: '2026-03-09T14:00:00.000Z', endsAt: '2026-03-09T15:00:00.000Z' }).appointments).toHaveLength(0)
    expect(findConflicts(i, { startsAt: '2026-03-09T14:30:00.000Z', endsAt: '2026-03-09T15:30:00.000Z' }).outsideHours).toBe(true)
  })
  it('truncates at the limit', () => {
    const r = computeSlots(inputs(), { from: new Date('2026-03-09T04:00:00Z'), to: new Date('2026-03-16T04:00:00Z'), limit: 3 })
    expect(r.truncated).toBe(true)
    expect(r.slots).toHaveLength(3)
  })
})

describe('validators', () => {
  it('accepts only plain http and https URLs', () => {
    expect(safeHttpUrl('https://example.test/a?b=1')).toBe(true)
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'https://u:p@example.test', 'https://exa mple.test', 'http://', '//example.test', `https://example.test/${'a'.repeat(500)}`]) expect(safeHttpUrl(bad), bad).toBe(false)
  })
  it('flags duplicate keys and bad select options', () => {
    const errs = intakeFieldErrors([{ key: 'a', label: 'A', type: 'text', required: false }, { key: 'a', label: 'B', type: 'select', required: false }, { key: 'c', label: 'C', type: 'text', required: false, options: ['x'] }])
    expect(errs.map((e) => e.code).sort()).toEqual(['duplicate', 'not_allowed', 'required'])
  })
})
