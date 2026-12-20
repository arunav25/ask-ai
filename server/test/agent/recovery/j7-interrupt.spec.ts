import { afterEach, describe, expect, it } from 'vitest'
import { mintGrant } from '../../../src/agent/confirmGrant.js'
import { cleanup } from '../../helpers.js'
import { type World, WRITE, approve, bootWorld, contactIds, opRows, ownedBy, ownerOf, retry } from './world.js'
import { DEFAULT_ACTOR } from '../../../src/registry/context.js'

const open: World[] = []
afterEach(async () => {
  for (const w of open.splice(0)) {
    await w.close().catch(() => undefined)
    cleanup(w.t.dir)
  }
})
const boot = async (o: Parameters<typeof bootWorld>[0] = {}) => {
  const w = await bootWorld(o)
  open.push(w)
  return w
}

describe('J7 cancellation', () => {
  it('stops before the next step: done steps stay done, the rest are reported as not run, nothing runs after', async () => {
    const ref: { w?: World } = {}
    let conv = ''
    const w = await boot({ rules: [{ actionId: WRITE, callIndex: 5, effect: { kind: 'before', run: () => void ref.w?.svc.control.abort(conv) } }] })
    ref.w = w
    const ids = contactIds(w).slice(0, 20)
    const ownedBefore = ownedBy(w, 'u-rep-eli')
    const held = await w.holdBatch(ids)
    conv = held.conversationId
    const r = await approve(w, held)
    expect(r.status).toBe(200)
    expect(r.body.run.counts).toMatchObject({ succeeded: 5, cancelled: 15, failed: 0, retryable: 15 })
    expect(r.body.assistantMessage.content).toMatch(/15 not run because the run was stopped/)
    expect(w.writes()).toBe(5)
    expect(ownedBy(w, 'u-rep-eli')).toBe(5 + ownedBefore)
    // Continue: only the 15 that did not run are written.
    const again = await retry(w, held)
    expect(again.body.retried).toBe(15)
    expect(again.body.run.counts).toMatchObject({ succeeded: 20, cancelled: 0 })
    expect(w.writes()).toBe(20)
    expect(opRows(w, held.confirmationId).length).toBe(20)
  })

  it('cancel with nothing running is a safe no-op, and another actor gets 404', async () => {
    const w = await boot()
    const held = await w.holdBatch(contactIds(w).slice(0, 2))
    const r = await w.post(`/api/conversations/${held.conversationId}/cancel`)
    expect(r.body).toEqual({ cancelled: false })
    expect((await w.post('/api/conversations/not-mine/cancel')).status).toBe(404)
  })
})

describe('restart mid-run', () => {
  it('shows the same run after a restart and resumes without writing the finished steps again', async () => {
    const first = await boot()
    const all = contactIds(first)
    const dir = first.t.dir
    const held = await first.holdBatch(all)
    // The run is approved, 20 writes commit, then the process dies before the result is saved.
    expect(first.svc.confirmations.transition(held.confirmationId, 'pending', 'approved', { approvedAt: '2026-01-05T09:00:00.000Z' })).toBe(true)
    const row = first.svc.confirmations.get(held.confirmationId)!
    const ctx = first.svc.contexts.load(held.conversationId)
    const res = await first.svc.executor.run({
      plan: { kind: 'plan', steps: row.plan.steps!.slice(0, 20) },
      conversationId: held.conversationId,
      requestId: `confirm-${row.id}`,
      ctx,
      actor: DEFAULT_ACTOR,
      mode: 'confirmed',
      confirmation: { id: row.id, grant: mintGrant({ confirmationId: row.id, actionIds: [WRITE] }), revision: row.revision, allowedTargets: new Set(row.scopeIds), skipped: new Map() },
    })
    expect(res.steps.every((s) => s.status === 'succeeded')).toBe(true)
    const owned = ownedBy(first, 'u-rep-eli')
    await first.t.app.close()
    first.t.db.close()
    open.pop()

    // New process, same data dir.
    const second = await bootWorld({ dir })
    open.push(second)
    const status = await second.get(`/api/confirmations/${held.confirmationId}/run?conversationId=${held.conversationId}`)
    expect(status.status).toBe(200)
    expect(status.body.state).toBe('interrupted')
    expect(status.body.steps.filter((s: { state: string }) => s.state === 'done').length).toBe(20)
    expect(status.body.steps.filter((s: { state: string }) => s.state === 'not_run').length).toBe(30)
    // Reading the status never writes.
    expect(second.writes()).toBe(0)
    expect(ownedBy(second, 'u-rep-eli')).toBe(owned)

    const resumed = await second.post(`/api/confirmations/${held.confirmationId}/resume`, { conversationId: held.conversationId })
    expect(resumed.status).toBe(200)
    expect(resumed.body.run.status).toBe('completed')
    expect(resumed.body.run.counts).toMatchObject({ succeeded: 50, failed: 0 })
    // Only the 30 steps that were not done reached the handler.
    expect(second.writes()).toBe(30)
    expect(ownedBy(second, 'u-rep-eli')).toBe(50)
    const rows = opRows(second, held.confirmationId)
    expect(rows.length).toBe(50)
    expect(new Set(rows.map((r) => r.op_key)).size).toBe(50)
    // The finished run is the same run on a second look, and a second resume repeats nothing.
    const again = await second.post(`/api/confirmations/${held.confirmationId}/resume`, { conversationId: held.conversationId })
    expect(again.body.run).toEqual(resumed.body.run)
    expect(second.writes()).toBe(30)
    const done = await second.get(`/api/confirmations/${held.confirmationId}/run?conversationId=${held.conversationId}`)
    expect(done.body.state).toBe('finished')
    // An approve with the token after the result exists also replays.
    const replay = await approve(second, held)
    expect(replay.body.replayed).toBe(true)
    expect(second.writes()).toBe(30)
  })
})

describe('concurrent edit', () => {
  it('rejects a stale write with an explanation and does not overwrite the newer value', async () => {
    const ref: { w?: World } = {}
    const ids = ['contact-sarah-chen', 'contact-sarah-okafor'] as const
    const w = await boot({ rules: [{ actionId: WRITE, targetId: ids[0], effect: { kind: 'before', run: () => ref.w?.t.db.run("UPDATE contacts SET version = version + 1, owner_id = 'u-rep-dev' WHERE id = ?", ids[0]) } }] })
    ref.w = w
    const versions = ids.map((id) => w.t.db.get<{ version: number }>('SELECT version FROM contacts WHERE id = ?', id)!.version)
    const held = await w.holdBatch([], {
      extra: ids.map((id, i) => ({ id: `e${i}`, actionId: WRITE, args: { id, ownerId: 'u-rep-eli', expectedVersion: versions[i] as number }, dependsOn: [] })),
    })
    const r = await approve(w, held)
    expect(r.body.run.counts).toMatchObject({ succeeded: 1, failed: 1, retryable: 0 })
    const bad = r.body.run.steps.find((s: { status: string }) => s.status === 'failed')
    expect(bad).toMatchObject({ errorClass: 'conflict' })
    expect(bad.reason).toMatch(/changed by someone else/)
    expect(bad.reason).toMatch(/Nothing was overwritten/)
    expect(bad.attempts).toBeUndefined()
    expect(ownerOf(w, ids[0] as string)).toBe('u-rep-dev')
    expect(ownerOf(w, ids[1] as string)).toBe('u-rep-eli')
    expect(w.writes()).toBe(2)
    expect(r.body.run.failures[0]).toMatchObject({ class: 'conflict', retryable: false })
    expect((await retry(w, held)).body.error.code).toBe('nothing_to_retry')
  })
})
