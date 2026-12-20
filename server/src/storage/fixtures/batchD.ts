import { addDays, formatDate, localDateOf, parseDate, startOfLocalDay } from '../../domain/policy.js'
import { fixedClock, sequentialIds } from '../../runtime.js'
import type { Db } from '../db.js'
import { createRepos } from '../repos/index.js'
import { SEED_CLOCK_ISO, SEED_TIMEZONE } from './index.js'

const WS = 'default'
const DAY = 86_400_000
const rel = (days: number): string => new Date(Date.parse(SEED_CLOCK_ISO) + days * DAY).toISOString()
/** Local wall time in the seed time zone to a UTC instant. */
const at = (date: string, hhmm: string): string => {
  const [h, m] = hhmm.split(':').map(Number)
  return new Date(startOfLocalDay(parseDate(date), SEED_TIMEZONE).getTime() + ((h ?? 0) * 60 + (m ?? 0)) * 60_000).toISOString()
}
export const SEED_TODAY = formatDate(localDateOf(new Date(SEED_CLOCK_ISO), SEED_TIMEZONE))
export const SEED_DAY_PLUS = (n: number): string => formatDate(addDays(parseDate(SEED_TODAY), n))

/**
 * Scheduling fixtures (M20-M24): calendars, hours, appointment links, booking pages and events.
 * Own guard, so a database seeded before migration 019 gets these rows on the next seed.
 * Fixed ids and instants relative to the seed clock. Existing appointments keep their status, lead, contact and host.
 */
