import { describe, expect, it } from 'vitest'
import { fixedClock } from '../src/runtime.js'
import { openDb } from '../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../src/storage/migrate.js'
import { SEED_CLOCK_ISO, resetDataDir, seedDatabase } from '../src/storage/seed.js'
import { stateHash } from '../src/storage/stateHash.js'
import { seededDb, tempDir } from './helpers.js'

describe('migration 016 and the websites/content seed', () => {
  it('upgrades a version 15 database that already has data, then seeds the new fixtures once', () => {
    const db = openDb(tempDir())
    const clock = fixedClock(SEED_CLOCK_ISO)
    runMigrations(db, MIGRATIONS.filter((m) => m.version <= 15), clock)
    seedDatabase(db)
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', 'blog_posts')).toBeUndefined()
    expect(runMigrations(db, MIGRATIONS.filter((m) => m.version <= 16), clock).applied).toEqual([16])
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM media_assets')?.n).toBe(0)
    expect(seedDatabase(db)).toMatchObject({ media_assets: 5, landing_pages: 4, websites: 2, funnels: 2, funnel_events: 12, blog_posts: 4 })
    const hash = stateHash(db)
    expect(seedDatabase(db)).not.toHaveProperty('media_assets')
    expect(stateHash(db)).toBe(hash)
  })

  it('seeds linked rows with intact foreign keys to users, contacts and forms', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM funnel_events e JOIN contacts c ON c.id = e.contact_id')?.n).toBe(10)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM landing_pages l JOIN forms f ON f.id = l.form_id')?.n).toBe(3)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM blog_posts p JOIN users u ON u.id = p.author_user_id')?.n).toBe(4)
  })

  it('reset reproduces the same state hash as a fresh seed', () => {
    const a = tempDir()
    const b = tempDir()
    resetDataDir(a)
    resetDataDir(b)
    resetDataDir(a)
    const hash = (dir: string): string => {
      const db = openDb(dir)
      try { return stateHash(db) } finally { db.close() }
    }
    expect(hash(a)).toBe(hash(b))
  })

  it('rejects rows that break CHECK, UNIQUE and foreign-key rules', () => {
    const { db } = seededDb()
    const ins = (sql: string) => () => db.run(sql)
    const base = "'default', 1, '2026-01-05T09:00:00.000Z', '2026-01-05T09:00:00.000Z'"
    expect(ins(`INSERT INTO landing_pages (id, workspace_id, version, created_at, updated_at, name, slug, status) VALUES ('x', ${base}, 'n', 'home', 'draft')`)).toThrow(/UNIQUE/)
    expect(ins(`INSERT INTO landing_pages (id, workspace_id, version, created_at, updated_at, name, slug, status) VALUES ('x', ${base}, 'n', 'new', 'live')`)).toThrow(/CHECK/)
    expect(ins(`INSERT INTO page_sections (id, workspace_id, version, created_at, updated_at, landing_page_id, kind, position) VALUES ('x', ${base}, 'nope', 'text', 1)`)).toThrow(/FOREIGN KEY/)
    expect(ins(`INSERT INTO media_assets (id, workspace_id, version, created_at, updated_at, file_name, mime_type, size_bytes, checksum, uploaded_by_user_id) VALUES ('x', ${base}, 'f', 'a/b', -1, 'c', 'u-mgr-fay')`)).toThrow(/CHECK/)
    expect(ins(`INSERT INTO blog_posts (id, workspace_id, version, created_at, updated_at, title, slug, status, author_user_id, seo_json) VALUES ('x', ${base}, 't', 's', 'draft', 'u-mgr-fay', '{bad')`)).toThrow(/CHECK/)
  })
})
