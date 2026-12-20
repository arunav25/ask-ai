import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M22 Availability', () => {
  const h = useHarness()
  const c = coverage('M22', h)
  const cal = (over: Record<string, unknown> = {}) => h.ok('M20.A01', { name: `C-${Math.random()}`, timezone: 'America/New_York', hostUserId: 'u-rep-ben', ...over })

  c.smoke('M22.A01', 'replaces weekly windows and M22.A02 reads them back', async () => {
    const k = await cal()
    const r = await h.ok('M22.A01', { calendarId: k.id, expectedVersion: 1, windows: [{ weekday: 2, start: '13:00', end: '17:00' }, { weekday: 1, start: '09:00', end: '12:00' }] })
    expect(r.version).toBe(2)
    expect(r.windows).toEqual([{ weekday: 1, start: '09:00', end: '12:00' }, { weekday: 2, start: '13:00', end: '17:00' }])
    expect(await h.ok('M22.A02', { calendarId: k.id })).toMatchObject({ windows: r.windows, timezone: 'America/New_York' })
    const cleared = await h.ok('M22.A01', { calendarId: k.id, expectedVersion: 2, windows: [] })
    expect(cleared.windows).toEqual([])
    expect(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM availability_rules WHERE calendar_id = ?', k.id)?.n).toBe(0)
  })
  c.invalid('M22.A01', 'weekday out of range', { calendarId: 'a', expectedVersion: 1, windows: [{ weekday: 9, start: '09:00', end: '10:00' }] }, 'windows.0.weekday')
  it('M22.A01 rejects overlaps, reversed windows, archived calendars and stale versions', async () => {
    const k = await cal()
    const overlap = await h.fail('M22.A01', { calendarId: k.id, expectedVersion: 1, windows: [{ weekday: 1, start: '09:00', end: '12:00' }, { weekday: 1, start: '11:00', end: '13:00' }] })
    expect(reason(overlap)).toBe('validation_failed')
    expect(reason(await h.fail('M22.A01', { calendarId: k.id, expectedVersion: 1, windows: [{ weekday: 1, start: '12:00', end: '09:00' }] }))).toBe('validation_failed')
    expect(reason(await h.fail('M22.A01', { calendarId: 'cal-legacy', expectedVersion: 1, windows: [] }))).toBe('invalid_state')
    await h.ok('M22.A01', { calendarId: k.id, expectedVersion: 1, windows: [] })
    expect(reason(await h.fail('M22.A01', { calendarId: k.id, expectedVersion: 1, windows: [] }))).toBe('version_conflict')
    expect(reason(await h.fail('M22.A01', { calendarId: 'nope', expectedVersion: 1, windows: [] }))).toBe('not_found')
  })

  c.smoke('M22.A02', 'returns the seeded weekly hours in order', async () => {
    const r = await h.ok('M22.A02', { calendarId: 'cal-sales-intro' })
    expect(r.windows).toHaveLength(10)
    expect(r.windows[0]).toEqual({ weekday: 1, start: '09:00', end: '12:00' })
    expect(await h.ok('M22.A02', { calendarId: 'cal-legacy' })).toMatchObject({ windows: [], timezone: 'UTC' })
  })
  c.invalid('M22.A02', 'missing id', {}, 'calendarId')
  it('M22.A02 unknown calendars are not_found', async () => {
    expect(reason(await h.fail('M22.A02', { calendarId: 'nope' }))).toBe('not_found')
  })

  c.smoke('M22.A03', 'adds an open window that creates slots on a closed day', async () => {
    const before = await h.ok('M22.A09', { calendarId: 'cal-support', from: '2026-01-11', days: 1 })
    expect(before.slots).toEqual([])
    const rule = await h.ok('M22.A03', { calendarId: 'cal-support', date: '2026-01-11', start: '10:00', end: '11:30', note: 'Sunday' })
    expect(rule).toMatchObject({ kind: 'open', startsAt: '2026-01-11T15:00:00.000Z', endsAt: '2026-01-11T16:30:00.000Z' })
    const after = await h.ok('M22.A09', { calendarId: 'cal-support', from: '2026-01-11', days: 1 })
    expect(after.slots.map((s: { startsAt: string }) => s.startsAt)).toEqual(['2026-01-11T15:00:00.000Z', '2026-01-11T15:45:00.000Z'].slice(0, 2))
  })
  c.invalid('M22.A03', 'bad date', { calendarId: 'a', date: '2026-02-30', start: '09:00', end: '10:00' }, 'date')
  it('M22.A03 rejects DST gap times, reversed windows and duplicates', async () => {
    const gap = await h.fail('M22.A03', { calendarId: 'cal-support', date: '2026-03-08', start: '02:30', end: '04:00' })
    expect(reason(gap)).toBe('validation_failed')
    expect(gap.message).toContain('daylight saving')
    expect(reason(await h.fail('M22.A03', { calendarId: 'cal-support', date: '2026-03-09', start: '10:00', end: '09:00' }))).toBe('validation_failed')
    await h.ok('M22.A03', { calendarId: 'cal-support', date: '2026-03-09', start: '09:00', end: '10:00' })
    expect(reason(await h.fail('M22.A03', { calendarId: 'cal-support', date: '2026-03-09', start: '09:00', end: '10:00' }))).toBe('conflict')
    expect(reason(await h.fail('M22.A03', { calendarId: 'cal-legacy', date: '2026-03-09', start: '09:00', end: '10:00' }))).toBe('invalid_state')
  })

  c.smoke('M22.A04', 'removes an open window and the row is gone', async () => {
    expect(await h.ok('M22.A04', { calendarId: 'cal-sales-intro', ruleId: 'ctr-sales-sat' })).toMatchObject({ id: 'ctr-sales-sat', kind: 'open' })
    expect(h.db.get("SELECT 1 AS x FROM calendar_time_rules WHERE id = 'ctr-sales-sat'")).toBeUndefined()
  })
  c.invalid('M22.A04', 'missing rule id', { calendarId: 'cal-sales-intro' }, 'ruleId')
  it('M22.A04 will not remove a block, a foreign rule or an unknown id', async () => {
    expect(reason(await h.fail('M22.A04', { calendarId: 'cal-sales-intro', ruleId: 'ctr-sales-block' }))).toBe('not_found')
    expect(reason(await h.fail('M22.A04', { calendarId: 'cal-support', ruleId: 'ctr-sales-sat' }))).toBe('not_found')
    expect(reason(await h.fail('M22.A04', { calendarId: 'cal-support', ruleId: 'nope' }))).toBe('not_found')
  })

  c.smoke('M22.A05', 'blocks a range, removes its slots and lists affected bookings', async () => {
    const r = await h.ok('M22.A05', { calendarId: 'cal-sales-intro', startsAt: '2026-01-06T14:00:00.000Z', endsAt: '2026-01-06T17:00:00.000Z', note: 'Offsite' })
    expect(r).toMatchObject({ kind: 'block', affectedBookedAppointmentIds: ['appt-sched-sales-1'], affectedBookedCount: 1 })
    const s = await h.ok('M22.A09', { calendarId: 'cal-sales-intro', from: '2026-01-06', days: 1 })
    expect(s.slots.every((x: { startsAt: string }) => x.startsAt >= '2026-01-06T17:00:00.000Z')).toBe(true)
    expect(h.db.get<{ status: string }>("SELECT status FROM appointments WHERE id = 'appt-sched-sales-1'")?.status).toBe('booked')
  })
  c.invalid('M22.A05', 'bad instant', { calendarId: 'a', startsAt: 'tomorrow', endsAt: '2026-01-06T17:00:00.000Z' }, 'startsAt')
  it('M22.A05 rejects reversed ranges', async () => {
    expect(reason(await h.fail('M22.A05', { calendarId: 'cal-support', startsAt: '2026-01-06T17:00:00.000Z', endsAt: '2026-01-06T16:00:00.000Z' }))).toBe('validation_failed')
  })

  c.smoke('M22.A06', 'removes a block so slots return', async () => {
    const day = { calendarId: 'cal-sales-intro', from: '2026-01-07', days: 1 }
    const before = (await h.ok('M22.A09', day)).slots.length
    await h.ok('M22.A06', { calendarId: 'cal-sales-intro', ruleId: 'ctr-sales-block' })
    expect((await h.ok('M22.A09', day)).slots.length).toBeGreaterThan(before)
    expect(reason(await h.fail('M22.A06', { calendarId: 'cal-sales-intro', ruleId: 'ctr-sales-block' }))).toBe('not_found')
  })
  c.invalid('M22.A06', 'missing calendar', { ruleId: 'x' }, 'calendarId')
  it('M22.A06 will not remove an open window', async () => {
    expect(reason(await h.fail('M22.A06', { calendarId: 'cal-sales-intro', ruleId: 'ctr-sales-sat' }))).toBe('not_found')
  })

  c.smoke('M22.A07', 'sets the notice and hides near slots', async () => {
    expect((await h.ok('M22.A07', { calendarId: 'cal-support', expectedVersion: 1, minutes: 1440 })).minNoticeMinutes).toBe(1440)
    const s = await h.ok('M22.A09', { calendarId: 'cal-support', from: '2026-01-05', days: 2 })
    expect(s.slots[0].startsAt >= '2026-01-06T09:00:00.000Z').toBe(true)
  })
  c.invalid('M22.A07', 'negative', { calendarId: 'a', expectedVersion: 1, minutes: -1 }, 'minutes')
  it('M22.A07 stale version conflicts', async () => {
    await h.ok('M22.A07', { calendarId: 'cal-support', expectedVersion: 1, minutes: 5 })
    expect(reason(await h.fail('M22.A07', { calendarId: 'cal-support', expectedVersion: 1, minutes: 6 }))).toBe('version_conflict')
  })

  c.smoke('M22.A08', 'sets the horizon and drops far slots', async () => {
    expect((await h.ok('M22.A08', { calendarId: 'cal-support', expectedVersion: 1, days: 2 })).maxHorizonDays).toBe(2)
    const s = await h.ok('M22.A09', { calendarId: 'cal-support', from: '2026-01-05', days: 14 })
    expect(s.slots.length).toBeGreaterThan(0)
    expect(s.slots.every((x: { startsAt: string }) => x.startsAt <= '2026-01-07T09:00:00.000Z')).toBe(true)
  })
  c.invalid('M22.A08', 'zero days', { calendarId: 'a', expectedVersion: 1, days: 0 }, 'days')
  it('M22.A08 refuses archived calendars', async () => {
    expect(reason(await h.fail('M22.A08', { calendarId: 'cal-legacy', expectedVersion: 1, days: 5 }))).toBe('invalid_state')
  })

  c.smoke('M22.A09', 'finds slots that honor hours, buffers, bookings and notice', async () => {
    const r = await h.ok('M22.A09', { calendarId: 'cal-sales-intro', from: '2026-01-06', days: 1, limit: 100 })
    const starts = r.slots.map((s: { startsAt: string }) => s.startsAt)
    expect(r.timezone).toBe('America/New_York')
    expect(starts[0]).toBe('2026-01-06T14:00:00.000Z') // 09:00 local
    // The 10:00 local booking (+10 minute after buffer) removes 10:00 and 10:30.
    expect(starts).not.toContain('2026-01-06T15:00:00.000Z')
    expect(starts).not.toContain('2026-01-06T15:30:00.000Z')
    expect(starts).toContain('2026-01-06T16:00:00.000Z')
    expect(starts).not.toContain('2026-01-06T17:00:00.000Z') // lunch gap 12:00-13:00 local
    expect(starts).toContain('2026-01-06T18:00:00.000Z')
    // The Wednesday block 13:00-14:00 local.
    const wed = await h.ok('M22.A09', { calendarId: 'cal-sales-intro', from: '2026-01-07', days: 1, limit: 100 })
    expect(wed.slots.map((s: { startsAt: string }) => s.startsAt)).not.toContain('2026-01-07T18:00:00.000Z')
    expect(wed.slots.map((s: { startsAt: string }) => s.startsAt)).toContain('2026-01-07T19:00:00.000Z')
    // The Saturday override.
    const sat = await h.ok('M22.A09', { calendarId: 'cal-sales-intro', from: '2026-01-10', days: 1 })
    expect(sat.slots[0].startsAt).toBe('2026-01-10T15:00:00.000Z')
  })
  c.invalid('M22.A09', 'too many days', { calendarId: 'a', from: '2026-01-05', days: 60 }, 'days')
  it('M22.A09 truncates, and rejects archived and unknown calendars', async () => {
    const r = await h.ok('M22.A09', { calendarId: 'cal-sales-intro', from: '2026-01-12', days: 7, limit: 3 })
    expect(r).toMatchObject({ truncated: true })
    expect(r.slots).toHaveLength(3)
    expect(reason(await h.fail('M22.A09', { calendarId: 'cal-legacy', from: '2026-01-12' }))).toBe('invalid_state')
    expect(reason(await h.fail('M22.A09', { calendarId: 'nope', from: '2026-01-12' }))).toBe('not_found')
  })

  c.smoke('M22.A10', 'reports appointment, block and outside-hours conflicts and ignores cancelled bookings', async () => {
    const booked = await h.ok('M22.A10', { calendarId: 'cal-sales-intro', startsAt: '2026-01-06T15:00:00.000Z', endsAt: '2026-01-06T15:30:00.000Z' })
    expect(booked).toMatchObject({ conflict: true, outsideHours: false, appointments: [{ id: 'appt-sched-sales-1' }] })
    const block = await h.ok('M22.A10', { calendarId: 'cal-sales-intro', startsAt: '2026-01-07T18:00:00.000Z', endsAt: '2026-01-07T18:30:00.000Z' })
    expect(block).toMatchObject({ conflict: true, blocks: [{ id: 'ctr-sales-block' }] })
    const night = await h.ok('M22.A10', { calendarId: 'cal-sales-intro', startsAt: '2026-01-06T03:00:00.000Z', endsAt: '2026-01-06T03:30:00.000Z' })
    expect(night).toMatchObject({ conflict: false, outsideHours: true })
    // The cancelled appointment on Thursday blocks nothing.
    const cancelled = await h.ok('M22.A10', { calendarId: 'cal-sales-intro', startsAt: '2026-01-08T16:00:00.000Z', endsAt: '2026-01-08T16:30:00.000Z' })
    expect(cancelled).toMatchObject({ conflict: false, appointments: [] })
    const ignore = await h.ok('M22.A10', { calendarId: 'cal-sales-intro', startsAt: '2026-01-06T15:00:00.000Z', endsAt: '2026-01-06T15:30:00.000Z', ignoreAppointmentId: 'appt-sched-sales-1' })
    expect(ignore.appointments).toEqual([])
    const byHost = await h.ok('M22.A10', { hostUserId: 'u-rep-cleo', startsAt: '2026-01-07T14:00:00.000Z', endsAt: '2026-01-07T14:45:00.000Z' })
    expect(byHost).toMatchObject({ conflict: true, appointments: [{ id: 'appt-sched-support-1' }] })
  })
  c.invalid('M22.A10', 'neither calendar nor host', { startsAt: '2026-01-06T15:00:00.000Z', endsAt: '2026-01-06T15:30:00.000Z' }, 'calendarId')
  it('M22.A10 rejects reversed ranges and unknown ids', async () => {
    expect(reason(await h.fail('M22.A10', { calendarId: 'cal-support', startsAt: '2026-01-06T16:00:00.000Z', endsAt: '2026-01-06T15:00:00.000Z' }))).toBe('validation_failed')
    expect(reason(await h.fail('M22.A10', { calendarId: 'nope', startsAt: '2026-01-06T15:00:00.000Z', endsAt: '2026-01-06T16:00:00.000Z' }))).toBe('not_found')
    expect(reason(await h.fail('M22.A10', { hostUserId: 'nope', startsAt: '2026-01-06T15:00:00.000Z', endsAt: '2026-01-06T16:00:00.000Z' }))).toBe('not_found')
  })

  c.complete()
})
