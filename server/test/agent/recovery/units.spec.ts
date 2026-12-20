import { describe, expect, it } from 'vitest'
import { buildApp } from '../../../src/app.js'
import { classifyFailure, retryableByUser } from '../../../src/agent/recovery/classify.js'
import { createFaultPlan } from '../../../src/agent/recovery/faults.js'
import { backoffDelay, runWithPolicy } from '../../../src/agent/recovery/policy.js'
import { openDb } from '../../../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../../../src/storage/migrate.js'
import { migrationsBefore, tempDir, testConfig, sharedRegistry } from '../../helpers.js'
import type { DispatchFailure } from '../../../src/registry/dispatcher.js'

const f = (code: DispatchFailure['code'], extra: Partial<DispatchFailure> = {}): DispatchFailure => ({ code, message: 'x', actionId: 'A', ...extra })

describe('classifyFailure', () => {
  it.each([
    ['input_invalid', f('input_invalid'), true, 'definite'],
    ['permission_denied', f('permission_denied'), true, 'definite'],
    ['confirmation_required', f('confirmation_required'), true, 'definite'],
    ['unknown_action', f('unknown_action'), false, 'definite'],
    ['output_invalid', f('output_invalid', { mayHaveCommitted: true }), true, 'definite'],
    ['not_found', f('handler_error', { reason: 'not_found' }), true, 'definite'],
    ['duplicate', f('handler_error', { reason: 'duplicate' }), true, 'definite'],
    ['invalid_state', f('handler_error', { reason: 'invalid_state' }), true, 'definite'],
    ['version_conflict', f('handler_error', { reason: 'version_conflict' }), true, 'conflict'],
    ['read error', f('handler_error'), false, 'transient'],
    ['read timeout', f('handler_timeout'), false, 'transient'],
    ['write error before commit', f('handler_error', { mayHaveCommitted: false }), true, 'transient'],
    ['write error', f('handler_error', { mayHaveCommitted: true }), true, 'uncertain'],
    ['write timeout', f('handler_timeout', { mayHaveCommitted: true }), true, 'uncertain'],
  ] as const)('%s', (_n, failure, mutating, cls) => {
    expect(classifyFailure(failure, mutating)).toBe(cls)
    expect(retryableByUser(cls)).toBe(cls === 'transient' || cls === 'uncertain')
  })
})

describe('runWithPolicy', () => {
  const limits = (over = {}) => ({ maxAttempts: 3, timeoutMs: 0, backoffMs: 100, backoffCapMs: 250, runBudget: { left: 10 }, ...over })
  const res = (ok: boolean, e?: DispatchFailure) => ({ ok, ...(e ? { error: e } : {}) }) as { ok: boolean; error?: DispatchFailure }
  const timeoutResult = () => res(false, f('handler_timeout'))

  it('backs off exponentially up to the cap and stops at the attempt limit', async () => {
    const waits: number[] = []
    let calls = 0
    const r = await runWithPolicy(async () => (calls++, res(false, f('handler_error'))), { limits: limits({ maxAttempts: 5 }), mutating: false, sleep: async (ms) => void waits.push(ms), timeoutResult })
    expect(calls).toBe(5)
    expect(waits).toEqual([100, 200, 250, 250])
    expect(r.attempts.length).toBe(5)
    expect(backoffDelay(limits(), 1)).toBe(100)
  })

  it('never repeats a definite failure', async () => {
    let calls = 0
    await runWithPolicy(async () => (calls++, res(false, f('input_invalid'))), { limits: limits(), mutating: true, sleep: async () => undefined, timeoutResult })
    expect(calls).toBe(1)
  })

  it('shares one extra-attempt budget across the run', async () => {
    const l = limits({ maxAttempts: 5, runBudget: { left: 1 } })
    let calls = 0
    await runWithPolicy(async () => (calls++, res(false, f('handler_error'))), { limits: l, mutating: false, sleep: async () => undefined, timeoutResult })
    expect(calls).toBe(2)
    await runWithPolicy(async () => (calls++, res(false, f('handler_error'))), { limits: l, mutating: false, sleep: async () => undefined, timeoutResult })
    expect(calls).toBe(3)
  })

  it('repeats an uncertain write only when the reconcile read says it is absent', async () => {
    let calls = 0
    const mk = (state: 'done' | 'absent' | 'unknown') => runWithPolicy(async () => (calls++, res(false, f('handler_error', { mayHaveCommitted: true }))), { limits: limits(), mutating: true, sleep: async () => undefined, timeoutResult, reconcile: async () => state })
    await mk('done')
    expect(calls).toBe(1)
    calls = 0
    expect((await mk('unknown')).unconfirmed).toBe(true)
    expect(calls).toBe(1)
    calls = 0
    await mk('absent')
    expect(calls).toBe(3)
  })

  it('times out a hanging call and ignores a late result', async () => {
    let late: (v: { ok: boolean }) => void = () => undefined
    const r = await runWithPolicy(() => new Promise<{ ok: boolean; error?: DispatchFailure }>((resolve) => (late = resolve)), { limits: limits({ maxAttempts: 1, timeoutMs: 20 }), mutating: false, timeoutResult })
    expect(r.result.error?.code).toBe('handler_timeout')
    expect(r.timedOut).toBe(true)
    late({ ok: true })
    expect(r.result.ok).toBe(false)
  })

  it('stops waiting when the run is aborted', async () => {
    const c = new AbortController()
    let calls = 0
    const r = await runWithPolicy(async () => (calls++, res(false, f('handler_error'))), { limits: limits(), mutating: false, signal: c.signal, sleep: async () => c.abort(), timeoutResult })
    expect(calls).toBe(1)
    expect(r.aborted).toBe(true)
  })
})

