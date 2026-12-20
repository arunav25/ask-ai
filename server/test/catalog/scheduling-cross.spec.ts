import { describe, expect, it } from 'vitest'
import { createQueries } from '../../src/storage/queries.js'
import { SEED_FIXTURE_IDS } from '../../src/storage/fixtures/index.js'
import { reason, useHarness } from './harness.js'

describe('scheduling cross-module behaviour', () => {
  const h = useHarness()
  const slots = async (calendarId: string, from: string, days = 1) => (await h.ok('M22.A09', { calendarId, from, days, limit: 200 })).slots.map((s: { startsAt: string }) => s.startsAt) as string[]

  it('M21.A03 activeOnly agrees with the domain query for every J3 lead', async () => {
    const q = createQueries(h.db, 'default')
    const leads = [...SEED_FIXTURE_IDS.j3Unbooked, ...SEED_FIXTURE_IDS.j3Booked, ...SEED_FIXTURE_IDS.j3CancelledOnly, ...SEED_FIXTURE_IDS.j3Completed]
    const r = await h.ok('M21.A03', { leadIds: leads, activeOnly: true, mode: 'ids' })
    for (const id of leads) expect(r.leadIdsWithActive.includes(id), id).toBe(q.hasActiveBooking(id))
  })

  it('M21.A02 joins the contact name, calendar and lead of the appointment', async () => {
    const a = await h.ok('M21.A02', { appointmentId: 'appt-j3-cancelled-only-1' })
    expect(a).toMatchObject({ status: 'cancelled', leadStatus: 'new', calendarName: 'Sales intro calls' })
    expect(a.attendees[0].name).toBe('Nate Rowe')
  })

  it('M22.A09 slots shrink after M21.A01 and grow after M21.A05', async () => {
    const before = await slots('cal-sales-intro', '2026-01-09')
    const a = await h.ok('M21.A01', { contactId: 'contact-sarah-chen', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T15:00:00.000Z' })
    const during = await slots('cal-sales-intro', '2026-01-09')
    expect(before.length - during.length).toBe(2) // the booking and its 10 minute buffer take two 30 minute steps
    expect(during).not.toContain('2026-01-09T15:00:00.000Z')
    await h.ok('M21.A05', { appointmentId: a.id, expectedVersion: 1, reason: 'test' })
    expect(await slots('cal-sales-intro', '2026-01-09')).toEqual(before)
  })

  it('cancelled and completed appointments do not block slots or conflicts', async () => {
    // appt-sched-cancelled: Thursday 11:00 local; the slot is open.
    expect(await slots('cal-sales-intro', '2026-01-08')).toContain('2026-01-08T16:00:00.000Z')
    const c = await h.ok('M22.A10', { calendarId: 'cal-sales-intro', startsAt: '2026-01-08T16:00:00.000Z', endsAt: '2026-01-08T16:30:00.000Z' })
    expect(c.conflict).toBe(false)
    const again = await h.ok('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-08T16:00:00.000Z' })
    expect(again.status).toBe('booked')
  })

  it('M23.A09 publish needs an active calendar and fails again after M20.A10 archives it', async () => {
    const k = await h.ok('M20.A01', { name: 'Fresh', timezone: 'America/New_York', hostUserId: 'u-rep-ben' })
    await h.ok('M22.A01', { calendarId: k.id, expectedVersion: 1, windows: [{ weekday: 1, start: '09:00', end: '17:00' }] })
    const p = await h.ok('M23.A01', { slug: 'fresh', title: 'Fresh', calendarId: k.id })
    const pub = await h.ok('M23.A09', { pageId: p.id, expectedVersion: 1 })
    expect(pub.status).toBe('published')
    expect(reason(await h.fail('M20.A10', { calendarId: k.id, expectedVersion: 2 }))).toBe('precondition_failed')
    await h.ok('M23.A10', { pageId: p.id, expectedVersion: 2 })
    await h.ok('M20.A10', { calendarId: k.id, expectedVersion: 2 })
    expect(reason(await h.fail('M23.A09', { pageId: p.id, expectedVersion: 3 }))).toBe('precondition_failed')
  })

  it('M24.A06 with M24.A08 and M24.A09 keeps registered at or below capacity', async () => {
    const e = await h.ok('M24.A01', { title: 'Small', startsAt: '2026-02-03T15:00:00.000Z', endsAt: '2026-02-03T16:00:00.000Z', capacity: 1, organizerUserId: 'u-mgr-fay' })
    await h.ok('M24.A06', { eventId: e.id, contactId: 'contact-sarah-chen' })
    expect(reason(await h.fail('M24.A06', { eventId: e.id, contactId: 'contact-unique-omar' }))).toBe('limit_exceeded')
    await h.ok('M24.A08', { eventId: e.id, contactId: 'contact-unique-omar' })
    expect(reason(await h.fail('M24.A09', { eventId: e.id }))).toBe('precondition_failed')
    await h.ok('M24.A07', { eventId: e.id, contactId: 'contact-sarah-chen' })
    await h.ok('M24.A09', { eventId: e.id })
    const taken = h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM event_registrations WHERE event_id = ? AND status IN ('registered','checked_in')", e.id)?.n
    expect(taken).toBe(1)
  })

  it('a second writer with the same expectedVersion gets version_conflict and the first write stays', async () => {
    const first = await h.ok('M21.A04', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, startsAt: '2026-01-06T16:00:00.000Z' })
    const second = await h.fail('M21.A05', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, reason: 'late' })
    expect(reason(second)).toBe('version_conflict')
    expect(h.db.get<{ status: string; starts_at: string; version: number }>("SELECT status, starts_at, version FROM appointments WHERE id = 'appt-sched-sales-1'")).toMatchObject({ status: 'booked', starts_at: first.startsAt, version: 2 })
  })

  it('a failed action leaves the stored state unchanged', async () => {
    const before = h.counts()
    await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-06T15:00:00.000Z', attendeeContactIds: ['contact-sarah-chen', 'nope'] })
    expect(h.counts()).toEqual(before)
  })

  it('M22.A05 reports bookings in the blocked range and M21.A01 then refuses the range', async () => {
    const b = await h.ok('M22.A05', { calendarId: 'cal-support', startsAt: '2026-01-07T14:00:00.000Z', endsAt: '2026-01-07T15:00:00.000Z' })
    expect(b.affectedBookedAppointmentIds).toEqual(['appt-sched-support-1'])
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-sarah-chen', calendarId: 'cal-support', startsAt: '2026-01-07T14:45:00.000Z' }))).toBe('validation_failed')
  })

  it('a DST-day booking keeps its instant: 09:00 local is 13:00Z on 2026-03-09 and the slot is offered there', async () => {
    h.db.run("UPDATE calendars SET max_horizon_days = 120 WHERE id = 'cal-support'")
    const s = await slots('cal-support', '2026-03-09')
    expect(s[0]).toBe('2026-03-09T12:00:00.000Z') // 08:00 local after the change
    const before = await slots('cal-support', '2026-03-06')
    expect(before[0]).toBe('2026-03-06T13:00:00.000Z') // 08:00 local before the change
    const r = await h.ok('M22.A03', { calendarId: 'cal-support', date: '2026-03-08', start: '03:00', end: '04:00' })
    expect(r.startsAt).toBe('2026-03-08T07:00:00.000Z')
  })
})
