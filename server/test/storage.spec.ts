import { mkdirSync, readdirSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import { createConversationRepo } from '../src/storage/conversationRepo.js'
import { assertSafeDataDir } from '../src/storage/dataDir.js'
import { openDb } from '../src/storage/db.js'
import { MIGRATIONS, type Migration, runMigrations } from '../src/storage/migrate.js'
import { tempDir } from './helpers.js'

function open() {
  const db = openDb(tempDir())
  runMigrations(db)
  return db
}

describe('migrations', () => {
  it('apply once and are idempotent', () => {
    const db = openDb(tempDir())
    expect(runMigrations(db).applied).toEqual(MIGRATIONS.map((m) => m.id))
    expect(runMigrations(db).applied).toEqual([])
  })

  it('refuse a database from a newer build', () => {
    const db = open()
    db.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, ?, ?)', 'future', 'x')
    expect(() => runMigrations(db)).toThrow(/newer than this build/)
  })

  it('roll back a failing migration', () => {
    const db = openDb(tempDir())
    runMigrations(db)
    const bad = { id: '999999999999_bad', name: 'bad', up: (d: typeof db) => { d.exec('CREATE TABLE t (a)'); throw new Error('boom') } }
    expect(() => runMigrations(db, [...MIGRATIONS, bad])).toThrow('boom')
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', 't')).toBeUndefined()
  })
})

describe('migration discovery', () => {
  const tableMigration = (id: string, table: string): Migration => ({ id, name: id, up: (d) => d.exec(`CREATE TABLE ${table} (a)`) })

  it('loads every migration file in the folder without a central list, in file-name order', () => {
    const dir = new URL('../src/storage/migrations/', import.meta.url)
    const files = readdirSync(dir)
      .filter((f) => /^(\d{3}|\d{12})_[a-z0-9_]+\.ts$/.test(f))
      .map((f) => f.replace(/\.ts$/, ''))
      .sort()
    expect(MIGRATIONS.map((m) => m.id)).toEqual(files)
    expect(MIGRATIONS.slice(0, 21).map((m) => m.version)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1))
  })

  it('applies a migration merged after a later-named one (parallel tasks, either merge order)', () => {
    const db = openDb(tempDir())
    runMigrations(db)
    const a = tableMigration('202612201200_t15_first', 't15_first')
    const b = tableMigration('202612201300_t17_second', 't17_second')
    // T17 merges first: its migration is applied on its own.
    expect(runMigrations(db, [...MIGRATIONS, b]).applied).toEqual([b.id])
    // T15 merges next with an earlier timestamp: it is still applied, and nothing reruns.
    expect(runMigrations(db, [...MIGRATIONS, a, b]).applied).toEqual([a.id])
    expect(runMigrations(db, [...MIGRATIONS, a, b]).applied).toEqual([])
    const real = new Set(MIGRATIONS.map((m) => m.id))
    expect(db.all<{ name: string }>("SELECT name FROM schema_migrations WHERE name LIKE '2026%' ORDER BY version").map((r) => r.name).filter((n) => !real.has(n))).toEqual([b.id, a.id])
  })

  it('refuses a database that applied a migration this build does not have', () => {
    const db = openDb(tempDir())
    runMigrations(db, [...MIGRATIONS, tableMigration('202612201200_t15_first', 't15_first')])
    expect(() => runMigrations(db)).toThrow(/newer than this build/)
  })
})

describe('conversation repo', () => {
  it('assigns increasing seq per conversation and returns the last n', () => {
    const db = open()
    const repo = createConversationRepo(db, fixedClock('2026-01-05T09:00:00.000Z'), sequentialIds('x'))
    const a = repo.create()
    const b = repo.create()
    for (let i = 0; i < 5; i++) repo.appendMessage(a.id, 'user', `m${i}`)
    repo.appendMessage(b.id, 'user', 'other')
    expect(repo.messages(a.id).map((m) => m.seq)).toEqual([1, 2, 3, 4, 5])
    expect(repo.messages(a.id, { limit: 2 }).map((m) => m.content)).toEqual(['m3', 'm4'])
    expect(repo.messages(b.id)).toHaveLength(1)
  })

  it('enforces foreign keys', () => {
    const db = open()
    const repo = createConversationRepo(db, fixedClock('2026-01-05T09:00:00.000Z'), sequentialIds('x'))
    expect(() => repo.appendMessage('missing', 'user', 'x')).toThrow()
  })

  it('rolls back a failed transaction', () => {
    const db = open()
    expect(() => db.transaction(() => { db.run("INSERT INTO conversations (id, created_at, updated_at) VALUES ('c','t','t')"); throw new Error('x') })).toThrow()
    expect(db.get('SELECT id FROM conversations')).toBeUndefined()
  })
})

describe('data dir guard', () => {
  it('rejects empty, root, home and a symlink to root', () => {
    expect(() => assertSafeDataDir('')).toThrow()
    expect(() => assertSafeDataDir('/')).toThrow()
    expect(() => assertSafeDataDir(homedir())).toThrow()
    const d = tempDir()
    mkdirSync(d, { recursive: true })
    symlinkSync('/', join(d, 'rootlink'))
    expect(() => assertSafeDataDir(join(d, 'rootlink'))).toThrow()
  })
})
