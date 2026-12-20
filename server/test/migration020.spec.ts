import { describe, expect, it } from 'vitest'
import { fixedClock } from '../src/runtime.js'
import { openDb } from '../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../src/storage/migrate.js'
import { SEED_CLOCK_ISO, resetDataDir, seedDatabase } from '../src/storage/seed.js'
import { stateHash } from '../src/storage/stateHash.js'
import { migrationIdsFrom, migrationsBefore, tempDir } from './helpers.js'

const ddl = (db: ReturnType<typeof openDb>, name: string) => db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = ?", name)?.sql

describe('migration 020 scheduling', () => {
  it('upgrades a version 19 database that has data, keeps old rows and the availability table, then seeds once', () => {
    const db = openDb(tempDir())
    const clock = fixedClock(SEED_CLOCK_ISO)
    runMigrations(db, migrationsBefore('020'), clock)
    seedDatabase(db)
    const appts = db.all("SELECT id, status, lead_id, contact_id, rep_id FROM appointments ORDER BY id")
    const availability = ddl(db, 'availability')
    expect(appts.length).toBeGreaterThan(5)
    expect(runMigrations(db, MIGRATIONS, clock).applied).toEqual(migrationIdsFrom('020'))
    expect(db.all("SELECT id, status, lead_id, contact_id, rep_id FROM appointments ORDER BY id")).toEqual(appts)
    expect(ddl(db, 'availability')).toBe(availability)
    expect(db.get('SELECT calendar_id FROM appointments WHERE id = ?', 'appt-j3-booked-1')).toMatchObject({ calendar_id: null })
    expect(seedDatabase(db)).toMatchObject({ calendars: 3, events: 3, event_registrations: 10, booking_pages: 3 })
    // Existing appointments are linked, with statuses untouched.
    expect(db.all("SELECT id, status, lead_id, contact_id, rep_id FROM appointments WHERE id IN (SELECT id FROM appointments) AND id NOT LIKE 'appt-sched-%' ORDER BY id")).toEqual(appts)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM appointments WHERE calendar_id IS NULL')?.n).toBe(0)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    const hash = stateHash(db)
    expect(seedDatabase(db)).not.toHaveProperty('calendars')
    expect(stateHash(db)).toBe(hash)
  })

  it('applies on an empty database', () => {
    const db = openDb(tempDir())
    expect(runMigrations(db, MIGRATIONS, fixedClock(SEED_CLOCK_ISO)).applied).toContain('020_scheduling_calendars')
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM calendars')?.n).toBe(0)
  })

  it('rejects rows that break the CHECK and UNIQUE constraints', () => {
    const db = openDb(tempDir())
    runMigrations(db, MIGRATIONS, fixedClock(SEED_CLOCK_ISO))
    seedDatabase(db)
    const t = SEED_CLOCK_ISO
    const base = `'default', 1, '${t}', '${t}'`
    const cal = (id: string, name: string, extra = 'duration_minutes') => db.run(`INSERT INTO calendars (id, workspace_id, version, created_at, updated_at, name, timezone, host_user_id, ${extra}) VALUES ('${id}', ${base}, '${name}', 'UTC', 'u-rep-ana', 30)`)
    cal('c1', 'A')
    expect(() => cal('c2', 'A')).toThrow(/UNIQUE/)
    expect(() => db.run(`INSERT INTO calendars (id, workspace_id, version, created_at, updated_at, name, timezone, host_user_id, duration_minutes) VALUES ('c3', ${base}, 'B', 'UTC', 'u-rep-ana', 2)`)).toThrow(/CHECK/)
    expect(() => db.run(`INSERT INTO availability_rules (id, workspace_id, version, created_at, updated_at, calendar_id, weekday, start_time, end_time) VALUES ('r1', ${base}, 'c1', 1, '10:00', '09:00')`)).toThrow(/CHECK/)
    expect(() => db.run(`INSERT INTO availability_rules (id, workspace_id, version, created_at, updated_at, calendar_id, weekday, start_time, end_time) VALUES ('r2', ${base}, 'c1', 1, '9:00', '10:00')`)).toThrow(/CHECK/)
    expect(() => db.run(`INSERT INTO event_registrations (id, workspace_id, version, created_at, updated_at, event_id, contact_id, status, waitlist_position, registered_at) VALUES ('g1', ${base}, 'evt-webinar-full', 'contact-sarah-chen', 'waitlisted', NULL, '${t}')`)).toThrow(/CHECK/)
    expect(() => db.run(`INSERT INTO event_registrations (id, workspace_id, version, created_at, updated_at, event_id, contact_id, status, waitlist_position, registered_at) VALUES ('g2', ${base}, 'evt-webinar-full', 'contact-sarah-chen', 'registered', NULL, '${t}')`)).toThrow(/UNIQUE/)
    expect(() => db.run(`INSERT INTO booking_pages (id, workspace_id, version, created_at, updated_at, slug, title, calendar_id) VALUES ('p1', ${base}, 'x', 'X', 'missing-calendar')`)).toThrow(/FOREIGN/)
  })

  it('seed and reset are deterministic', () => {
    const a = tempDir()
    const b = tempDir()
    resetDataDir(a)
    resetDataDir(b)
    resetDataDir(a)
    const hash = (dir: string): string => { const db = openDb(dir); try { return stateHash(db) } finally { db.close() } }
    expect(hash(a)).toBe(hash(b))
  })
})
