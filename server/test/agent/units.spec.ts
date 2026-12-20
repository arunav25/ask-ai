import { describe, expect, it } from 'vitest'
import { capContext, createContextRepo, summarizeContext } from '../../src/agent/context.js'
import { createOperationRepo, operationKey } from '../../src/agent/operations.js'
import { report } from '../../src/agent/reporter.js'
import { createTraceRepo, maskPii } from '../../src/agent/trace.js'
import { emptyContext } from '../../src/agent/types.js'
import type { StepRecord } from '../../src/agent/types.js'
import { fixedClock } from '../../src/runtime.js'
import { seededDb } from '../helpers.js'

const clock = fixedClock('2026-01-05T09:00:00.000Z')
const conv = (db: ReturnType<typeof seededDb>['db'], id: string) => db.run('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)', id, 'x', 'x')

describe('context repo', () => {
  it('round-trips per conversation and never reads another', () => {
    const { db } = seededDb()
    conv(db, 'c1')
    conv(db, 'c2')
    const repo = createContextRepo(db, clock)
    repo.save({ ...emptyContext('c1'), revision: 2, selected: { M01: 'contact-1' }, pending: { question: 'q?', candidateActionIds: ['M01.A01'] } })
    expect(repo.load('c1')).toMatchObject({ conversationId: 'c1', revision: 2, selected: { M01: 'contact-1' } })
    expect(repo.load('c2')).toEqual(emptyContext('c2'))
    expect(summarizeContext(repo.load('c1'))).toContain('pending question: <data>q?</data>')
  })
  it('caps stored ids and refuses an oversized context', () => {
    const { db } = seededDb()
    conv(db, 'c1')
    const repo = createContextRepo(db, clock)
    const ids = Array.from({ length: 500 }, (_, i) => `id-${i}`)
    expect(capContext({ ...emptyContext('c1'), seenIds: ids }).seenIds).toHaveLength(200)
    expect(() => repo.save({ ...emptyContext('c1'), filters: { a: 'x'.repeat(9000) } })).toThrow(/too large/)
  })
})

describe('operation ledger', () => {
  it('reserves once and returns the stored result when done', () => {
    const { db } = seededDb()
    conv(db, 'c1')
    conv(db, 'c2')
    const ops = createOperationRepo(db, clock)
    const k = operationKey('c1', 'M01.A01', { a: 1, b: 2 })
    expect(k).toBe(operationKey('c1', 'M01.A01', { b: 2, a: 1 }))
    expect(k).not.toBe(operationKey('c2', 'M01.A01', { a: 1, b: 2 }))
    expect(ops.reserve('c1', k, 'M01.A01').state).toBe('new')
    expect(ops.reserve('c1', k, 'M01.A01').state).toBe('started')
    ops.complete('c1', k, { id: 'x' })
    expect(ops.reserve('c1', k, 'M01.A01')).toEqual({ state: 'done', result: { id: 'x' } })
    expect(ops.reserve('c2', k, 'M01.A01').state).toBe('new')
    ops.release('c1', k)
    expect(ops.reserve('c1', k, 'M01.A01').state).toBe('new')
  })
})

describe('trace', () => {
  it('masks emails, phones and secrets', () => {
    expect(maskPii({ email: 'sarah@example.test', phone: '+1 555 1234', nested: { apiKey: 'sk-1', note: 'mail bob@x.test now' } })).toEqual({
      email: 's***@example.test',
      phone: '***',
      nested: { apiKey: '***', note: 'mail b***@x.test now' },
    })
  })
  it('stores and lists traces per conversation', () => {
    const { db } = seededDb()
    conv(db, 'c1')
    const repo = createTraceRepo(db, clock)
    const t = { id: 'r1', userMessageId: 'm1', status: 'completed', createdAt: 'x' } as never
    repo.save('c1', t)
    expect(repo.list('c1')).toHaveLength(1)
    expect(repo.list('other')).toEqual([])
  })
})

describe('reporter', () => {
  const rec = (over: Partial<StepRecord>): StepRecord => ({ id: 's1', actionId: 'M01.A01', name: 'Create contact', status: 'succeeded', verified: 'yes', outcome: 'written', ...over })
  it('counts come from the records and failures never read as success', () => {
    const r = report({ kind: 'plan' }, [rec({}), rec({ id: 's2', status: 'failed', reason: 'Boom.', verified: 'not_available', outcome: undefined }), rec({ id: 's3', status: 'skipped', reason: 'x', outcome: undefined })])
    expect(r.status).toBe('partial')
    expect(r.text).toMatch(/Partly done. 1 of 3/)
    expect(r.text).toContain('failed. Boom.')
  })
  it('a run with no success is a failure', () => {
    const r = report({ kind: 'plan' }, [rec({ status: 'failed', reason: 'No.', outcome: undefined })])
    expect(r.status).toBe('failed')
    expect(r.text).not.toMatch(/^Done/)
  })
  it('does not claim verification when there was none', () => {
    expect(report({ kind: 'plan' }, [rec({ verified: 'not_available' })]).text).toContain('Not independently verified')
  })
  it('an unsupported plan with no text still says so', () => {
    expect(report({ kind: 'unsupported' }, []).text).toMatch(/cannot do that/)
  })
})
