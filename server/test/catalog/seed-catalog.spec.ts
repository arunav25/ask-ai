import { describe, expect, it } from 'vitest'
import { ENTITIES } from '../../src/catalog/_shared/entities.js'
import { withScope } from '../../src/catalog/_shared/scope.js'
import { createExecutionContext } from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import { openDb } from '../../src/storage/db.js'
import { CATALOG_FIXTURE_IDS } from '../../src/storage/fixtures/catalog.js'
import { SEED_CLOCK_ISO } from '../../src/storage/fixtures/index.js'
import { resetDataDir, seedDataDir } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { tempDir } from '../helpers.js'

describe('catalog seed', () => {
  it('is deterministic: seeding twice and reset give the same state', () => {
    const a = tempDir()
    const b = tempDir()
    seedDataDir(a)
    seedDataDir(b)
    seedDataDir(a)
    const da = openDb(a)
    const first = stateHash(da)
    expect(stateHash(openDb(b))).toBe(first)
    da.close()
    resetDataDir(a)
    const again = openDb(a)
    expect(stateHash(again)).toBe(first)
    again.close()
  })

  it('has resolvable foreign keys and polymorphic references', () => {
    const dir = tempDir()
    seedDataDir(dir)
    const db = openDb(dir)
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    const s = withScope(createExecutionContext({ storage: db, clock: fixedClock(SEED_CLOCK_ISO), requestId: 'seed-check' }))
    const refs = [
      ...db.all<{ t: string; i: string }>('SELECT entity_type AS t, entity_id AS i FROM tag_assignments'),
      ...db.all<{ t: string; i: string }>('SELECT entity_type AS t, entity_id AS i FROM note_links'),
      ...db.all<{ t: string; i: string }>('SELECT entity_type AS t, entity_id AS i FROM custom_field_values'),
      ...db.all<{ t: string; i: string }>('SELECT entity_type AS t, entity_id AS i FROM activity_events'),
    ]
    expect(refs.length).toBeGreaterThan(40)
    for (const { t, i } of refs) expect(ENTITIES[t as 'contact'].title(s, i), `${t} ${i}`).toBeDefined()
    db.close()
  })

  it('links the modules together', () => {
    const dir = tempDir()
    seedDataDir(dir)
    const db = openDb(dir)
    const n = (sql: string): number => db.get<{ n: number }>(sql)?.n ?? 0
    expect(n('SELECT COUNT(*) AS n FROM opportunities')).toBeGreaterThanOrEqual(7)
    expect(n("SELECT COUNT(*) AS n FROM opportunities WHERE status = 'won'")).toBe(1)
    expect(n("SELECT COUNT(*) AS n FROM opportunities WHERE status = 'lost' AND lost_reason IS NOT NULL")).toBe(1)
    expect(n("SELECT COUNT(*) AS n FROM pipeline_stages WHERE pipeline_id = 'pipe-default'")).toBe(5)
    expect(n('SELECT COUNT(*) AS n FROM tags')).toBe(5)
    expect(n('SELECT COUNT(*) AS n FROM smart_lists')).toBe(3)
    expect(n('SELECT COUNT(*) AS n FROM custom_field_values')).toBe(8)
    expect(CATALOG_FIXTURE_IDS.dupContacts).toHaveLength(2)
    db.close()
  })
})
