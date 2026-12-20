import { describe, expect, it } from 'vitest'
import { createExecutor } from '../../src/agent/executor.js'
import { createOperationRepo } from '../../src/agent/operations.js'
import { emptyContext } from '../../src/agent/types.js'
import type { Plan } from '../../src/agent/types.js'
import type { DispatchFailure, DispatchResult, Dispatcher } from '../../src/registry/dispatcher.js'
import type { Registry } from '../../src/registry/registry.js'
import type { Effect, VerifyHint } from '../../src/registry/types.js'
import { fixedClock } from '../../src/runtime.js'
import { seededDb } from '../helpers.js'

const clock = fixedClock('2026-01-05T09:00:00.000Z')
const meta = { actionId: 'x', requestId: 'r', effects: [] as Effect[], startedAt: 'x', durationMs: 0 }
const ok = (output: unknown): DispatchResult => ({ ok: true, output, meta })
const fail = (e: Partial<DispatchFailure>): DispatchResult => ({
  ok: false,
  error: { code: 'handler_error', message: 'Boom.', actionId: 'x', ...e },
  meta,
})

const hint: VerifyHint = {
  readActionId: 'R.get',
  readInput: (o) => ({ id: o.id }),
  compare: ['name', 'email'],
  findExisting: {
    readActionId: 'R.find',
    readInput: (a) => ({ email: a.email }),
    pick: (o) => o.items?.[0]?.id,
  },
}
const entry = (name: string, effects: Effect[], verify?: VerifyHint) => ({ summary: { name, effects }, action: { verify } })
const actions: Record<string, ReturnType<typeof entry>> = {
  'W.create': entry('Create', ['write'], hint),
  'W.assign': entry('Assign', ['write'], { readActionId: 'R.get', readInput: (o) => ({ id: o.id }), compare: ['ownerId'] }),
  'R.search': entry('Search', ['read']),
  'D.remove': entry('Remove', ['destructive']),
}
const registry = { get: (id: string) => actions[id] } as unknown as Registry

type Handler = (input: Record<string, unknown>) => DispatchResult
function setup(handlers: Record<string, Handler>) {
  const { db } = seededDb()
  db.run('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)', 'c1', 'x', 'x')
  const calls: Array<{ id: string; input: Record<string, unknown> }> = []
  const dispatcher: Dispatcher = {
    async dispatch(id, input) {
      calls.push({ id, input: input as Record<string, unknown> })
      const h = handlers[id]
      return h ? h(input as Record<string, unknown>) : fail({ code: 'unknown_action' })
    },
  }
  const ops = createOperationRepo(db, clock)
  const exec = createExecutor({ registry, dispatcher, ops, db, clock })
  const run = (plan: Plan, conversationId = 'c1') => exec.run({ plan, conversationId, requestId: 'req', ctx: emptyContext(conversationId) })
  return { run, calls, ops }
}