export function seedBatchD(db: Db): Record<string, number> {
  if (!db.get("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'calendars'")) return {}
  if (db.get('SELECT 1 AS x FROM calendars LIMIT 1')) return {}
  if (!db.get('SELECT 1 AS x FROM workspace_settings LIMIT 1')) return {}
  const r = createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('unused'), WS)
  const chen = 'contact-sarah-chen'
  const okafor = 'contact-sarah-okafor'
  const omar = 'contact-unique-omar'

  db.transaction(() => {
    // ---- Calendars ----
    r.calendars.insert({
      id: 'cal-sales-intro', createdAt: rel(-90), name: 'Sales intro calls', description: 'Thirty minute introduction calls with new leads.', timezone: SEED_TIMEZONE, hostUserId: 'u-rep-ana',
      durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 10, minNoticeMinutes: 120, maxHorizonDays: 60, visibility: 'public', status: 'active',
    })
    r.calendars.insert({
      id: 'cal-support', createdAt: rel(-90), name: 'Support sessions', description: 'Screen share support sessions.', timezone: SEED_TIMEZONE, hostUserId: 'u-rep-cleo',
      durationMinutes: 45, bufferBeforeMinutes: 5, bufferAfterMinutes: 5, minNoticeMinutes: 60, maxHorizonDays: 30, visibility: 'team', status: 'active',
    })
    r.calendars.insert({
      id: 'cal-legacy', createdAt: rel(-400), name: 'Legacy demos', description: 'Retired demo calendar.', timezone: 'UTC', hostUserId: 'u-rep-ben',
      durationMinutes: 60, bufferBeforeMinutes: 0, bufferAfterMinutes: 0, minNoticeMinutes: 0, maxHorizonDays: 30, visibility: 'private', status: 'archived',
    })

    // ---- Weekly hours and date-specific rules ----
    for (let wd = 1; wd <= 5; wd++) {
      r.availabilityRules.insert({ id: `ar-sales-${wd}-am`, createdAt: rel(-90), calendarId: 'cal-sales-intro', weekday: wd, startTime: '09:00', endTime: '12:00' })
      r.availabilityRules.insert({ id: `ar-sales-${wd}-pm`, createdAt: rel(-90), calendarId: 'cal-sales-intro', weekday: wd, startTime: '13:00', endTime: '17:00' })
      r.availabilityRules.insert({ id: `ar-support-${wd}`, createdAt: rel(-90), calendarId: 'cal-support', weekday: wd, startTime: '08:00', endTime: '16:00' })
    }
    r.calendarTimeRules.insert({ id: 'ctr-sales-sat', createdAt: rel(-5), calendarId: 'cal-sales-intro', kind: 'open', startsAt: at(SEED_DAY_PLUS(5), '10:00'), endsAt: at(SEED_DAY_PLUS(5), '12:00'), note: 'Saturday open house' })
    r.calendarTimeRules.insert({ id: 'ctr-sales-block', createdAt: rel(-5), calendarId: 'cal-sales-intro', kind: 'block', startsAt: at(SEED_DAY_PLUS(2), '13:00'), endsAt: at(SEED_DAY_PLUS(2), '14:00'), note: 'Team meeting' })

    // ---- Link the existing appointments to a calendar and give each a primary guest. Status never changes. ----
    db.run("UPDATE appointments SET calendar_id = 'cal-sales-intro' WHERE calendar_id IS NULL AND workspace_id = ?", WS)

    // ---- New appointments ----
    const appt = (id: string, calendarId: string, contactId: string, hostId: string, status: 'booked' | 'cancelled' | 'completed', date: string, from: string, to: string, extra: { title: string; reason?: string; completed?: boolean }): void => {
      r.appointments.insert({
        id, createdAt: rel(-3), contactId, leadId: null, repId: hostId, status, startsAt: at(date, from), endsAt: at(date, to), calendarId, title: extra.title,
        location: 'Video call', notes: '', cancelledReason: extra.reason ?? null, completedAt: extra.completed ? at(date, to) : null,
      })
    }
    appt('appt-sched-sales-1', 'cal-sales-intro', okafor, 'u-rep-ana', 'booked', SEED_DAY_PLUS(1), '10:00', '10:30', { title: 'Northwind intro call' })
    appt('appt-sched-support-1', 'cal-support', omar, 'u-rep-cleo', 'booked', SEED_DAY_PLUS(2), '09:00', '09:45', { title: 'Globex setup help' })
    appt('appt-sched-cancelled', 'cal-sales-intro', chen, 'u-rep-ana', 'cancelled', SEED_DAY_PLUS(3), '11:00', '11:30', { title: 'Acme follow-up', reason: 'Customer asked to postpone' })
    appt('appt-sched-done', 'cal-sales-intro', okafor, 'u-rep-ana', 'completed', '2025-12-30', '15:00', '15:30', { title: 'Northwind kickoff', completed: true })
    appt('appt-sched-noshow', 'cal-sales-intro', omar, 'u-rep-ana', 'booked', '2026-01-02', '11:00', '11:30', { title: 'Globex intro call' })

    const guest = (id: string, appointmentId: string, contactId: string, attendance: 'invited' | 'attended' | 'no_show' = 'invited'): void => {
      r.appointmentAttendees.insert({ id, createdAt: rel(-3), appointmentId, contactId, role: 'guest', attendance })
    }
    for (const a of db.all<{ id: string; contact_id: string; status: string }>('SELECT id, contact_id, status FROM appointments WHERE workspace_id = ? ORDER BY id', WS)) {
      guest(`att-${a.id}`, a.id, a.contact_id, a.status === 'completed' ? 'attended' : 'invited')
    }
    guest('att-appt-sched-sales-1-chen', 'appt-sched-sales-1', chen)
    db.run("UPDATE appointment_attendees SET attendance = 'no_show' WHERE id = 'att-appt-sched-noshow'")

    // ---- Booking pages ----
    r.bookingPages.insert({
      id: 'bp-discovery', createdAt: rel(-30), slug: 'discovery-call', title: 'Book a discovery call', body: 'Pick a time that suits you.', calendarId: 'cal-sales-intro',
      intakeFieldsJson: JSON.stringify([{ key: 'company', label: 'Company', type: 'text', required: true }, { key: 'topic', label: 'Topic', type: 'select', required: false, options: ['Pricing', 'Demo', 'Support'] }]),
      confirmationMessage: 'Thanks. You will get a calendar invite soon.', redirectUrl: 'https://example.test/thanks', status: 'published', publishedAt: rel(-20),
    })
    r.bookingPages.insert({ id: 'bp-draft', createdAt: rel(-2), slug: 'support-session', title: 'Book a support session', body: '', calendarId: null, intakeFieldsJson: '[]', confirmationMessage: '', redirectUrl: null, status: 'draft', publishedAt: null })
    r.bookingPages.insert({ id: 'bp-retired', createdAt: rel(-400), slug: 'legacy-demo', title: 'Legacy demo', body: 'Retired.', calendarId: 'cal-legacy', intakeFieldsJson: '[]', confirmationMessage: '', redirectUrl: null, status: 'unpublished', publishedAt: rel(-390) })

    // ---- Events ----
    const event = (id: string, title: string, startsAt: string, endsAt: string, capacity: number, status: 'scheduled' | 'cancelled'): void => {
      r.events.insert({ id, createdAt: rel(-14), title, description: `${title}.`, startsAt, endsAt, location: 'Online', capacity, status, organizerUserId: 'u-mgr-fay' })
    }
    event('evt-webinar-full', 'Product webinar', '2026-01-20T15:00:00.000Z', '2026-01-20T16:00:00.000Z', 3, 'scheduled')
    event('evt-workshop-open', 'Onboarding workshop', '2026-01-05T15:00:00.000Z', '2026-01-05T17:00:00.000Z', 10, 'scheduled')
    event('evt-cancelled', 'Partner meetup', '2026-01-12T18:00:00.000Z', '2026-01-12T19:00:00.000Z', 20, 'cancelled')
    const reg = (id: string, eventId: string, contactId: string, status: 'registered' | 'waitlisted' | 'cancelled' | 'checked_in', pos: number | null, offset: number): void => {
      r.eventRegistrations.insert({ id, createdAt: rel(offset), eventId, contactId, status, waitlistPosition: pos, registeredAt: rel(offset), checkedInAt: status === 'checked_in' ? SEED_CLOCK_ISO : null })
    }
    reg('reg-web-chen', 'evt-webinar-full', chen, 'registered', null, -10)
    reg('reg-web-okafor', 'evt-webinar-full', okafor, 'registered', null, -9)
    reg('reg-web-omar', 'evt-webinar-full', omar, 'registered', null, -8)
    reg('reg-web-wait-1', 'evt-webinar-full', 'contact-j3-unbooked-1', 'waitlisted', 1, -7)
    reg('reg-web-wait-2', 'evt-webinar-full', 'contact-j3-unbooked-2', 'waitlisted', 2, -6)
    reg('reg-work-1', 'evt-workshop-open', 'contact-j3-booked-1', 'checked_in', null, -9)
    reg('reg-work-2', 'evt-workshop-open', 'contact-j3-booked-2', 'registered', null, -8)
    reg('reg-work-3', 'evt-workshop-open', 'contact-j3-unbooked-3', 'registered', null, -7)
    reg('reg-work-4', 'evt-workshop-open', 'contact-cust-d14', 'registered', null, -6)
    reg('reg-cancelled-1', 'evt-cancelled', chen, 'cancelled', null, -12)
  })

  const counts: Record<string, number> = {}
  for (const t of ['calendars', 'appointment_attendees', 'availability_rules', 'calendar_time_rules', 'booking_pages', 'events', 'event_registrations']) {
    counts[t] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n ?? 0
  }
  return counts
}