describe('fault plan', () => {
  it('matches by action, call index and target, and stops after `times`', () => {
    const p = createFaultPlan([{ actionId: 'A', callIndex: [2, 3, 4], targetId: 'x1', times: 1, effect: { kind: 'fail_transient' } }])
    expect(p.match('A', { id: 'x1' })).toBeUndefined() // call 1: wrong index
    expect(p.match('A', { id: 'x2' })).toBeUndefined() // call 2: wrong target
    expect(p.match('A', { id: 'x1' })).toEqual({ kind: 'fail_transient' }) // call 3
    expect(p.match('A', { id: 'x1' })).toBeUndefined() // call 4: used up
    expect(p.match('B', { id: 'x1' })).toBeUndefined()
    expect(p.dispatchCount.get('A')).toBe(4)
  })
  it('fires once for a matching call', () => {
    const p = createFaultPlan([{ actionId: 'A', callIndex: 2, times: 1, effect: { kind: 'timeout' } }])
    expect(p.match('A', {})).toBeUndefined()
    expect(p.match('A', {})).toEqual({ kind: 'timeout' })
    expect(p.match('A', {})).toBeUndefined()
    expect(p.hits).toBe(1)
  })
})

describe('fault hook is unreachable in production', () => {
  it('the default app has no hook and no exposed services', async () => {
    const dir = tempDir()
    const db = openDb(dir)
    runMigrations(db)
    const app = await buildApp({ config: testConfig(dir), db, registry: await sharedRegistry(), webRoot: null })
    expect((app as unknown as { askai?: unknown }).askai).toBeUndefined()
    await app.close()
    db.close()
  })

  it('refuses a fault plan when NODE_ENV is production', async () => {
    const dir = tempDir()
    const db = openDb(dir)
    runMigrations(db)
    const old = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      await expect(buildApp({ config: testConfig(dir), db, registry: await sharedRegistry(), webRoot: null, faults: createFaultPlan([]) })).rejects.toThrow(/test-only/)
    } finally {
      process.env.NODE_ENV = old
      db.close()
    }
  })
})

describe('recovery migration', () => {
  it('adds the step columns with defaults to existing operation rows', () => {
    const db = openDb(tempDir())
    runMigrations(db, migrationsBefore('202612201400'))
    db.run("INSERT INTO conversations (id, created_at, updated_at) VALUES ('c', 'x', 'x')")
    db.run("INSERT INTO agent_operations (conversation_id, op_key, action_id, status, created_at, updated_at) VALUES ('c', 'k', 'A', 'started', 'x', 'x')")
    runMigrations(db, MIGRATIONS)
    expect(db.get('SELECT step_id, attempts, error_class FROM agent_operations')).toMatchObject({ step_id: null, attempts: 0, error_class: null })
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'idx_agent_ops_confirmation'")).toBeTruthy()
  })
})