const step = (id: string, actionId: string, args: Record<string, unknown> = {}, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const stored = { id: 'k1', name: 'Sarah Chen', email: 'sarah@example.test' }

describe('executor', () => {
  it('resolves references from a finished step and verifies the write by a separate read', async () => {
    const { run, calls } = setup({
      'W.create': () => ok(stored),
      'R.get': () => ok(stored),
      'W.assign': () => ok({ id: 'k1', ownerId: 'u1' }),
    })
    const r = await run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'Sarah Chen', email: stored.email }), step('s2', 'W.assign', { id: { $ref: 's1.id' }, ownerId: 'u1' }, ['s1'])] })
    expect(r.steps.map((s) => [s.status, s.verified])).toEqual([
      ['succeeded', 'yes'],
      ['failed', 'no'], // the read stub returns the contact without ownerId, so the assignment does not verify
    ])
    expect(calls.find((c) => c.id === 'W.assign')?.input.id).toBe('k1')
    expect(calls.filter((c) => c.id === 'R.get').length).toBe(2)
  })

  it('skips dependents of a failed step and never calls their handler', async () => {
    const { run, calls } = setup({ 'W.create': () => fail({ code: 'input_invalid', message: 'Bad.' }), 'W.assign': () => ok({}) })
    const r = await run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'A' }), step('s2', 'W.assign', { id: { $ref: 's1.id' } }, ['s1'])] })
    expect(r.steps.map((s) => s.status)).toEqual(['failed', 'skipped'])
    expect(calls.map((c) => c.id)).toEqual(['W.create'])
  })

  it('fails a write whose read-back differs from the write output', async () => {
    const { run } = setup({ 'W.create': () => ok(stored), 'R.get': () => ok({ ...stored, email: 'other@example.test' }) })
    const r = await run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'Sarah Chen', email: stored.email })] })
    expect(r.steps[0]).toMatchObject({ status: 'failed', verified: 'no' })
  })

  it('reports a failed read-back when the record cannot be read', async () => {
    const { run } = setup({ 'W.create': () => ok(stored), 'R.get': () => fail({ code: 'handler_error' }) })
    const r = await run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'Sarah Chen', email: stored.email })] })
    expect(r.steps[0]).toMatchObject({ status: 'failed', verified: 'no' })
  })

  it('reconciles an uncertain write (mayHaveCommitted) to the record that exists', async () => {
    const { run } = setup({
      'W.create': () => fail({ message: 'Timed out.', mayHaveCommitted: true }),
      'R.find': () => ok({ items: [{ id: 'k1' }] }),
      'R.get': () => ok(stored),
    })
    const r = await run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'Sarah Chen', email: stored.email })] })
    expect(r.steps[0]).toMatchObject({ status: 'succeeded', outcome: 'written', verified: 'yes' })
  })

  it('reports a failure when an uncertain write left no record', async () => {
    const { run } = setup({
      'W.create': () => fail({ message: 'Timed out.', mayHaveCommitted: true }),
      'R.find': () => ok({ items: [] }),
    })
    const r = await run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'Sarah Chen', email: stored.email })] })
    expect(r.steps[0]).toMatchObject({ status: 'failed', mayHaveCommitted: true })
  })

  it('treats a duplicate error as already existing only when the record matches the request', async () => {
    const dup = { 'W.create': () => fail({ code: 'handler_error', reason: 'duplicate' }), 'R.find': () => ok({ items: [{ id: 'k1' }] }), 'R.get': () => ok(stored) }
    const same = await setup(dup).run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'Sarah Chen', email: 'SARAH@example.test' })] })
    expect(same.steps[0]).toMatchObject({ status: 'succeeded', outcome: 'already_existed', verified: 'yes' })

    const other = await setup(dup).run({ kind: 'plan', steps: [step('s1', 'W.create', { name: 'Someone Else', email: stored.email })] })
    expect(other.steps[0]).toMatchObject({ status: 'failed', verified: 'no' })
  })

  it('replays a finished operation without calling the write handler again', async () => {
    const { run, calls } = setup({ 'W.create': () => ok(stored), 'R.get': () => ok(stored) })
    const plan: Plan = { kind: 'plan', steps: [step('s1', 'W.create', { name: 'Sarah Chen', email: stored.email })] }
    await run(plan)
    const again = await run(plan)
    expect(again.steps[0]).toMatchObject({ status: 'succeeded', outcome: 'replayed', verified: 'yes' })
    expect(calls.filter((c) => c.id === 'W.create')).toHaveLength(1)
  })

  it('blocks actions that need confirmation and unknown actions without calling a handler', async () => {
    const { run, calls } = setup({ 'D.remove': () => ok({}) })
    const r = await run({ kind: 'plan', steps: [step('s1', 'D.remove', { id: 'x' }), step('s2', 'N.none')] })
    expect(r.steps.map((s) => s.status)).toEqual(['blocked', 'failed'])
    expect(calls).toHaveLength(0)
  })

  it('asks which one when a single-element reference matches several records', async () => {
    const { run } = setup({ 'R.search': () => ok({ items: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }), 'W.assign': () => ok({}) })
    const r = await run({ kind: 'plan', steps: [step('s1', 'R.search'), step('s2', 'W.assign', { id: { $ref: 's1.items[].id' } }, ['s1'])] })
    expect(r.steps.map((s) => s.status)).toEqual(['succeeded', 'needs_input'])
    expect(r.ctx.pending?.options).toHaveLength(2)
  })
})
