import { describe, expect, it } from 'vitest'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { reply, toolCall, transientError } from '../../src/llm/mockScript.js'
import { createLedgerSink, createLlmLedger } from '../../src/llm/ledger.js'
import { createLlmClient } from '../../src/llm/resilience.js'
import { manualScheduler } from '../../src/llm/scheduler.js'
import { fixedClock } from '../../src/runtime.js'
import { openDb } from '../../src/storage/db.js'
import { runMigrations } from '../../src/storage/migrate.js'
import { tempDir } from '../helpers.js'
import { req } from './fixtures.js'

describe('scenario: transient error, invalid output, valid tool call', () => {
  it('takes 3 calls, sums cost and writes 3 ledger rows', async () => {
    const db = openDb(tempDir())
    runMigrations(db)
    const ledger = createLlmLedger(db, fixedClock('2026-01-05T09:00:00.000Z'))
    const sched = manualScheduler()
    const provider = createMockProvider({
      scheduler: sched,
      script: [
        transientError(503),
        reply('not a tool call', { input: 100, output: 10 }),
        toolCall('find_contact', { name: 'Ada' }, { input: 120, output: 20, cacheRead: 400 }),
      ],
    })
    const pricing = { currency: 'USD' as const, inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75, source: 'fixture', asOf: '2026-01-01' }
    const llm = createLlmClient({
      provider,
      pricing,
      scheduler: sched,
      cfg: { maxRetries: 2, backoffBaseMs: 100, backoffCapMs: 1000, maxRepairs: 1, totalTimeoutMs: 20_000, maxRepairIssueChars: 500 },
      sink: createLedgerSink(ledger, () => {}),
    })
    const p = llm.complete(req('find Ada', { requestId: 'req-1', validate: (o) => (o.kind === 'tool_call' ? null : [{ code: 'expected_tool_call' }]) }))
    await sched.advance(100)
    const res = await p
    ledger.finishRequest({ requestId: 'req-1', success: true, latencyMs: res.latencyMs })

    expect(res.output).toMatchObject({ kind: 'tool_call', name: 'find_contact' })
    expect(res.calls).toBe(3)
    expect(res.usage).toEqual({ input: 220, output: 30, cacheRead: 400, cacheWrite: 0 })
    // (100+120)*3 + (10+20)*15 + 400*0.3 = 660 + 450 + 120
    expect(res.costUsd).toBeCloseTo(1230e-6, 10)
    const rows = ledger.attempts('req-1')
    expect(rows.map((r) => [r.kind, r.outcome])).toEqual([['first', 'error'], ['retry', 'ok'], ['repair', 'ok']])
    expect(ledger.request('req-1')).toMatchObject({ calls: 3, retries: 1, repairs: 1, costMicros: 1230 })
    db.close()
  })
})
