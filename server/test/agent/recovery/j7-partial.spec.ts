import { afterEach, describe, expect, it } from 'vitest'
import { type World, WRITE, approve, bootWorld, contactIds, opRows, ownedBy, ownerOf, retry } from './world.js'
import { cleanup } from '../../helpers.js'

let w: World | undefined
afterEach(async () => {
  if (w) {
    await w.close()
    cleanup(w.t.dir)
  }
  w = undefined
})

const ids = () => contactIds(w!)
/** Fixed failure targets: the 7th, 23rd and 41st contact by sorted id. */
const failing = (all: string[]) => [all[6], all[22], all[40]] as string[]
const transient = (id: string) => ({ actionId: WRITE, targetId: id, times: 3, effect: { kind: 'fail_transient' as const } })

describe('J7 partial success', () => {
  it('reports 47 done and 3 failed, retries only the failures, and ends with 50 unique writes', async () => {
    const all = (await (async () => {
      const probe = await bootWorld()
      const x = contactIds(probe)
      await probe.close()
      cleanup(probe.t.dir)
      return x
    })()) as string[]
    w = await bootWorld({ rules: failing(all).map(transient) })
    const held = await w.holdBatch(ids())
    const before = ownedBy(w, 'u-rep-eli')

    const first = await approve(w, held)
    expect(first.status).toBe(200)
    expect(first.body.run.status).toBe('partial')
    expect(first.body.run.counts).toMatchObject({ succeeded: 47, failed: 3, retryable: 3 })
    expect(first.body.assistantMessage.content).toMatch(/Partly done\. 47 of 50 steps completed, 3 failed/)
    const failedSteps = first.body.run.steps.filter((s: { status: string }) => s.status === 'failed')
    expect(failedSteps.map((s: { targets: string[] }) => s.targets[0]).sort()).toEqual(failing(ids()).map((id) => `M01:${id}`).sort())
    expect(failedSteps.every((s: { attempts: number; retryable: boolean; reason: string }) => s.attempts === 3 && s.retryable && /Stopped after 3 attempts/.test(s.reason))).toBe(true)
    // The saved trace keeps the retry history: attempts, error class and whether a retry is allowed.
    const traced = (await w.get(`/api/conversations/${held.conversationId}/traces`)).body.traces.flatMap((t: { steps: Array<Record<string, unknown>> }) => t.steps)
    const tracedFailed = traced.filter((x: { status: string }) => x.status === 'failed')
    expect(tracedFailed).toHaveLength(3)
    expect(tracedFailed.every((x: { attempts: number; errorClass: string; retryable: boolean }) => x.attempts === 3 && x.errorClass === 'transient' && x.retryable === true)).toBe(true)
    expect(first.body.run.failures).toMatchObject([{ class: 'transient', count: 3, retryable: true }])
    // Retries are bounded: 47 + 3 steps x 3 attempts, with a backoff wait between attempts.
    expect(w.writes()).toBe(47 + 9)
    expect(w.sleeps.length).toBe(6)
    expect(ownedBy(w, 'u-rep-eli') - before).toBe(47)
    for (const id of failing(ids())) expect(ownerOf(w, id)).not.toBe('u-rep-eli')

    const second = await retry(w, held)
    expect(second.status).toBe(200)
    expect(second.body.retried).toBe(3)
    expect(second.body.run.status).toBe('completed')
    expect(second.body.run.counts).toMatchObject({ succeeded: 50, failed: 0 })
    // Only the 3 failed steps reached the write handler again.
    expect(w.writes()).toBe(47 + 9 + 3)
    expect(ownedBy(w, 'u-rep-eli') - before).toBe(50)
    // One operation row per step: keys stay unique and are reused.
    const rows = opRows(w, held.confirmationId)
    expect(rows.length).toBe(50)
    expect(new Set(rows.map((r) => r.op_key)).size).toBe(50)
    expect(rows.every((r) => r.status === 'done')).toBe(true)
    // The first 47 keep their first outcome. They are not reported as "already done".
    expect(second.body.run.steps.filter((s: { outcome: string }) => s.outcome === 'written').length).toBe(50)
  })

  it('retries only eligible failures: a definite failure stays failed and is not dispatched again', async () => {
    const probe = await bootWorld()
    const all = contactIds(probe)
    await probe.close()
    cleanup(probe.t.dir)
    const [a, b, c] = failing(all) as [string, string, string]
    w = await bootWorld({ rules: [transient(a), transient(b), { actionId: WRITE, targetId: c, effect: { kind: 'fail_definite', reason: 'invalid_state' } }] })
    const held = await w.holdBatch(ids())
    const first = await approve(w, held)
    expect(first.body.run.counts).toMatchObject({ succeeded: 47, failed: 3, retryable: 2 })
    // A definite failure is dispatched once. The two transient ones use all 3 attempts.
    expect(w.writes()).toBe(47 + 1 + 3 + 3)
    const second = await retry(w, held)
    expect(second.body.retried).toBe(2)
    expect(second.body.run.counts).toMatchObject({ succeeded: 49, failed: 1, retryable: 0 })
    expect(w.writes()).toBe(47 + 1 + 3 + 3 + 2)
    expect(ownerOf(w, c)).not.toBe('u-rep-eli')
    // Nothing is left to retry.
    const third = await retry(w, held)
    expect(third.status).toBe(409)
    expect(third.body.error.code).toBe('nothing_to_retry')
    expect(w.writes()).toBe(47 + 1 + 3 + 3 + 2)
  })

  it('does not write a record the first run skipped for scope when it retries a failure', async () => {
    const probe = await bootWorld()
    const all = contactIds(probe)
    await probe.close()
    cleanup(probe.t.dir)
    const failed = all[3] as string
    w = await bootWorld({ rules: [transient(failed)] })
    // The archive step targets a calendar that is already archived, so the first run skips it for scope.
    const archive = { id: 'sx', actionId: 'M20.A10', args: { calendarId: 'cal-legacy', expectedVersion: 1 } as Record<string, unknown>, dependsOn: [] as string[] }
    const held = await w.holdBatch(ids().slice(0, 6), { extra: [archive] })
    const first = await approve(w, held)
    expect(first.status).toBe(200)
    expect(first.body.run.counts).toMatchObject({ failed: 1 })
    const skippedIds = (r: { steps: { id: string; status: string }[] }) => r.steps.filter((s) => s.status === 'skipped').map((s) => s.id)
    expect(skippedIds(first.body.run)).toEqual(['sx'])
    const writesBefore = w.writes()
    const second = await retry(w, held)
    expect(second.status).toBe(200)
    expect(skippedIds(second.body.run)).toEqual(['sx'])
    expect(w.t.db.get<{ status: string }>('SELECT status FROM calendars WHERE id = ?', 'cal-legacy')?.status).toBe('archived')
    // Only the failed step reached the handler again.
    expect(w.writes()).toBe(writesBefore + 1)
  })

  it('refuses a retry from another conversation or actor', async () => {
    w = await bootWorld()
    const held = await w.holdBatch(ids().slice(0, 6))
    await approve(w, held)
    const other = await w.post(`/api/confirmations/${held.confirmationId}/retry-failed`, { conversationId: 'someone-else' })
    expect(other.status).toBe(403)
    expect(other.body.error.code).toBe('confirmation_forbidden')
    const missing = await w.post('/api/confirmations/nope/retry-failed', { conversationId: held.conversationId })
    expect(missing.status).toBe(404)
  })
})
