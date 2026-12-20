import { describe, expect, it } from 'vitest'
import { fixedClock } from '../src/runtime.js'
import { openDb } from '../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../src/storage/migrate.js'
import { SEED_CLOCK_ISO, seedDatabase } from '../src/storage/seed.js'
import { stateHash } from '../src/storage/stateHash.js'
import { seededDb, tempDir } from './helpers.js'

describe('migration 015 and the learning/community seed', () => {
  it('upgrades a version 14 database that already has data, then seeds the new fixtures', () => {
    const db = openDb(tempDir())
    const clock = fixedClock(SEED_CLOCK_ISO)
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 14), clock)
    seedDatabase(db)
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', 'courses')).toBeUndefined()
    expect(runMigrations(db, MIGRATIONS.filter((m) => m.version <= 15), clock).applied).toEqual([15])
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM courses')?.n).toBe(0)
    const counts = seedDatabase(db)
    expect(counts).toMatchObject({ courses: 3, enrollments: 6, reviews: 9, listings: 3 })
    const hash = stateHash(db)
    expect(seedDatabase(db)).not.toHaveProperty('courses')
    expect(stateHash(db)).toBe(hash)
  })

  it('seeds linked rows with intact foreign keys and the documented fixtures', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM enrollments WHERE invoice_id = 'inv-j6-d15'")?.n).toBe(1)
    expect(db.get<{ serial: string }>("SELECT serial FROM certificates WHERE enrollment_id = 'enr-okafor'")?.serial).toBe('CERT-000001')
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM community_posts WHERE reported = 1')?.n).toBe(2)
  })

  it('rejects rows that break CHECK, UNIQUE and foreign-key rules', () => {
    const { db } = seededDb()
    const ins = (sql: string) => () => db.run(sql)
    const base = "'default', 1, '2026-01-05T09:00:00.000Z', '2026-01-05T09:00:00.000Z'"
    expect(ins(`INSERT INTO reviews (id, workspace_id, version, created_at, updated_at, contact_id, rating, text, source, reviewed_at) VALUES ('r', ${base}, 'contact-sarah-chen', 6, 't', 's', 'x')`)).toThrow(/CHECK/)
    expect(ins(`INSERT INTO enrollments (id, workspace_id, version, created_at, updated_at, contact_id, course_id, status, enrolled_at) VALUES ('e', ${base}, 'contact-sarah-chen', 'course-onboarding', 'active', 'x')`)).toThrow(/UNIQUE/)
    expect(ins(`INSERT INTO course_prerequisites (id, workspace_id, version, created_at, updated_at, course_id, prerequisite_course_id) VALUES ('p', ${base}, 'course-onboarding', 'course-onboarding')`)).toThrow(/CHECK/)
    expect(ins(`INSERT INTO memberships (id, workspace_id, version, created_at, updated_at, contact_id, plan_id, status, starts_at) VALUES ('m', ${base}, 'nope', 'plan-gold', 'active', 'x')`)).toThrow(/FOREIGN KEY/)
    expect(ins(`INSERT INTO listings (id, workspace_id, version, created_at, updated_at, name, hours_json, sync_status) VALUES ('l', ${base}, 'n', '{bad', 'synced')`)).toThrow(/CHECK/)
  })
})
