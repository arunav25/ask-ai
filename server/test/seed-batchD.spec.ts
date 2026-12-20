import { describe, expect, it } from 'vitest'
import { openDb } from '../src/storage/db.js'
import { seedBatchD } from '../src/storage/fixtures/batchD.js'
import { resetDataDir, seedDatabase, seedDataDir } from '../src/storage/seed.js'
import { stateHash } from '../src/storage/stateHash.js'
import { seededDb, tempDir } from './helpers.js'

describe('batch D seed (scheduling)', () => {
  it('is deterministic: seeding twice, a fresh seed and reset after mutations give the same hash', () => {
    const { db, dir } = seededDb()
    const first = stateHash(db)
    seedDatabase(db)
    expect(stateHash(db)).toBe(first)
    expect(seedBatchD(db)).toEqual({})
    db.run("UPDATE calendars SET name = name || '!'")
    db.run('DELETE FROM event_registrations')
    expect(stateHash(db)).not.toBe(first)
    db.close()
    resetDataDir(dir)
    const again = openDb(dir)
    expect(stateHash(again)).toBe(first)
    again.close()
    const other = tempDir()
    seedDataDir(other)
    const third = openDb(other)
    expect(stateHash(third)).toBe(first)
  })

  it('links calendars, appointments, pages and events to existing users and contacts', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    const n = (sql: string) => db.get<{ n: number }>(sql)?.n
    expect(n('SELECT COUNT(*) AS n FROM calendars c JOIN users u ON u.id = c.host_user_id')).toBe(3)
    expect(n('SELECT COUNT(*) AS n FROM appointments WHERE calendar_id IS NULL')).toBe(0)
    expect(n('SELECT COUNT(*) AS n FROM appointment_attendees a JOIN appointments p ON p.id = a.appointment_id AND p.contact_id = a.contact_id')).toBe(n('SELECT COUNT(*) AS n FROM appointments'))
    expect(n('SELECT COUNT(*) AS n FROM booking_pages b JOIN calendars c ON c.id = b.calendar_id')).toBe(2)
    expect(n('SELECT COUNT(*) AS n FROM event_registrations r JOIN contacts c ON c.id = r.contact_id JOIN events e ON e.id = r.event_id')).toBe(10)
    expect(db.all("SELECT status FROM calendars ORDER BY id").map((r) => (r as { status: string }).status)).toEqual(['archived', 'active', 'active'])
  })

  it('keeps the J3 and J4 appointment facts unchanged', () => {
    const { db } = seededDb()
    const row = (id: string) => db.get<{ status: string; lead_id: string; rep_id: string }>('SELECT status, lead_id, rep_id FROM appointments WHERE id = ?', id)
    expect(row('appt-j3-booked-1')).toMatchObject({ status: 'booked', lead_id: 'lead-j3-booked-1', rep_id: 'u-rep-ana' })
    expect(row('appt-j3-cancelled-only-1')).toMatchObject({ status: 'cancelled' })
    expect(row('appt-j3-completed-1')).toMatchObject({ status: 'completed' })
  })

  it('seeds the documented capacity and waitlist state', () => {
    const { db } = seededDb()
    const q = (id: string, status: string) => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM event_registrations WHERE event_id = ? AND status = ?', id, status)?.n
    expect(q('evt-webinar-full', 'registered')).toBe(3)
    expect(q('evt-webinar-full', 'waitlisted')).toBe(2)
    expect(q('evt-workshop-open', 'checked_in')).toBe(1)
    expect(db.all("SELECT waitlist_position AS p FROM event_registrations WHERE status = 'waitlisted' ORDER BY waitlist_position").map((r) => (r as { p: number }).p)).toEqual([1, 2])
  })
})
