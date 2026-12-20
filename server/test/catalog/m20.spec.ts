import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M20 Calendars', () => {
  const h = useHarness()
  const c = coverage('M20', h)
  const create = (over: Record<string, unknown> = {}) => h.ok('M20.A01', { name: 'Demo calls', timezone: 'America/Chicago', hostUserId: 'u-rep-ben', ...over })
  const get = (calendarId: string) => h.ok('M20.A02', { calendarId })

  c.smoke('M20.A01', 'creates an active calendar that M20.A02 reads back', async () => {
    const cal = await create({ durationMinutes: 45, visibility: 'team' })
    expect(cal).toMatchObject({ name: 'Demo calls', status: 'active', version: 1, durationMinutes: 45, visibility: 'team', hostUserId: 'u-rep-ben' })
    expect(await get(cal.id)).toMatchObject({ name: 'Demo calls', timezone: 'America/Chicago', weeklyWindowCount: 0, futureBookedCount: 0 })
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM calendars WHERE name = 'Demo calls'")?.n).toBe(1)
  })
  c.invalid('M20.A01', 'blank name', { name: '', timezone: 'UTC', hostUserId: 'u-rep-ben' }, 'name')
  it('M20.A01 rejects unknown time zones, unknown or inactive hosts and duplicate names', async () => {
    const tz = await h.fail('M20.A01', { name: 'X', timezone: 'Mars/Base', hostUserId: 'u-rep-ben' })
    expect(reason(tz)).toBe('validation_failed')
    expect(tz.message).toContain('time zone')
    expect(reason(await h.fail('M20.A01', { name: 'X', timezone: 'UTC', hostUserId: 'nope' }))).toBe('invalid_reference')
    expect(reason(await h.fail('M20.A01', { name: 'X', timezone: 'UTC', hostUserId: 'u-rep-dev' }))).toBe('invalid_reference')
    expect(reason(await h.fail('M20.A01', { name: 'Sales intro calls', timezone: 'UTC', hostUserId: 'u-rep-ben' }))).toBe('conflict')
  })

  c.smoke('M20.A02', 'reads the seeded sales calendar with window and booking counts', async () => {
    expect(await get('cal-sales-intro')).toMatchObject({ name: 'Sales intro calls', hostUserId: 'u-rep-ana', bufferAfterMinutes: 10, weeklyWindowCount: 10, futureBookedCount: 3, status: 'active' })
  })
  c.invalid('M20.A02', 'missing id', {}, 'calendarId')
  it('M20.A02 unknown and other-workspace calendars are not_found', async () => {
    expect(reason(await h.fail('M20.A02', { calendarId: 'nope' }))).toBe('not_found')
    const r = await h.run('M20.A02', { calendarId: 'cal-sales-intro' }, h.otherWorkspace())
    expect(r.ok).toBe(false)
  })

  c.smoke('M20.A03', 'lists and filters calendars; an empty filter is an empty page', async () => {
    const all = await h.ok('M20.A03', {})
    expect(all.items.map((x: { id: string }) => x.id).sort()).toEqual(['cal-legacy', 'cal-sales-intro', 'cal-support'])
    expect((await h.ok('M20.A03', { status: 'archived' })).items.map((x: { id: string }) => x.id)).toEqual(['cal-legacy'])
    expect((await h.ok('M20.A03', { hostUserId: 'u-rep-cleo' })).items.map((x: { id: string }) => x.id)).toEqual(['cal-support'])
    expect(await h.ok('M20.A03', { hostUserId: 'u-mgr-fay' })).toMatchObject({ items: [], total: 0 })
  })
  c.invalid('M20.A03', 'unknown status', { status: 'gone' }, 'status')

  c.smoke('M20.A04', 'renames a calendar and bumps the version', async () => {
    const cal = await create()
    const u = await h.ok('M20.A04', { calendarId: cal.id, expectedVersion: 1, name: 'Renamed', description: 'New text' })
    expect(u).toMatchObject({ name: 'Renamed', description: 'New text', version: 2 })
    expect(await get(cal.id)).toMatchObject({ name: 'Renamed', version: 2 })
  })
  c.invalid('M20.A04', 'no change given', { calendarId: 'a', expectedVersion: 1 }, 'name')
  it('M20.A04 stale version, archived calendar and duplicate name', async () => {
    const cal = await create()
    await h.ok('M20.A04', { calendarId: cal.id, expectedVersion: 1, name: 'One' })
    expect(reason(await h.fail('M20.A04', { calendarId: cal.id, expectedVersion: 1, name: 'Two' }))).toBe('version_conflict')
    expect(reason(await h.fail('M20.A04', { calendarId: cal.id, expectedVersion: 2, name: 'Support sessions' }))).toBe('conflict')
    expect(reason(await h.fail('M20.A04', { calendarId: 'cal-legacy', expectedVersion: 1, name: 'Z' }))).toBe('invalid_state')
    expect(reason(await h.fail('M20.A04', { calendarId: 'nope', expectedVersion: 1, name: 'Z' }))).toBe('not_found')
  })

  c.smoke('M20.A05', 'changes the zone and keeps appointment instants', async () => {
    const before = h.db.get<{ starts_at: string }>("SELECT starts_at FROM appointments WHERE id = 'appt-sched-sales-1'")!.starts_at
    const u = await h.ok('M20.A05', { calendarId: 'cal-sales-intro', expectedVersion: 1, timezone: 'Europe/London' })
    expect(u).toMatchObject({ timezone: 'Europe/London', futureBookedCount: 3, version: 2 })
    expect(h.db.get<{ starts_at: string }>("SELECT starts_at FROM appointments WHERE id = 'appt-sched-sales-1'")!.starts_at).toBe(before)
    expect((await get('cal-sales-intro')).timezone).toBe('Europe/London')
  })
  c.invalid('M20.A05', 'missing version', { calendarId: 'cal-sales-intro', timezone: 'UTC' }, 'expectedVersion')
  it('M20.A05 rejects an unknown zone', async () => {
    expect(reason(await h.fail('M20.A05', { calendarId: 'cal-sales-intro', expectedVersion: 1, timezone: 'Nowhere/Land' }))).toBe('validation_failed')
  })

  c.smoke('M20.A06', 'assigns a new default host without touching booked appointments', async () => {
    const u = await h.ok('M20.A06', { calendarId: 'cal-sales-intro', expectedVersion: 1, hostUserId: 'u-rep-ben' })
    expect(u).toMatchObject({ hostUserId: 'u-rep-ben', futureBookedCount: 3 })
    expect(h.db.get<{ rep_id: string }>("SELECT rep_id FROM appointments WHERE id = 'appt-sched-sales-1'")!.rep_id).toBe('u-rep-ana')
    expect((await get('cal-sales-intro')).hostUserId).toBe('u-rep-ben')
  })
  c.invalid('M20.A06', 'missing host', { calendarId: 'cal-sales-intro', expectedVersion: 1 }, 'hostUserId')
  it('M20.A06 rejects unknown and inactive hosts', async () => {
    expect(reason(await h.fail('M20.A06', { calendarId: 'cal-sales-intro', expectedVersion: 1, hostUserId: 'nope' }))).toBe('invalid_reference')
    expect(reason(await h.fail('M20.A06', { calendarId: 'cal-sales-intro', expectedVersion: 1, hostUserId: 'u-rep-dev' }))).toBe('invalid_reference')
  })

  c.smoke('M20.A07', 'sets the duration, which M22.A09 uses for slots', async () => {
    const u = await h.ok('M20.A07', { calendarId: 'cal-sales-intro', expectedVersion: 1, durationMinutes: 60 })
    expect(u.durationMinutes).toBe(60)
    const s = await h.ok('M22.A09', { calendarId: 'cal-sales-intro', from: '2026-01-09' })
    expect(s.slots[0]).toMatchObject({ startsAt: '2026-01-09T14:00:00.000Z', endsAt: '2026-01-09T15:00:00.000Z' })
  })
  c.invalid('M20.A07', 'too short', { calendarId: 'a', expectedVersion: 1, durationMinutes: 3 }, 'durationMinutes')
  it('M20.A07 refuses an archived calendar', async () => {
    expect(reason(await h.fail('M20.A07', { calendarId: 'cal-legacy', expectedVersion: 1, durationMinutes: 30 }))).toBe('invalid_state')
  })

  c.smoke('M20.A08', 'sets before and after buffers', async () => {
    const u = await h.ok('M20.A08', { calendarId: 'cal-support', expectedVersion: 1, bufferBeforeMinutes: 15, bufferAfterMinutes: 20 })
    expect(u).toMatchObject({ bufferBeforeMinutes: 15, bufferAfterMinutes: 20, version: 2 })
    expect(await get('cal-support')).toMatchObject({ bufferBeforeMinutes: 15, bufferAfterMinutes: 20 })
  })
  c.invalid('M20.A08', 'buffer too large', { calendarId: 'a', expectedVersion: 1, bufferBeforeMinutes: 500, bufferAfterMinutes: 0 }, 'bufferBeforeMinutes')

  c.smoke('M20.A09', 'sets the visibility', async () => {
    expect(await h.ok('M20.A09', { calendarId: 'cal-sales-intro', expectedVersion: 1, visibility: 'private' })).toMatchObject({ visibility: 'private' })
    expect((await get('cal-sales-intro')).visibility).toBe('private')
  })
  c.invalid('M20.A09', 'unknown visibility', { calendarId: 'a', expectedVersion: 1, visibility: 'secret' }, 'visibility')
  it('M20.A09 stale version conflicts', async () => {
    await h.ok('M20.A09', { calendarId: 'cal-support', expectedVersion: 1, visibility: 'public' })
    expect(reason(await h.fail('M20.A09', { calendarId: 'cal-support', expectedVersion: 1, visibility: 'private' }))).toBe('version_conflict')
  })

  c.smoke('M20.A10', 'archives a calendar with no future bookings', async () => {
    const cal = await create()
    expect(await h.ok('M20.A10', { calendarId: cal.id, expectedVersion: 1 })).toMatchObject({ status: 'archived' })
    expect((await get(cal.id)).status).toBe('archived')
    expect(reason(await h.fail('M20.A10', { calendarId: cal.id, expectedVersion: 2 }))).toBe('invalid_state')
  })
  c.invalid('M20.A10', 'missing version', { calendarId: 'cal-support' }, 'expectedVersion')
  it('M20.A10 is blocked by future bookings and published pages, and cancelled bookings do not block', async () => {
    const blocked = await h.fail('M20.A10', { calendarId: 'cal-sales-intro', expectedVersion: 1 })
    expect(reason(blocked)).toBe('precondition_failed')
    expect(blocked.message).toContain('3 future booked')
    for (const appointmentId of ['appt-sched-sales-1', 'appt-j4-booked-fb', 'appt-j4-booked-replied']) await h.ok('M21.A05', { appointmentId, expectedVersion: 1, reason: 'test' })
    const pages = await h.fail('M20.A10', { calendarId: 'cal-sales-intro', expectedVersion: 1 })
    expect(pages.message).toContain('published booking page')
    await h.ok('M23.A10', { pageId: 'bp-discovery', expectedVersion: 1 })
    expect((await h.ok('M20.A10', { calendarId: 'cal-sales-intro', expectedVersion: 1 })).status).toBe('archived')
  })

  c.complete()
})
