import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fixedClock } from '../runtime.js'
import { DB_FILES, assertSafeDataDir, assertWritableDataDir } from './dataDir.js'
import { type Db, openDb } from './db.js'
import { runMigrations } from './migrate.js'

/** A Monday, fixed forever so seeded rows never drift. */
export const SEED_CLOCK_ISO = '2026-01-05T09:00:00.000Z'
const SEED_REPLY_ISO = '2026-01-05T09:00:01.000Z'

/** Idempotent: fixed IDs, fixed timestamps, INSERT OR IGNORE. */
export function seedDatabase(db: Db): { conversations: number; messages: number } {
  db.transaction(() => {
    db.run(
      'INSERT OR IGNORE INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)',
      'seed-conv-001',
      SEED_CLOCK_ISO,
      SEED_REPLY_ISO,
    )
    db.run(
      'INSERT OR IGNORE INTO messages (id, conversation_id, seq, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      'seed-msg-001',
      'seed-conv-001',
      1,
      'user',
      'Hello, what can you do?',
      SEED_CLOCK_ISO,
    )
    db.run(
      'INSERT OR IGNORE INTO messages (id, conversation_id, seq, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      'seed-msg-002',
      'seed-conv-001',
      2,
      'assistant',
      'Mock reply #1: you said "Hello, what can you do?"',
      SEED_REPLY_ISO,
    )
  })
  return { conversations: 1, messages: 2 }
}

/** All rows ordered by primary key. Used to compare states. */
export function dumpLogicalState(db: Db): unknown {
  return {
    migrations: db.all('SELECT version, name FROM schema_migrations ORDER BY version'),
    conversations: db.all('SELECT * FROM conversations ORDER BY id'),
    messages: db.all('SELECT * FROM messages ORDER BY id'),
  }
}

export function seedDataDir(dir: string): void {
  const real = assertWritableDataDir(dir)
  const db = openDb(real)
  try {
    runMigrations(db, undefined, fixedClock(SEED_CLOCK_ISO))
    seedDatabase(db)
  } finally {
    db.close()
  }
}

/** Deletes only the known database files in the data dir, then migrates and seeds. */
export function resetDataDir(dir: string): void {
  const real = assertSafeDataDir(dir)
  for (const f of DB_FILES) {
    try {
      unlinkSync(join(real, f))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  seedDataDir(real)
}
