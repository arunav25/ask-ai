import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import { openDb } from '../src/storage/db.js'
import { createRepos } from '../src/storage/repos/index.js'
import { resetDataDir, seedDataDir } from '../src/storage/seed.js'
import { stateHash, tableHashes } from '../src/storage/stateHash.js'
import { seededDb, tempDir } from './helpers.js'

/**
 * Hash of the canonical logical dump of the seeded database.
 * Changing a fixture changes it on purpose. To regenerate, run the test and copy the value it prints.
 */
const EXPECTED_SEED_HASH = '128a8b5e6acb4cc1d2e9cc3b048ffd09501060d6c6e71ea70b92f05fc7d81e51'

function hashOf(dir: string): string {
  const db = openDb(dir)
  try {
    return stateHash(db)
  } finally {
    db.close()
  }
}

describe('domain seed', () => {
  it('matches the committed hash', () => {
    const { db } = seededDb()
    const actual = stateHash(db)
    if (actual !== EXPECTED_SEED_HASH) console.log('actual seed hash', actual, JSON.stringify(tableHashes(db)))
    expect(actual).toBe(EXPECTED_SEED_HASH)
  })

  it('is identical across fresh dirs, seeding twice, and wall clocks', () => {
    const a = tempDir()
    const b = tempDir()
    seedDataDir(a)
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2031-07-04T12:00:00Z'))
    try {
      seedDataDir(b)
    } finally {
      vi.useRealTimers()
    }
    expect(hashOf(a)).toBe(hashOf(b))
    seedDataDir(a)
    expect(hashOf(a)).toBe(hashOf(b))
  })

  it('changes the hash when a fixture row changes', () => {
    const { db, dir } = seededDb()
    const before = stateHash(db)
    db.run("UPDATE contacts SET phone = '+1-555-0000' WHERE id = 'contact-unique-omar'")
    expect(stateHash(db)).not.toBe(before)
    db.close()
    resetDataDir(dir)
    expect(hashOf(dir)).toBe(before)
  })

  it('reset restores the seed after inserts, updates and deletes in domain tables', () => {
    const { db, dir } = seededDb()
    const seeded = stateHash(db)
    const r = createRepos(db, fixedClock('2026-03-01T00:00:00.000Z'), sequentialIds('mut'))
    r.contacts.insert({ firstName: 'New', lastName: 'Person', email: null, phone: null, companyId: null, ownerId: null, marketingOptIn: false, archived: false })
    r.invoices.update('inv-j6-d16', 1, { status: 'paid' })
    r.tasks.update('task-prior-1', 1, { status: 'done' })
    db.run("DELETE FROM emails WHERE id = 'email-rem-draft'")
    db.run("INSERT INTO conversations (id, created_at, updated_at) VALUES ('mine','t','t')")
    expect(stateHash(db)).not.toBe(seeded)
    db.close()
    writeFileSync(join(dir, 'keep.txt'), 'keep')
    resetDataDir(dir)
    expect(hashOf(dir)).toBe(seeded)
    expect(existsSync(join(dir, 'keep.txt'))).toBe(true)
  })

  it('reset works when only the WAL or SHM file is left', () => {
    const { db, dir } = seededDb()
    const seeded = stateHash(db)
    db.close()
    for (const f of ['askai.db']) unlinkSync(join(dir, f))
    writeFileSync(join(dir, 'askai.db-wal'), '')
    resetDataDir(dir)
    expect(hashOf(dir)).toBe(seeded)
  })

  it('keeps dev and eval dirs independent', () => {
    const dev = seededDb()
    const evalDir = seededDb()
    const evalHash = stateHash(evalDir.db)
    const r = createRepos(dev.db, fixedClock('2026-03-01T00:00:00.000Z'), sequentialIds('mut'))
    r.contacts.update('contact-unique-omar', 1, { archived: true })
    dev.db.close()
    resetDataDir(dev.dir)
    expect(stateHash(evalDir.db)).toBe(evalHash)
  })

  it('persists data across close and reopen', () => {
    const { db, dir } = seededDb()
    createRepos(db, fixedClock('2026-03-01T00:00:00.000Z'), sequentialIds('p')).contacts.update('contact-unique-omar', 1, { phone: '+1-555-0177' })
    db.close()
    const again = createRepos(openDb(dir), fixedClock('2026-03-01T00:00:00.000Z'), sequentialIds('p'))
    expect(again.contacts.getOrThrow('contact-unique-omar')).toMatchObject({ phone: '+1-555-0177', version: 2 })
  })

  it('has valid references, safe contact data and every module populated', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    const tables = ['users', 'teams', 'team_members', 'companies', 'contacts', 'campaigns', 'leads', 'message_templates', 'invoices', 'forms', 'blog_categories', 'media_assets', 'websites', 'site_pages', 'landing_pages', 'landing_page_sections', 'funnels', 'funnel_steps', 'funnel_events', 'blog_posts', 'crm_conversations', 'crm_messages', 'emails', 'appointments', 'availability', 'tasks']
    for (const t of tables) expect(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n, t).toBeGreaterThan(0)
    const bad = db.all("SELECT email FROM contacts WHERE email IS NOT NULL AND email NOT LIKE '%@%example.com'")
    expect(bad).toEqual([])
    expect(db.all("SELECT phone FROM contacts WHERE phone NOT LIKE '+1-555-01__'")).toEqual([])
    expect(db.get('SELECT 1 FROM workspace_settings WHERE id = ?', 'default')).toBeTruthy()
  })
})
