import { afterEach, describe, expect, it } from 'vitest'
import { createLedgerSink, createLlmLedger } from '../../src/llm/ledger.js'
import { zeroPricing } from '../../src/llm/cost.js'
import type { AttemptRecord } from '../../src/llm/types.js'
import { fixedClock } from '../../src/runtime.js'
import { type Db, openDb } from '../../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../../src/storage/migrate.js'
import { resetDataDir } from '../../src/storage/seed.js'
import { tempDir } from '../helpers.js'

const clock = fixedClock('2026-01-05T09:00:00.000Z')
const rec = (attempt: number, over: Partial<AttemptRecord> = {}): AttemptRecord => ({
  requestId: 'r1',
  attempt,
  kind: attempt === 1 ? 'first' : 'retry',
  provider: 'mock',
  model: 'mock-1',
  usage: { input: 100, output: 10, cacheRead: 50, cacheWrite: 5 },
  costMicros: 1000,
  latencyMs: 20,
  outcome: 'ok',
  pricing: zeroPricing,
  ...over,
})

let dbs: Db[] = []
afterEach(() => {
  for (const d of dbs) d.close()
  dbs = []
})
const open = (dir = tempDir()) => {
  const db = openDb(dir)
  dbs.push(db)
  runMigrations(db)
  return { db, dir, ledger: createLlmLedger(db, clock) }
}

describe('llm ledger', () => {
  it('sums attempts per request including failures and retries', () => {
    const { ledger } = open()
    ledger.recordAttempt(rec(1, { outcome: 'error', errorCode: 'provider_error', httpStatus: 503, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costMicros: 0 }))
    ledger.recordAttempt(rec(2))
    ledger.finishRequest({ requestId: 'r1', success: true, latencyMs: 55 })
    expect(ledger.request('r1')).toMatchObject({
      calls: 2,
      retries: 1,
      repairs: 0,
      usage: { input: 100, output: 10, cacheRead: 50, cacheWrite: 5 },
      costMicros: 1000,
      latencyMs: 55,
      success: true,
    })
    expect(ledger.attempts('r1').map((a) => a.outcome)).toEqual(['error', 'ok'])
    expect(ledger.totals()).toMatchObject({ requests: 1, calls: 2, costMicros: 1000, failed: 0 })
  })

  it('ignores a duplicate attempt, and finishing twice does not double count', () => {
    const { ledger } = open()
    ledger.recordAttempt(rec(1))
    ledger.recordAttempt(rec(1))
    ledger.finishRequest({ requestId: 'r1', success: true, latencyMs: 1 })
    ledger.finishRequest({ requestId: 'r1', success: false, errorCode: 'timeout', latencyMs: 2 })
    expect(ledger.request('r1')).toMatchObject({ calls: 1, costMicros: 1000, success: false, errorCode: 'timeout' })
    expect(ledger.totals()).toMatchObject({ requests: 1, calls: 1, failed: 1 })
  })

  it('persists across close and reopen, and snapshots pricing', () => {
    const a = open()
    a.ledger.recordAttempt(rec(1, { pricing: { ...zeroPricing, source: 'https://example.com/p', asOf: '2026-01-01' } }))
    a.ledger.finishRequest({ requestId: 'r1', success: true, latencyMs: 1 })
    a.db.close()
    dbs = []
    const b = open(a.dir)
    expect(b.ledger.request('r1')).toBeDefined()
    expect(b.ledger.attempts('r1')[0]!.pricing).toMatchObject({ asOf: '2026-01-01' })
    expect(b.ledger.listRequests({ since: '2027-01-01' })).toEqual([])
  })

  it('stores no prompt text: only the declared columns exist', () => {
    const { db } = open()
    const cols = db.all<{ name: string }>("SELECT name FROM pragma_table_info('llm_attempts')").map((c) => c.name)
    expect(cols).not.toEqual(expect.arrayContaining(['prompt']))
    expect(cols.filter((c) => /text|content|prompt|output$|message|key/.test(c))).toEqual([])
  })

  it('migrates to the latest version and reset leaves an empty ledger', () => {
    const { db, dir, ledger } = open()
    expect(db.get<{ v: number }>('SELECT MAX(version) AS v FROM schema_migrations')!.v).toBe(Math.max(...MIGRATIONS.map((m) => m.version)))
    ledger.recordAttempt(rec(1))
    db.close()
    dbs = []
    resetDataDir(dir)
    expect(open(dir).ledger.totals().requests).toBe(0)
  })

  it('sink swallows write failures', () => {
    const { db, ledger } = open()
    db.exec('DROP TABLE llm_attempts')
    const logged: object[] = []
    createLedgerSink(ledger, (e) => logged.push(e)).onAttempt(rec(1))
    expect(logged).toEqual([{ event: 'ledger_write_failed', kind: 'attempt' }])
  })
})
