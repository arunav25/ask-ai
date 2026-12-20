import { mkdirSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import { createConversationRepo } from '../src/storage/conversationRepo.js'
import { assertSafeDataDir } from '../src/storage/dataDir.js'
import { openDb } from '../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../src/storage/migrate.js'
import { tempDir } from './helpers.js'

function open() {
  const db = openDb(tempDir())
  runMigrations(db)
  return db
}

describe('migrations', () => {
  it('apply once and are idempotent', () => {
    const db = openDb(tempDir())
    expect(runMigrations(db).applied).toEqual(MIGRATIONS.map((m) => m.version))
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
    const bad = { version: MIGRATIONS.length + 1, name: 'bad', up: (d: typeof db) => { d.exec('CREATE TABLE t (a)'); throw new Error('boom') } }
    expect(() => runMigrations(db, [...MIGRATIONS, bad])).toThrow('boom')
    expect(db.get('SELECT name FROM sqlite_master WHERE name = ?', 't')).toBeUndefined()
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
