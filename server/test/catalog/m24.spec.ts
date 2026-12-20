import { describe, expect, it } from 'vitest'
import { coverage, reason, useHarness } from './harness.js'

describe('M24 Events', () => {
  const h = useHarness()
  const c = coverage('M24', h)
  const FULL = 'evt-webinar-full'
  const OPEN = 'evt-workshop-open'
  const get = (eventId: string) => h.ok('M24.A02', { eventId })
  const create = (over: Record<string, unknown> = {}) =>
    h.ok('M24.A01', { title: 'Demo day', startsAt: '2026-02-03T15:00:00.000Z', endsAt: '2026-02-03T16:00:00.000Z', capacity: 2, organizerUserId: 'u-mgr-fay', ...over })

  c.smoke('M24.A01', 'creates a scheduled event that M24.A02 reads back', async () => {
    const e = await create({ location: 'Room 1' })
    expect(e).toMatchObject({ status: 'scheduled', capacity: 2, version: 1, location: 'Room 1' })
    expect(await get(e.id)).toMatchObject({ title: 'Demo day', counts: { registered: 0, checkedIn: 0, waitlisted: 0, seatsLeft: 2 } })
    expect((await create({ title: 'Draft', status: 'draft' })).status).toBe('draft')
  })
  c.invalid('M24.A01', 'zero capacity', { title: 'T', startsAt: '2026-02-03T15:00:00.000Z', endsAt: '2026-02-03T16:00:00.000Z', capacity: 0, organizerUserId: 'u-mgr-fay' }, 'capacity')
  it('M24.A01 rejects reversed times and bad organizers', async () => {
    expect(reason(await h.fail('M24.A01', { title: 'T', startsAt: '2026-02-03T16:00:00.000Z', endsAt: '2026-02-03T15:00:00.000Z', capacity: 1, organizerUserId: 'u-mgr-fay' }))).toBe('validation_failed')
    expect(reason(await h.fail('M24.A01', { title: 'T', startsAt: '2026-02-03T15:00:00.000Z', endsAt: '2026-02-03T16:00:00.000Z', capacity: 1, organizerUserId: 'nope' }))).toBe('invalid_reference')
    expect(reason(await h.fail('M24.A01', { title: 'T', startsAt: '2026-02-03T15:00:00.000Z', endsAt: '2026-02-03T16:00:00.000Z', capacity: 1, organizerUserId: 'u-rep-dev' }))).toBe('invalid_reference')
  })

  c.smoke('M24.A02', 'counts registered, checked-in and waitlisted from stored rows', async () => {
    expect(await get(FULL)).toMatchObject({ capacity: 3, counts: { registered: 3, checkedIn: 0, waitlisted: 2, seatsLeft: 0 } })
    expect(await get(OPEN)).toMatchObject({ counts: { registered: 3, checkedIn: 1, waitlisted: 0, seatsLeft: 6 } })
    expect((await get('evt-cancelled')).status).toBe('cancelled')
  })
  c.invalid('M24.A02', 'missing id', {}, 'eventId')
  it('M24.A02 unknown and other-workspace events are not_found', async () => {
    expect(reason(await h.fail('M24.A02', { eventId: 'nope' }))).toBe('not_found')
    expect((await h.run('M24.A02', { eventId: FULL }, h.otherWorkspace())).ok).toBe(false)
  })

  c.smoke('M24.A03', 'filters by status, text, local date range and free seats', async () => {
    const ids = async (input: Record<string, unknown>) => (await h.ok('M24.A03', input)).items.map((x: { id: string }) => x.id)
    expect((await ids({})).sort()).toEqual(['evt-cancelled', OPEN, FULL].sort())
    expect(await ids({ status: 'cancelled' })).toEqual(['evt-cancelled'])
    expect(await ids({ q: 'webinar' })).toEqual([FULL])
    expect(await ids({ hasSeats: true, status: 'scheduled' })).toEqual([OPEN])
    expect(await ids({ hasSeats: false })).toContain(FULL)
    // Half-open local range: the workshop starts 10:00 New York on 2026-01-05.
    expect(await ids({ from: '2026-01-05', to: '2026-01-06' })).toEqual([OPEN])
    expect(await ids({ from: '2026-01-06', to: '2026-01-07' })).toEqual([])
    expect((await h.ok('M24.A03', { q: 'webinar' })).items[0].counts.waitlisted).toBe(2)
  })
  c.invalid('M24.A03', 'bad date', { from: 'Jan 5' }, 'from')
  it('M24.A03 rejects a reversed range and treats % in text literally', async () => {
    expect(reason(await h.fail('M24.A03', { from: '2026-01-07', to: '2026-01-06' }))).toBe('validation_failed')
    expect((await h.ok('M24.A03', { q: '%' })).items).toEqual([])
  })

  c.smoke('M24.A04', 'edits details and times', async () => {
    const u = await h.ok('M24.A04', { eventId: OPEN, expectedVersion: 1, title: 'Workshop v2', endsAt: '2026-01-05T18:00:00.000Z' })
    expect(u).toMatchObject({ title: 'Workshop v2', endsAt: '2026-01-05T18:00:00.000Z', version: 2 })
    expect((await get(OPEN)).title).toBe('Workshop v2')
  })
  c.invalid('M24.A04', 'no change', { eventId: 'a', expectedVersion: 1 }, 'title')
  it('M24.A04 rejects cancelled events, reversed times and stale versions', async () => {
    expect(reason(await h.fail('M24.A04', { eventId: 'evt-cancelled', expectedVersion: 1, title: 'x' }))).toBe('invalid_state')
    expect(reason(await h.fail('M24.A04', { eventId: OPEN, expectedVersion: 1, endsAt: '2026-01-05T14:00:00.000Z' }))).toBe('validation_failed')
    expect(reason(await h.fail('M24.A04', { eventId: OPEN, expectedVersion: 4, title: 'x' }))).toBe('version_conflict')
    expect(reason(await h.fail('M24.A04', { eventId: 'nope', expectedVersion: 1, title: 'x' }))).toBe('not_found')
  })

  c.smoke('M24.A05', 'raising capacity adds seats but promotes nobody', async () => {
    const u = await h.ok('M24.A05', { eventId: FULL, expectedVersion: 1, capacity: 5 })
    expect(u).toMatchObject({ capacity: 5, counts: { seatsLeft: 2, waitlisted: 2 } })
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM event_registrations WHERE event_id = ? AND status = 'waitlisted'", FULL)?.n).toBe(2)
  })
  c.invalid('M24.A05', 'negative capacity', { eventId: 'a', expectedVersion: 1, capacity: -1 }, 'capacity')
  it('M24.A05 cannot go below the taken seats; equal is allowed', async () => {
    expect(reason(await h.fail('M24.A05', { eventId: OPEN, expectedVersion: 1, capacity: 3 }))).toBe('precondition_failed')
    expect((await h.ok('M24.A05', { eventId: OPEN, expectedVersion: 1, capacity: 4 })).counts.seatsLeft).toBe(0)
    expect(reason(await h.fail('M24.A05', { eventId: OPEN, expectedVersion: 1, capacity: 9 }))).toBe('version_conflict')
    expect(reason(await h.fail('M24.A05', { eventId: 'evt-cancelled', expectedVersion: 1, capacity: 9 }))).toBe('invalid_state')
  })

  c.smoke('M24.A06', 'registers into a free seat and the counts agree', async () => {
    const r = await h.ok('M24.A06', { eventId: OPEN, contactId: 'contact-sarah-chen' })
    expect(r).toMatchObject({ status: 'registered', waitlistPosition: null, seatsLeft: 5 })
    expect((await get(OPEN)).counts.registered).toBe(4)
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM event_registrations WHERE event_id = ? AND status IN ('registered','checked_in')", OPEN)?.n).toBe(5)
  })
  c.invalid('M24.A06', 'missing contact', { eventId: 'a' }, 'contactId')
  it('M24.A06 never over-registers, refuses duplicates and reactivates a cancelled row', async () => {
    const full = await h.fail('M24.A06', { eventId: FULL, contactId: 'contact-sarah-chen' })
    expect(reason(full)).toBe('conflict') // already registered
    const e = await create({ capacity: 1 })
    await h.ok('M24.A06', { eventId: e.id, contactId: 'contact-sarah-chen' })
    const over = await h.fail('M24.A06', { eventId: e.id, contactId: 'contact-unique-omar' })
    expect(reason(over)).toBe('limit_exceeded')
    expect(over.message).toContain('M24.A08')
    expect(h.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM event_registrations WHERE event_id = ?", e.id)?.n).toBe(1)
    expect(reason(await h.fail('M24.A06', { eventId: FULL, contactId: 'contact-j3-unbooked-1' }))).toBe('conflict') // waitlisted counts as live
    expect(reason(await h.fail('M24.A06', { eventId: 'evt-cancelled', contactId: 'contact-unique-omar' }))).toBe('invalid_state')
    expect(reason(await h.fail('M24.A06', { eventId: OPEN, contactId: 'nope' }))).toBe('not_found')
    const before = h.counts().event_registrations
    const again = await h.ok('M24.A06', { eventId: OPEN, contactId: 'contact-sarah-okafor' })
    await h.ok('M24.A07', { eventId: OPEN, contactId: 'contact-sarah-okafor' })
    const back = await h.ok('M24.A06', { eventId: OPEN, contactId: 'contact-sarah-okafor' })
    expect(back.id).toBe(again.id)
    expect(h.counts().event_registrations).toBe(before! + 1)
  })

  c.smoke('M24.A07', 'cancels a registration, frees the seat and does not promote', async () => {
    const r = await h.ok('M24.A07', { eventId: FULL, contactId: 'contact-sarah-chen' })
    expect(r).toMatchObject({ status: 'cancelled', seatsLeft: 1 })
    expect(await get(FULL)).toMatchObject({ counts: { registered: 2, waitlisted: 2, seatsLeft: 1 } })
  })
  c.invalid('M24.A07', 'missing event', { contactId: 'a' }, 'eventId')
  it('M24.A07 renumbers the waitlist, and refuses repeats and checked-in attendees', async () => {
    await h.ok('M24.A07', { eventId: FULL, contactId: 'contact-j3-unbooked-1' })
    const rows = h.db.all<{ contact_id: string; waitlist_position: number }>("SELECT contact_id, waitlist_position FROM event_registrations WHERE event_id = ? AND status = 'waitlisted'", FULL)
    expect(rows).toEqual([{ contact_id: 'contact-j3-unbooked-2', waitlist_position: 1 }])
    expect(reason(await h.fail('M24.A07', { eventId: FULL, contactId: 'contact-j3-unbooked-1' }))).toBe('invalid_state')
    expect(reason(await h.fail('M24.A07', { eventId: OPEN, contactId: 'contact-j3-booked-1' }))).toBe('invalid_state')
    expect(reason(await h.fail('M24.A07', { eventId: OPEN, contactId: 'contact-unique-omar' }))).toBe('not_found')
  })

  c.smoke('M24.A08', 'waitlists in order on a full event', async () => {
    const r = await h.ok('M24.A08', { eventId: FULL, contactId: 'contact-j3-unbooked-3' })
    expect(r).toMatchObject({ status: 'waitlisted', waitlistPosition: 3 })
    expect((await get(FULL)).counts.waitlisted).toBe(3)
  })
  c.invalid('M24.A08', 'missing contact', { eventId: 'a' }, 'contactId')
  it('M24.A08 refuses when seats are free, duplicates and cancelled events', async () => {
    expect(reason(await h.fail('M24.A08', { eventId: OPEN, contactId: 'contact-sarah-chen' }))).toBe('precondition_failed')
    expect(reason(await h.fail('M24.A08', { eventId: FULL, contactId: 'contact-j3-unbooked-1' }))).toBe('conflict')
    expect(reason(await h.fail('M24.A08', { eventId: FULL, contactId: 'contact-sarah-chen' }))).toBe('conflict')
    expect(reason(await h.fail('M24.A08', { eventId: 'evt-cancelled', contactId: 'contact-unique-omar' }))).toBe('invalid_state')
  })

  c.smoke('M24.A09', 'promotes the first waitlisted contact into a free seat', async () => {
    await h.ok('M24.A07', { eventId: FULL, contactId: 'contact-sarah-chen' })
    const r = await h.ok('M24.A09', { eventId: FULL })
    expect(r).toMatchObject({ contactId: 'contact-j3-unbooked-1', status: 'registered', waitlistPosition: null, seatsLeft: 0 })
    expect(h.db.get<{ waitlist_position: number }>("SELECT waitlist_position FROM event_registrations WHERE id = 'reg-web-wait-2'")?.waitlist_position).toBe(1)
  })
  c.invalid('M24.A09', 'missing event', {}, 'eventId')
  it('M24.A09 needs a free seat, a waitlisted contact, and can pick one by name', async () => {
    expect(reason(await h.fail('M24.A09', { eventId: FULL }))).toBe('precondition_failed')
    await h.ok('M24.A05', { eventId: FULL, expectedVersion: 1, capacity: 4 })
    expect(reason(await h.fail('M24.A09', { eventId: FULL, contactId: 'contact-sarah-chen' }))).toBe('not_found')
    expect((await h.ok('M24.A09', { eventId: FULL, contactId: 'contact-j3-unbooked-2' })).contactId).toBe('contact-j3-unbooked-2')
    expect(reason(await h.fail('M24.A09', { eventId: OPEN }))).toBe('not_found')
  })

  c.smoke('M24.A10', 'checks in a registered attendee on the event day', async () => {
    const r = await h.ok('M24.A10', { eventId: OPEN, contactId: 'contact-j3-booked-2' })
    expect(r).toMatchObject({ status: 'checked_in', checkedInAt: '2026-01-05T09:00:00.000Z' })
    expect((await get(OPEN)).counts).toMatchObject({ registered: 2, checkedIn: 2 })
  })
  c.invalid('M24.A10', 'missing contact', { eventId: 'a' }, 'contactId')
  it('M24.A10 refuses early check-in, repeats, waitlisted contacts and non-attendees', async () => {
    await h.ok('M24.A07', { eventId: FULL, contactId: 'contact-sarah-chen' })
    expect(reason(await h.fail('M24.A10', { eventId: FULL, contactId: 'contact-sarah-okafor' }))).toBe('precondition_failed') // two weeks away
    expect(reason(await h.fail('M24.A10', { eventId: OPEN, contactId: 'contact-j3-booked-1' }))).toBe('invalid_state')
    expect(reason(await h.fail('M24.A10', { eventId: FULL, contactId: 'contact-j3-unbooked-1' }))).toBe('invalid_state') // waitlisted
    expect(reason(await h.fail('M24.A10', { eventId: OPEN, contactId: 'contact-unique-omar' }))).toBe('not_found')
    expect(reason(await h.fail('M24.A10', { eventId: 'evt-cancelled', contactId: 'contact-sarah-chen' }))).toBe('invalid_state')
  })

  c.complete()
})
