import { describe, expect, it } from 'vitest'
import { createConfirmationRepo } from '../src/agent/confirmations.js'
import { confirmedKey, operationKey } from '../src/agent/operations.js'
import { extractTargets, scopeHash } from '../src/agent/scope.js'
import { POLICY, type ScopeStep, classify } from '../src/domain/policy.js'
import { fixedClock } from '../src/runtime.js'
import { openDb } from '../src/storage/db.js'
import { MIGRATIONS, runMigrations } from '../src/storage/migrate.js'
import { SEED_CLOCK_ISO } from '../src/storage/seed.js'
import { migrationIdsFrom, migrationsBefore, seededDb, sharedRegistry, tempDir } from './helpers.js'

const step = (over: Partial<ScopeStep> = {}): ScopeStep => ({ stepId: 's', actionId: 'X', effects: ['write'], targets: ['M06:a'], unknownScope: false, argNames: ['taskId'], ...over })
const many = (n: number, over: Partial<ScopeStep> = {}) => Array.from({ length: n }, (_, i) => step({ stepId: `s${i}`, targets: [`M06:t${i}`], ...over }))

describe('classify', () => {
  it('lets reads and one plain write through', () => {
    expect(classify([step({ effects: ['read'] })]).needsConfirmation).toBe(false)
    expect(classify([step()]).needsConfirmation).toBe(false)
  })
  it('gates at the bulk threshold, counting repeated single-record steps of different actions as one batch', () => {
    expect(POLICY.bulkThreshold).toBe(5)
    expect(classify(many(4)).needsConfirmation).toBe(false)
    const mixed = [...many(3), ...many(2, { actionId: 'Y' }).map((s, i) => ({ ...s, targets: [`M06:u${i}`] }))]
    expect(classify(mixed)).toMatchObject({ needsConfirmation: true, reasons: ['bulk'], affectedCount: 5 })
  })
  it('counts one record changed by two steps once', () => {
    expect(classify([...many(4), step({ stepId: 'dup', targets: ['M06:t0'] })]).needsConfirmation).toBe(false)
  })
  it('always gates destructive and external steps', () => {
    expect(classify([step({ effects: ['destructive'] })]).reasons).toEqual(['destructive'])
    expect(classify([step({ effects: ['write', 'external'] })]).reasons).toEqual(['external'])
  })
  it('gates an unknown scope when the action is sensitive or an argument looks like a filter', () => {
    expect(classify([step({ targets: [], unknownScope: true, argNames: ['filter'] })]).reasons).toContain('unknown_scope')
    expect(classify([step({ targets: [], unknownScope: true, argNames: ['taskId'] })]).needsConfirmation).toBe(false)
  })
  it('reports a plan over the cap', () => {
    expect(classify(many(6), { bulkThreshold: 5, maxTargets: 5 }).overCap).toBe(true)
  })
  it('takes the threshold from its config argument', () => {
    expect(classify(many(2), { bulkThreshold: 2, maxTargets: 50 }).needsConfirmation).toBe(true)
  })
})

describe('target extraction', () => {
  it('uses primary keys and ignores values to set such as ownerId', async () => {
    const r = await sharedRegistry()
    const entry = r.get('M06.A05')!
    expect(extractTargets(entry, { taskId: 't1', ownerId: 'u1' })).toEqual({ targets: ['M06:t1'], unknownScope: false })
    // Without a hint, every required <x>Id counts, which can only over-count (fail closed).
    expect(extractTargets(r.get('M06.A02')!, { taskId: 't1' })).toEqual({ targets: ['M06:t1'], unknownScope: false })
    expect(extractTargets(r.get('M01.A07')!, { id: { $ref: 's1.id' }, ownerId: 'u1' })).toMatchObject({ unknownScope: true })
  })
  it('hashes a set of ids without regard to order or duplicates', () => {
    expect(scopeHash(['b', 'a', 'a'])).toBe(scopeHash(['a', 'b']))
    expect(scopeHash(['a'])).not.toBe(scopeHash(['a', 'b']))
  })
  it('every scope hint reads through a registered read action', async () => {
    const r = await sharedRegistry()
    for (const s of r.list()) {
      const d = r.get(s.id)!.action.scope?.describe
      if (d) expect(r.get(d.readActionId)?.summary.effects).toEqual(['read'])
    }
  })
})

describe('operation keys', () => {
  it('differ per confirmation and stay stable for the same one', () => {
    const p = { conversationId: 'c', confirmationId: 'k1', stepId: 's1', actionId: 'M06.A10', target: 'M06:t', args: { taskId: 't' } }
    expect(confirmedKey(p)).toBe(confirmedKey({ ...p }))
    expect(confirmedKey(p)).not.toBe(confirmedKey({ ...p, confirmationId: 'k2' }))
    expect(confirmedKey(p)).not.toBe(operationKey('c', 'M06.A10', { taskId: 't' }))
  })
})

describe('confirmation repo and migration 018', () => {
  const clock = fixedClock('2026-01-05T09:00:00.000Z')
  const row = (id: string, conversationId = 'c1') => ({
    id,
    conversationId,
    actorId: 'a',
    revision: 1,
    operationHash: 'o',
    scopeHash: 's',
    scopeIds: ['M06:t'],
    plan: { kind: 'plan' as const, steps: [] },
    preview: { id, status: 'pending' as const, operation: 'x', reasons: ['bulk' as const], count: 1, examples: [], unknownScope: false, expiresAt: '2026-01-05T09:15:00.000Z' },
    expiresAt: '2026-01-05T09:15:00.000Z',
  })
  const setup = () => {
    const { db } = seededDb()
    db.run('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)', 'c1', 'x', 'x')
    return { db, repo: createConfirmationRepo(db, clock) }
  }

  it('keeps one pending confirmation per conversation and supersedes the older one', () => {
    const { repo } = setup()
    repo.create(row('k1'), 'tok1')
    repo.create(row('k2'), 'tok2')
    expect(repo.get('k1')?.status).toBe('superseded')
    expect(repo.pendingFor('c1')?.id).toBe('k2')
  })
  it('stores only a hash of the token and expires after too many wrong tries', () => {
    const { db, repo } = setup()
    repo.create(row('k1'), 'tok1')
    expect(JSON.stringify(db.all('SELECT * FROM confirmations'))).not.toContain('tok1')
    expect(repo.verifyToken('k1', 'tok1')).toBe(true)
    for (let i = 0; i < 5; i++) expect(repo.verifyToken('k1', 'bad')).toBe(false)
    expect(repo.get('k1')?.status).toBe('expired')
  })
  it('moves state by compare and set, so only one caller wins', () => {
    const { repo } = setup()
    repo.create(row('k1'), 'tok1')
    expect(repo.transition('k1', 'pending', 'approved')).toBe(true)
    expect(repo.transition('k1', 'pending', 'declined')).toBe(false)
  })
  it('upgrades a version 17 database and keeps its operation rows', () => {
    const db = openDb(tempDir())
    runMigrations(db, migrationsBefore('018'), fixedClock(SEED_CLOCK_ISO))
    db.run('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)', 'c1', 'x', 'x')
    db.run("INSERT INTO agent_operations (conversation_id, op_key, action_id, status, created_at, updated_at) VALUES ('c1', 'k', 'M06.A05', 'done', 'x', 'x')")
    expect(runMigrations(db, MIGRATIONS, fixedClock(SEED_CLOCK_ISO)).applied).toEqual(migrationIdsFrom('018'))
    expect(db.get('SELECT status, confirmation_id FROM agent_operations')).toMatchObject({ status: 'done', confirmation_id: null })
  })
})
