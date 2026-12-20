import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fixedClock } from '../runtime.js'
import { DB_FILES, assertSafeDataDir, assertWritableDataDir } from './dataDir.js'
import { type Db, openDb } from './db.js'
import { seedBatchD } from './fixtures/batchD.js'
import { seedBatchF } from './fixtures/batchF.js'
import { seedBatchG } from './fixtures/batchG.js'
import { seedBatchH } from './fixtures/batchH.js'
import { seedComms } from './fixtures/comms.js'
import { seedAutomation } from './fixtures/automation.js'
import { seedCatalog } from './fixtures/catalog.js'
import { SEED_CLOCK_ISO, seedDomain } from './fixtures/index.js'
import { dumpLogicalState } from './stateHash.js'
import { runMigrations } from './migrate.js'

export { SEED_CLOCK_ISO } from './fixtures/index.js'
const SEED_REPLY_ISO = '2026-01-05T09:00:01.000Z'

/** Idempotent: fixed IDs, fixed timestamps, INSERT OR IGNORE. */
export function seedDatabase(db: Db): Record<string, number> {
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
  const domain = seedDomain(db)
  const automation = seedAutomation(db)
  seedCatalog(db)
  const batchH = seedBatchH(db)
  const batchG = seedBatchG(db)
  const batchF = seedBatchF(db)
  const comms = seedComms(db)
  const batchD = seedBatchD(db)
  return { conversations: 1, messages: 2, ...domain, ...automation, ...batchH, ...batchG, ...batchF, ...comms, ...batchD }
}

export { dumpLogicalState }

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
