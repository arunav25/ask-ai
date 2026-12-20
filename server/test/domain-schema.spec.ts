import { describe, expect, it } from 'vitest'
import { openDb } from '../src/storage/db.js'
import { type Migration, MIGRATIONS, runMigrations } from '../src/storage/migrate.js'
import { seedDataDir } from '../src/storage/seed.js'
import { seededDb, tempDir } from './helpers.js'

const DOMAIN = ['users', 'teams', 'team_members', 'companies', 'contacts', 'campaigns', 'leads', 'message_templates', 'invoices', 'crm_conversations', 'crm_messages', 'emails', 'appointments', 'availability', 'tasks']

describe('domain schema', () => {
  const { db } = seededDb()
  it('gives every table an id, workspace, version and timestamps', () => {
    for (const t of DOMAIN) {
      const cols = db.all<{ name: string }>(`PRAGMA table_info(${t})`).map((c) => c.name)
      expect(cols, t).toEqual(expect.arrayContaining(['id', 'workspace_id', 'version', 'created_at', 'updated_at']))
    }
    const ws = db.all<{ name: string }>('PRAGMA table_info(workspace_settings)').map((c) => c.name)
    expect(ws).toEqual(expect.arrayContaining(['timezone', 'version', 'created_at']))
  })
  it('keeps the chat tables apart', () => {
    expect(db.get('SELECT 1 FROM conversations')).toBeTruthy()
    expect(db.get('SELECT 1 FROM crm_conversations')).toBeTruthy()
  })
  it('enforces foreign keys and enums at the SQL level', () => {
    expect(() => db.run("INSERT INTO leads (id, contact_id, status, created_at, updated_at) VALUES ('x','nope','new','t','t')")).toThrow(/FOREIGN KEY/)
    expect(() => db.run("INSERT INTO users (id, name, email, role, created_at, updated_at) VALUES ('x','n','e','boss','t','t')")).toThrow(/CHECK/)
    expect(() => db.run("INSERT INTO appointments (id, contact_id, rep_id, status, starts_at, ends_at, created_at, updated_at) VALUES ('x','contact-unique-omar','u-rep-ana','booked','2026-01-02','2026-01-01','t','t')")).toThrow(/CHECK/)
  })
  it('uses indexes for the journey queries', () => {
    const plan = (sql: string) => db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`).map((r) => r.detail).join(' | ')
    expect(plan("SELECT * FROM appointments WHERE lead_id = 'a' AND status = 'booked'")).toMatch(/USING (COVERING )?INDEX/)
    expect(plan("SELECT * FROM invoices WHERE status = 'open' AND due_date <= 'x'")).toMatch(/USING (COVERING )?INDEX/)
    expect(plan("SELECT * FROM leads WHERE workspace_id = 'default' AND created_at >= 'a' AND created_at < 'b'")).toMatch(/USING (COVERING )?INDEX/)
    expect(plan("SELECT * FROM tasks WHERE owner_id = 'a' AND status = 'open'")).toMatch(/USING (COVERING )?INDEX/)
  })
})

describe('migration failure', () => {
  const bad: Migration = { id: '999999999999_bad', name: 'bad', up: (d) => { d.exec('CREATE TABLE half_done (a)'); throw new Error('boom') } }
  it('rolls back and leaves no version row', () => {
    const dir = tempDir()
    const db = openDb(dir)
    expect(() => runMigrations(db, [...MIGRATIONS, bad])).toThrow('boom')
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', 'half_done')).toBeUndefined()
    expect(db.get('SELECT 1 FROM schema_migrations WHERE version = 99')).toBeUndefined()
    expect(db.get('SELECT MAX(version) AS v FROM schema_migrations')).toEqual({ v: MIGRATIONS.length })
  })
  it('seed refuses a database from a newer build', () => {
    const dir = tempDir()
    const db = openDb(dir)
    runMigrations(db)
    db.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'future', 'x')")
    db.close()
    expect(() => seedDataDir(dir)).toThrow(/newer than this build/)
  })
})
