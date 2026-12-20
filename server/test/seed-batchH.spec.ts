import { describe, expect, it } from 'vitest'
import { BATCH_H_FIXTURES, seedBatchH } from '../src/storage/fixtures/batchH.js'
import { openDb } from '../src/storage/db.js'
import { resetDataDir, seedDatabase, seedDataDir } from '../src/storage/seed.js'
import { stateHash } from '../src/storage/stateHash.js'
import { seededDb, tempDir } from './helpers.js'

describe('batch H seed', () => {
  it('is deterministic: seeding twice and reset give the same state hash', () => {
    const { db, dir } = seededDb()
    const first = stateHash(db)
    seedDatabase(db)
    expect(stateHash(db)).toBe(first)
    expect(seedBatchH(db)).toEqual({})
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
  it('has valid references and the documented fixture counts', () => {
    const { db } = seededDb()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = 'default'")?.n).toBe(BATCH_H_FIXTURES.tickets)
    for (const [status, n] of Object.entries(BATCH_H_FIXTURES.ticketsByStatus)) {
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = 'default' AND status = ?", status)?.n, status).toBe(n)
    }
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM reports WHERE workspace_id = 'default'")?.n).toBe(4)
    expect(db.get("SELECT 1 AS x FROM tickets t JOIN contacts c ON c.id = t.contact_id WHERE t.id = 'tk-001' AND c.id = 'contact-sarah-chen'")).toBeTruthy()
    expect(db.get<{ manager_id: string }>("SELECT manager_id FROM teams WHERE id = 'team-sales'")?.manager_id).toBe('u-mgr-fay')
  })
})
