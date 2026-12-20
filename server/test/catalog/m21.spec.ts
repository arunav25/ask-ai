import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M21 Appointments', () => {
  const h = useHarness()
  const c = coverage('M21', h)
  // Seed clock: Mon 2026-01-05 09:00Z (04:00 New York). Sales calendar is open Mon-Fri 09-12 and 13-17 local.
  const book = (over: Record<string, unknown> = {}) =>
    h.ok('M21.A01', { contactId: 'contact-sarah-chen', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T14:00:00.000Z', title: 'Intro', ...over })
  const get = (appointmentId: string) => h.ok('M21.A02', { appointmentId })

  c.smoke('M21.A01', 'books a slot, adds the primary guest and M21.A02 reads it back', async () => {
    const a = await book({ attendeeContactIds: ['contact-unique-omar'] })
    expect(a).toMatchObject({ status: 'booked', calendarId: 'cal-sales-intro', hostUserId: 'u-rep-ana', endsAt: '2026-01-09T14:30:00.000Z', version: 1 })
    const g = await get(a.id)
    expect(g.attendees.map((x: { contactId: string }) => x.contactId).sort()).toEqual(['contact-sarah-chen', 'contact-unique-omar'])
    expect(g).toMatchObject({ calendarName: 'Sales intro calls', leadStatus: null })
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM appointments WHERE id = ? AND status = 'booked'", a.id)?.n).toBe(1)
  })
  c.invalid('M21.A01', 'bad instant', { contactId: 'a', calendarId: 'b', startsAt: 'soon' }, 'startsAt')
  it('M21.A01 rejects double booking, hours, notice, horizon, archived and unknown references', async () => {
    await book()
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T14:00:00.000Z' }))).toBe('conflict')
    // The 10 minute after buffer of the first booking makes 14:30 a conflict too.
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T14:30:00.000Z' }))).toBe('conflict')
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T03:00:00.000Z' }))).toBe('validation_failed')
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-05T09:30:00.000Z' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-06-01T14:00:00.000Z' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-legacy', startsAt: '2026-01-09T14:00:00.000Z' }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A01', { contactId: 'nope', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T15:00:00.000Z' }))).toBe('not_found')
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'nope', startsAt: '2026-01-09T15:00:00.000Z' }))).toBe('not_found')
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T15:00:00.000Z', leadId: 'nope' }))).toBe('not_found')
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-unique-omar', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T15:00:00.000Z', hostUserId: 'u-rep-dev' }))).toBe('invalid_reference')
  })
  it('M21.A01 books a freed slot after cancel, and archived contacts are refused', async () => {
    const a = await book()
    await h.ok('M21.A05', { appointmentId: a.id, expectedVersion: 1, reason: 'moved' })
    expect((await book({ contactId: 'contact-unique-omar' })).status).toBe('booked')
    h.db.run("UPDATE contacts SET archived = 1 WHERE id = 'contact-sarah-okafor'")
    expect(reason(await h.fail('M21.A01', { contactId: 'contact-sarah-okafor', calendarId: 'cal-sales-intro', startsAt: '2026-01-12T15:00:00.000Z' }))).toBe('invalid_state')
  })

  c.smoke('M21.A02', 'returns attendees, calendar and lead status of a seeded appointment', async () => {
    const g = await get('appt-j3-booked-1')
    expect(g).toMatchObject({ status: 'booked', leadId: 'lead-j3-booked-1', leadStatus: 'new', calendarName: 'Sales intro calls' })
    expect(g.attendees).toEqual([expect.objectContaining({ contactId: 'contact-j3-booked-1', name: 'Liam Ortega', role: 'guest' })])
  })
  c.invalid('M21.A02', 'missing id', {}, 'appointmentId')
  it('M21.A02 unknown and other-workspace ids are not_found', async () => {
    expect(reason(await h.fail('M21.A02', { appointmentId: 'nope' }))).toBe('not_found')
    expect((await h.run('M21.A02', { appointmentId: 'appt-j3-booked-1' }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M21.A03', 'filters by status, host, contact and local date range; empty is an empty page', async () => {
    const booked = await h.ok('M21.A03', { calendarId: 'cal-support' })
    expect(booked.items.map((x: { id: string }) => x.id)).toEqual(['appt-sched-support-1'])
    expect((await h.ok('M21.A03', { contactId: 'contact-sarah-chen', status: 'cancelled' })).items.map((x: { id: string }) => x.id)).toEqual(['appt-sched-cancelled'])
    // Half-open local range [2026-01-06, 2026-01-07): Tuesday in New York.
    expect((await h.ok('M21.A03', { from: '2026-01-06', to: '2026-01-07' })).items.map((x: { id: string }) => x.id)).toEqual(['appt-sched-sales-1'])
    expect(await h.ok('M21.A03', { hostUserId: 'u-mgr-fay' })).toMatchObject({ items: [], total: 0 })
  })
  c.invalid('M21.A03', 'bad date', { from: '01/06/2026' }, 'from')
  it('M21.A03 ids mode reports leads with an active booking and ignores cancelled and completed ones', async () => {
    const leadIds = ['lead-j3-unbooked-1', 'lead-j3-booked-1', 'lead-j3-booked-2', 'lead-j3-cancelled-only-1', 'lead-j3-cancelled-only-2', 'lead-j3-completed-1']
    const r = await h.ok('M21.A03', { leadIds, activeOnly: true, mode: 'ids' })
    expect(r.leadIdsWithActive.sort()).toEqual(['lead-j3-booked-1', 'lead-j3-booked-2'])
    expect(r.ids.sort()).toEqual(['appt-j3-booked-1', 'appt-j3-booked-2'])
    expect(r.items).toEqual([])
    const all = await h.ok('M21.A03', { leadIds, mode: 'ids' })
    expect(all.total).toBe(5)
    expect(reason(await h.fail('M21.A03', { activeOnly: true, status: 'cancelled' }))).toBe('validation_failed')
    expect(reason(await h.fail('M21.A03', { from: '2026-01-07', to: '2026-01-06' }))).toBe('validation_failed')
  })

  c.smoke('M21.A04', 'moves a booking, frees the old slot and takes the new one', async () => {
    const a = await book()
    const m = await h.ok('M21.A04', { appointmentId: a.id, expectedVersion: 1, startsAt: '2026-01-09T16:00:00.000Z' })
    expect(m).toMatchObject({ startsAt: '2026-01-09T16:00:00.000Z', endsAt: '2026-01-09T16:30:00.000Z', version: 2 })
    const free = (await h.ok('M22.A09', { calendarId: 'cal-sales-intro', from: '2026-01-09', days: 1, limit: 100 })).slots.map((s: { startsAt: string }) => s.startsAt)
    expect(free).toContain('2026-01-09T14:00:00.000Z')
    expect(free).not.toContain('2026-01-09T16:00:00.000Z')
    expect((await get(a.id)).startsAt).toBe('2026-01-09T16:00:00.000Z')
  })
  c.invalid('M21.A04', 'missing version', { appointmentId: 'a', startsAt: '2026-01-09T16:00:00.000Z' }, 'expectedVersion')
  it('M21.A04 rejects conflicts, stale versions, cancelled appointments and unavailable times', async () => {
    const a = await book()
    await book({ contactId: 'contact-unique-omar', startsAt: '2026-01-09T16:00:00.000Z' })
    expect(reason(await h.fail('M21.A04', { appointmentId: a.id, expectedVersion: 1, startsAt: '2026-01-09T16:00:00.000Z' }))).toBe('conflict')
    expect(reason(await h.fail('M21.A04', { appointmentId: a.id, expectedVersion: 1, startsAt: '2026-01-09T03:00:00.000Z' }))).toBe('validation_failed')
    expect(reason(await h.fail('M21.A04', { appointmentId: a.id, expectedVersion: 7, startsAt: '2026-01-09T15:00:00.000Z' }))).toBe('version_conflict')
    expect(reason(await h.fail('M21.A04', { appointmentId: 'appt-sched-cancelled', expectedVersion: 1, startsAt: '2026-01-09T15:00:00.000Z' }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A04', { appointmentId: 'nope', expectedVersion: 1, startsAt: '2026-01-09T15:00:00.000Z' }))).toBe('not_found')
    // Moving by less than its own length is fine: it does not conflict with itself.
    expect((await h.ok('M21.A04', { appointmentId: a.id, expectedVersion: 1, startsAt: '2026-01-09T14:15:00.000Z' })).startsAt).toBe('2026-01-09T14:15:00.000Z')
  })

  c.smoke('M21.A05', 'cancels with a reason and frees the slot', async () => {
    const a = await book()
    const x = await h.ok('M21.A05', { appointmentId: a.id, expectedVersion: 1, reason: 'Customer asked' })
    expect(x).toMatchObject({ status: 'cancelled', cancelledReason: 'Customer asked', version: 2 })
    expect((await get(a.id)).status).toBe('cancelled')
    const c2 = await h.ok('M22.A10', { calendarId: 'cal-sales-intro', startsAt: a.startsAt, endsAt: a.endsAt })
    expect(c2.conflict).toBe(false)
  })
  c.invalid('M21.A05', 'missing reason', { appointmentId: 'a', expectedVersion: 1 }, 'reason')
  it('M21.A05 refuses repeats, completed ones and stale versions', async () => {
    expect(reason(await h.fail('M21.A05', { appointmentId: 'appt-sched-cancelled', expectedVersion: 1, reason: 'x' }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A05', { appointmentId: 'appt-sched-done', expectedVersion: 1, reason: 'x' }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A05', { appointmentId: 'appt-sched-sales-1', expectedVersion: 3, reason: 'x' }))).toBe('version_conflict')
    expect(reason(await h.fail('M21.A05', { appointmentId: 'nope', expectedVersion: 1, reason: 'x' }))).toBe('not_found')
  })

  c.smoke('M21.A06', 'hands a booking to a free host', async () => {
    const m = await h.ok('M21.A06', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, hostUserId: 'u-rep-ben' })
    expect(m).toMatchObject({ hostUserId: 'u-rep-ben', version: 2 })
    expect((await get('appt-sched-sales-1')).hostUserId).toBe('u-rep-ben')
  })
  c.invalid('M21.A06', 'missing host', { appointmentId: 'a', expectedVersion: 1 }, 'hostUserId')
  it('M21.A06 rejects a busy, inactive or unknown host and a cancelled appointment', async () => {
    expect(reason(await h.fail('M21.A06', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, hostUserId: 'u-rep-dev' }))).toBe('invalid_reference')
    expect(reason(await h.fail('M21.A06', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, hostUserId: 'nope' }))).toBe('invalid_reference')
    expect(reason(await h.fail('M21.A06', { appointmentId: 'appt-sched-cancelled', expectedVersion: 1, hostUserId: 'u-rep-ben' }))).toBe('invalid_state')
  })
  it('M21.A06 conflicts when the new host is already booked then', async () => {
    h.db.run("INSERT INTO appointments (id, workspace_id, version, created_at, updated_at, contact_id, rep_id, status, starts_at, ends_at, calendar_id) VALUES ('appt-busy', 'default', 1, 'x', 'x', 'contact-sarah-chen', 'u-rep-ben', 'booked', '2026-01-06T15:10:00.000Z', '2026-01-06T15:40:00.000Z', 'cal-sales-intro')")
    expect(reason(await h.fail('M21.A06', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, hostUserId: 'u-rep-ben' }))).toBe('conflict')
  })

  c.smoke('M21.A07', 'adds a guest and the count and version change', async () => {
    const r = await h.ok('M21.A07', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: 'contact-unique-omar' })
    expect(r).toMatchObject({ attendeeCount: 3, appointmentVersion: 2, attendee: { contactId: 'contact-unique-omar', role: 'guest', attendance: 'invited' } })
    expect((await get('appt-sched-sales-1')).attendees).toHaveLength(3)
  })
  c.invalid('M21.A07', 'missing contact', { appointmentId: 'a', expectedVersion: 1 }, 'contactId')
  it('M21.A07 rejects duplicates, archived contacts, cancelled appointments and the 20 guest limit', async () => {
    expect(reason(await h.fail('M21.A07', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: 'contact-sarah-chen' }))).toBe('conflict')
    expect(reason(await h.fail('M21.A07', { appointmentId: 'appt-sched-cancelled', expectedVersion: 1, contactId: 'contact-unique-omar' }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A07', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: 'nope' }))).toBe('not_found')
    h.db.run("UPDATE contacts SET archived = 1 WHERE id = 'contact-unique-omar'")
    expect(reason(await h.fail('M21.A07', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: 'contact-unique-omar' }))).toBe('invalid_state')
    const ids = h.db.all<{ id: string }>("SELECT id FROM contacts WHERE archived = 0 AND id NOT IN ('contact-sarah-okafor', 'contact-sarah-chen') ORDER BY id LIMIT 30").map((x) => x.id)
    let v = 1
    let added = 2
    for (const id of ids) {
      if (added >= 20) break
      const r = await h.ok('M21.A07', { appointmentId: 'appt-sched-sales-1', expectedVersion: v, contactId: id })
      v = r.appointmentVersion
      added = r.attendeeCount
    }
    const extra = ids.find((id) => !h.db.get("SELECT 1 AS x FROM appointment_attendees WHERE appointment_id = 'appt-sched-sales-1' AND contact_id = ?", id))!
    expect(reason(await h.fail('M21.A07', { appointmentId: 'appt-sched-sales-1', expectedVersion: v, contactId: extra }))).toBe('limit_exceeded')
  })

  c.smoke('M21.A08', 'removes a guest but never the primary contact or the last guest', async () => {
    const r = await h.ok('M21.A08', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: 'contact-sarah-chen' })
    expect(r).toMatchObject({ removedContactId: 'contact-sarah-chen', attendeeCount: 1, appointmentVersion: 2 })
    expect((await get('appt-sched-sales-1')).attendees.map((x: { contactId: string }) => x.contactId)).toEqual(['contact-sarah-okafor'])
    expect(reason(await h.fail('M21.A08', { appointmentId: 'appt-sched-sales-1', expectedVersion: 2, contactId: 'contact-sarah-okafor' }))).toBe('precondition_failed')
  })
  c.invalid('M21.A08', 'missing contact', { appointmentId: 'a', expectedVersion: 1 }, 'contactId')
  it('M21.A08 refuses the primary contact and unknown attendees', async () => {
    expect(reason(await h.fail('M21.A08', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: 'contact-sarah-okafor' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M21.A08', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1, contactId: 'contact-unique-omar' }))).toBe('not_found')
  })

  c.smoke('M21.A09', 'marks a no-show on a started appointment', async () => {
    const r = await h.ok('M21.A09', { appointmentId: 'appt-sched-noshow', contactId: 'contact-unique-omar', expectedVersion: 1 })
    expect(r.attendee).toMatchObject({ attendance: 'no_show' })
    expect(h.db.get<{ attendance: string }>("SELECT attendance FROM appointment_attendees WHERE appointment_id = 'appt-sched-noshow'")?.attendance).toBe('no_show')
  })
  c.invalid('M21.A09', 'missing version', { appointmentId: 'a', contactId: 'b' }, 'expectedVersion')
  it('M21.A09 refuses future and cancelled appointments and non-attendees', async () => {
    expect(reason(await h.fail('M21.A09', { appointmentId: 'appt-sched-sales-1', contactId: 'contact-sarah-okafor', expectedVersion: 1 }))).toBe('precondition_failed')
    expect(reason(await h.fail('M21.A09', { appointmentId: 'appt-sched-cancelled', contactId: 'contact-sarah-chen', expectedVersion: 1 }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A09', { appointmentId: 'appt-sched-noshow', contactId: 'contact-sarah-chen', expectedVersion: 1 }))).toBe('not_found')
  })

  c.smoke('M21.A10', 'completes a started appointment and invited guests attend', async () => {
    const r = await h.ok('M21.A10', { appointmentId: 'appt-j3-booked-1', expectedVersion: 1 })
    expect(r).toMatchObject({ status: 'completed', completedAt: '2026-01-05T09:00:00.000Z' })
    expect((await get('appt-j3-booked-1')).attendees[0].attendance).toBe('attended')
    const s = await h.ok('M21.A03', { leadIds: ['lead-j3-booked-1'], activeOnly: true, mode: 'ids' })
    expect(s.leadIdsWithActive).toEqual([])
  })
  c.invalid('M21.A10', 'missing id', { expectedVersion: 1 }, 'appointmentId')
  it('M21.A10 refuses future, cancelled and already completed appointments', async () => {
    expect(reason(await h.fail('M21.A10', { appointmentId: 'appt-sched-sales-1', expectedVersion: 1 }))).toBe('precondition_failed')
    expect(reason(await h.fail('M21.A10', { appointmentId: 'appt-sched-cancelled', expectedVersion: 1 }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A10', { appointmentId: 'appt-sched-done', expectedVersion: 1 }))).toBe('invalid_state')
    expect(reason(await h.fail('M21.A10', { appointmentId: 'appt-j3-booked-1', expectedVersion: 9 }))).toBe('version_conflict')
  })

  c.complete()
})
