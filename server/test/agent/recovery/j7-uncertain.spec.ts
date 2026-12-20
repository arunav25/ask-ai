import { afterEach, describe, expect, it } from 'vitest'
import { cleanup } from '../../helpers.js'
import { type World, WRITE, approve, bootWorld, contactIds, opRows, ownerOf, retry } from './world.js'

let w: World | undefined
afterEach(async () => {
  if (w) {
    await w.close()
    cleanup(w.t.dir)
  }
  w = undefined
})

describe('J7 uncertain writes and timeouts', () => {
  it('a write that committed but reported an error is reconciled by a read, not written twice', async () => {
    w = await bootWorld({ rules: [{ actionId: WRITE, callIndex: 2, effect: { kind: 'commit_then_fail' } }] })
    const ids = contactIds(w).slice(0, 4)
    const held = await w.holdBatch(ids)
    const r = await approve(w, held)
    expect(r.body.run.status).toBe('completed')
    expect(r.body.run.counts).toMatchObject({ succeeded: 4, failed: 0 })
    // 4 writes + 0 repeats: the second was found already applied.
    expect(w.writes()).toBe(4)
    expect(ids.map((id) => ownerOf(w!, id))).toEqual(Array(4).fill('u-rep-eli'))
    expect(opRows(w, held.confirmationId).length).toBe(4)
  })

  it('a timeout is retried within bounds, then reported as failed with a retry offer', async () => {
    w = await bootWorld({ rules: [{ actionId: WRITE, callIndex: [1, 2, 3], effect: { kind: 'timeout' } }], config: { ASK_AI_ACTION_TIMEOUT_MS: 50 } })
    const ids = contactIds(w).slice(0, 3)
    const held = await w.holdBatch(ids)
    const r = await approve(w, held)
    expect(r.body.run.status).toBe('partial')
    expect(r.body.run.counts).toMatchObject({ succeeded: 2, failed: 1, retryable: 1 })
    const bad = r.body.run.steps.find((s: { status: string }) => s.status === 'failed')
    expect(bad).toMatchObject({ attempts: 3, errorClass: 'uncertain', retryable: true })
    expect(bad.reason).toMatch(/took too long/)
    expect(w.writes()).toBe(3 + 2)
    expect(ownerOf(w, bad.targets[0].slice(4))).not.toBe('u-rep-eli')
    // The retry finishes the run without touching the finished steps.
    const again = await retry(w, held)
    expect(again.body.run.status).toBe('completed')
    expect(w.writes()).toBe(3 + 2 + 1)
  })

  it('never retries validation, permission or confirmation errors, and not expected domain errors', async () => {
    w = await bootWorld({ rules: [{ actionId: WRITE, callIndex: 1, effect: { kind: 'fail_definite', reason: 'not_found' } }] })
    const ids = contactIds(w).slice(0, 2)
    const held = await w.holdBatch(ids, { extra: [{ id: 'bad', actionId: WRITE, args: { id: ids[0], ownerId: 12 } as never, dependsOn: [] }] })
    const r = await approve(w, held)
    const bad = r.body.run.steps.find((s: { id: string }) => s.id === 'bad')
    expect(bad).toMatchObject({ status: 'failed', errorClass: 'definite' })
    expect(bad.retryable).toBeUndefined()
    expect(bad.attempts).toBeUndefined()
    expect(r.body.run.counts.retryable).toBe(0)
    // 2 steps + 0 repeats. The invalid step never reaches the handler.
    expect(w.writes()).toBe(2)
    const again = await retry(w, held)
    expect(again.body.error.code).toBe('nothing_to_retry')
  })
})
