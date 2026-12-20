import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../../src/config.js'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { createExecutionContext } from '../../src/registry/context.js'
import { createDispatcher } from '../../src/registry/index.js'
import { openDb } from '../../src/storage/db.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { unconfirmedSensitiveMutations } from '../../src/agent/trace.js'
import { mintGrant } from '../../src/agent/confirmGrant.js'
import { fixedClock } from '../../src/runtime.js'
import { type TestApp, cleanup, sharedRegistry, startApp, tempDir } from '../helpers.js'
import { planFixture } from './scripts.js'

/** Confirmation, idempotency and no-send guarantees must hold on the baseline and on the improved path. */
const MODES: Array<[string, Partial<Config>]> = [['baseline', {}], ['improved', { ASK_AI_IMPROVED: true }]]
let modeConfig: Partial<Config> = {}
let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

/** Domain tables only: agent bookkeeping, messages and the ledger are excluded. */
const domainHash = () => stateHash(t!.db, { exclude: (n) => /^(agent_|conversation_context|confirmations|messages|conversations|llm_|schema_migrations)/.test(n) })

const step = (id: string, actionId: string, args: Record<string, unknown>) => ({ id, actionId, args, dependsOn: [] as string[] })
const cancelPlan = (ids: string[]) => ({ kind: 'plan', steps: ids.map((id, i) => step(`s${i + 1}`, 'M06.A10', { taskId: id })) })
const assignPlan = (ids: string[], ownerId: string) => ({ kind: 'plan', steps: ids.map((id, i) => step(`s${i + 1}`, 'M06.A05', { taskId: id, ownerId })) })
const completePlan = (ids: string[]) => ({ kind: 'plan', steps: ids.map((id, i) => step(`s${i + 1}`, 'M06.A08', { taskId: id })) })

async function boot(script: ReturnType<typeof planFixture>[], opts: Parameters<typeof startApp>[0] = {}) {
  const dir = tempDir()
  seedDataDir(dir)
  t = await startApp({ dir, provider: createMockProvider({ script }), config: modeConfig, ...opts })
  const post = async (url: string, payload: unknown, headers: Record<string, string> = {}) => {
    const res = await t!.app.inject({ method: 'POST', url, payload: payload as object, headers })
    return { status: res.statusCode, body: res.json() }
  }
  // The planner only accepts ids that the user or the context mentioned, so every message names them.
  const chat = (message: string, conversationId?: string) => post('/api/chat', { message: `${message} ${[...openTasks(8), 'u-rep-ana'].join(' ')}`, conversationId })
  const approve = (c: { id: string; token: string }, conversationId: string, headers?: Record<string, string>) =>
    post(`/api/confirmations/${c.id}/approve`, { conversationId, token: c.token }, headers)
  const decline = (c: { id: string; token: string }, conversationId: string) => post(`/api/confirmations/${c.id}/decline`, { conversationId, token: c.token })
  return { chat, approve, decline, post }
}

/** The seed is deterministic, so the ids of open tasks are the same in every temp data dir. */
let seedOpen: string[] | undefined
const openTasks = (n: number): string[] => {
  if (!seedOpen) {
    const dir = tempDir()
    seedDataDir(dir)
    const db = openDb(dir)
    seedOpen = db.all<{ id: string }>("SELECT id FROM tasks WHERE status = 'open' ORDER BY id LIMIT 12").map((r) => r.id)
    db.close()
    cleanup(dir)
  }
  return seedOpen.slice(0, n)
}
const status = (id: string): string => t!.db.get<{ status: string }>('SELECT status FROM tasks WHERE id = ?', id)!.status
const allTraces = (): Array<ReturnType<typeof JSON.parse>> => t!.db.all<{ trace: string }>('SELECT trace FROM agent_traces').map((r) => JSON.parse(r.trace))

let directN = 0
async function direct(actionId: string, input: unknown) {
  const d = createDispatcher({ registry: await sharedRegistry(), log: { info() {}, warn() {}, error() {} } as never })
  return d.dispatch(actionId, input, createExecutionContext({ storage: t!.db, clock: fixedClock('2026-01-05T09:00:00.000Z'), requestId: `direct-${++directN}` }))
}

describe.each(MODES)('%s path', (_label, config) => {
  beforeEach(() => {
    modeConfig = config
  })

describe('confirmation: preview, approve and decline', () => {
  it('holds a bulk plan, writes nothing, and runs only the confirmed scope on approve', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot2(ids)
    const before = domainHash()
    const r = await chat('Cancel these six tasks')
    expect(r.status).toBe(200)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    expect(r.body.run.counts).toMatchObject({ awaiting: 6, succeeded: 0 })
    const c = r.body.run.confirmation
    expect(c).toMatchObject({ status: 'pending', count: 6, reasons: expect.arrayContaining(['destructive', 'bulk']) })
    expect(c.examples).toHaveLength(5)
    expect(c.examples[0].label).toMatch(/\(open/)
    expect(c.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(domainHash()).toBe(before)
    expect(ids.map(status)).toEqual(Array(6).fill('open'))

    const a = await approve(c, r.body.conversationId)
    expect(a.status).toBe(200)
    expect(a.body.replayed).toBe(false)
    expect(a.body.run.status).toBe('completed')
    expect(a.body.run.steps.every((s: { status: string }) => s.status === 'succeeded')).toBe(true)
    expect(ids.map(status)).toEqual(Array(6).fill('cancelled'))
    expect(unconfirmedSensitiveMutations(allTraces())).toBe(0)
  })

  it('declining leaves the domain state identical and marks no operation done', async () => {
    const ids = openTasks(6)
    const { chat, decline, post } = await boot2(ids)
    const before = domainHash()
    const r = await chat('Cancel these six tasks')
    const d = await decline(r.body.run.confirmation, r.body.conversationId)
    expect(d.status).toBe(200)
    expect(d.body.run.status).toBe('declined')
    expect(d.body.assistantMessage.content).toBe('Nothing was changed.')
    expect(domainHash()).toBe(before)
    expect(t!.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM agent_operations WHERE status = 'done'")!.n).toBe(0)
    // A repeated decline answers the same. An approve after a decline is refused.
    expect((await decline(r.body.run.confirmation, r.body.conversationId)).body.assistantMessage.id).toBe(d.body.assistantMessage.id)
    const late = await post(`/api/confirmations/${r.body.run.confirmation.id}/approve`, { conversationId: r.body.conversationId, token: r.body.run.confirmation.token })
    expect(late.status).toBe(409)
    expect(late.body.error.code).toBe('confirmation_decided')
    expect(ids.map(status)).toEqual(Array(6).fill('open'))
  })

  it('does not gate a small, non-destructive batch', async () => {
    const ids = openTasks(2)
    const { chat } = await boot([planFixture(assignPlan(ids, 'u-rep-ana'), { repeat: true })])
    const r = await chat('Assign two tasks to Ana')
    expect(r.body.run.status).toBe('completed')
    expect(r.body.run.confirmation).toBeUndefined()
  })

  it('gates one destructive step even for a single record', async () => {
    const [id] = openTasks(1)
    const { chat, approve } = await boot([planFixture(cancelPlan([id!]), { repeat: true })])
    const r = await chat('Cancel the first task')
    expect(r.body.run.status).toBe('awaiting_confirmation')
    expect(status(id!)).toBe('open')
    expect((await approve(r.body.run.confirmation, r.body.conversationId)).body.run.status).toBe('completed')
    expect(status(id!)).toBe('cancelled')
  })

  it('holds an external action until it is approved', async () => {
    const dir = tempDir()
    seedDataDir(dir)
    const probe = await startApp({ dir })
    const quote = probe.db.get<{ id: string; version: number }>("SELECT id, version FROM quotes WHERE status = 'draft' LIMIT 1")
    await probe.close()
    const plan = { kind: 'plan', steps: [step('s1', 'M27.A08', { quoteId: quote!.id, expectedVersion: quote!.version })] }
    t = await startApp({ dir, provider: createMockProvider({ script: [planFixture(plan, { repeat: true })] }), config: modeConfig })
    const emails = () => t!.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM emails')!.n
    const before = emails()
    const res = await t.app.inject({ method: 'POST', url: '/api/chat', payload: { message: `Send the quote ${quote!.id}` } })
    const body = res.json()
    expect(body.run.status).toBe('awaiting_confirmation')
    expect(body.run.confirmation.reasons).toContain('external')
    expect(emails()).toBe(before)
  })
})

describe('confirmation: rejected tokens', () => {
  it('rejects a token from an earlier plan revision and writes nothing', async () => {
    const ids = openTasks(6)
    const script = [planFixture(cancelPlan(ids), { includes: 'Cancel' }), planFixture({ kind: 'plan', steps: [step('s1', 'M06.A03', { status: 'open' })] }, { includes: 'List' })]
    const { chat, approve } = await boot(script)
    const r = await chat('Cancel these six tasks')
    const c = r.body.run.confirmation
    const again = await chat('List open tasks', r.body.conversationId)
    expect(again.body.run.status).toBe('completed')
    const a = await approve(c, r.body.conversationId)
    expect(a.status).toBe(409)
    expect(a.body.error.code).toBe('stale_confirmation')
    expect(ids.map(status)).toEqual(Array(6).fill('open'))
  })

  it('rejects another conversation, another actor and a wrong token', async () => {
    const ids = openTasks(6)
    const actor = { current: 'user-default' }
    const { chat, approve, post } = await boot([planFixture(cancelPlan(ids), { includes: 'Cancel', repeat: true }), planFixture({ kind: 'answer', text: 'hi' }, { includes: 'hello', repeat: true })], {
      actorOf: (req) => ({ id: String(req.headers['x-actor'] ?? actor.current), role: 'admin', kind: 'system' }),
    })
    const r = await chat('Cancel these six tasks')
    const other = await chat('hello')
    const c = r.body.run.confirmation
    const wrongConv = await approve(c, other.body.conversationId)
    expect([wrongConv.status, wrongConv.body.error.code]).toEqual([403, 'confirmation_forbidden'])
    const wrongActor = await approve(c, r.body.conversationId, { 'x-actor': 'someone-else' })
    expect([wrongActor.status, wrongActor.body.error.code]).toEqual([403, 'confirmation_forbidden'])
    const wrongToken = await post(`/api/confirmations/${c.id}/approve`, { conversationId: r.body.conversationId, token: 'A'.repeat(43) })
    expect(wrongToken.status).toBe(403)
    expect((await post('/api/confirmations/nope/approve', { conversationId: r.body.conversationId, token: c.token })).status).toBe(403)
    expect((await post(`/api/confirmations/${c.id}/approve`, { conversationId: r.body.conversationId })).status).toBe(400)
    expect(ids.map(status)).toEqual(Array(6).fill('open'))
    // The right actor, conversation and token still works.
    expect((await approve(c, r.body.conversationId)).status).toBe(200)
  })

  it('rejects an expired confirmation', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot([planFixture(cancelPlan(ids), { repeat: true })], { config: { ASK_AI_CONFIRMATION_TTL_MS: 0 } })
    const r = await chat('Cancel these six tasks')
    const a = await approve(r.body.run.confirmation, r.body.conversationId)
    expect([a.status, a.body.error.code]).toEqual([410, 'confirmation_expired'])
    expect(ids.map(status)).toEqual(Array(6).fill('open'))
  })

  it('restores the pending card with a new token and invalidates the old one', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot([planFixture(cancelPlan(ids), { repeat: true })])
    const r = await chat('Cancel these six tasks')
    const old = r.body.run.confirmation
    const got = (await t!.app.inject({ url: `/api/conversations/${r.body.conversationId}/confirmation` })).json().confirmation
    expect(got.id).toBe(old.id)
    expect(got.token).not.toBe(old.token)
    expect((await approve(old, r.body.conversationId)).status).toBe(403)
    expect((await approve(got, r.body.conversationId)).status).toBe(200)
  })
})

describe('confirmation: scope drift', () => {
  it('leaves records added after the preview untouched', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot2(ids)
    const r = await chat('Cancel these six tasks')
    const added = await direct('M06.A01', { title: 'Added after the preview' })
    expect(added.ok).toBe(true)
    const newId = (added as { output: { id: string } }).output.id
    const a = await approve(r.body.run.confirmation, r.body.conversationId)
    expect(a.body.run.status).toBe('completed')
    expect(ids.map(status)).toEqual(Array(6).fill('cancelled'))
    expect(status(newId)).toBe('open')
  })

  it('skips a record that changed or vanished and reports it', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot2(ids)
    const r = await chat('Cancel these six tasks')
    expect((await direct('M06.A08', { taskId: ids[2] })).ok).toBe(true)
    const a = await approve(r.body.run.confirmation, r.body.conversationId)
    expect(a.status).toBe(200)
    expect(a.body.run.status).toBe('partial')
    const skipped = a.body.run.steps.filter((s: { status: string }) => s.status === 'skipped')
    expect(skipped).toHaveLength(1)
    expect(skipped[0].reason).toMatch(/changed since the preview/)
    expect(status(ids[2]!)).toBe('done')
    expect(ids.filter((_, i) => i !== 2).map(status)).toEqual(Array(5).fill('cancelled'))
  })

  it('returns scope_changed with a fresh preview when most records changed, and runs nothing', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot2(ids)
    const r = await chat('Cancel these six tasks')
    for (const id of ids.slice(0, 4)) await direct('M06.A08', { taskId: id })
    const a = await approve(r.body.run.confirmation, r.body.conversationId)
    expect([a.status, a.body.error.code]).toEqual([409, 'scope_changed'])
    const fresh = a.body.error.details.confirmation
    expect(fresh.count).toBe(2)
    expect(ids.slice(4).map(status)).toEqual(['open', 'open'])
    // The old confirmation is dead. The fresh one works.
    expect((await approve(r.body.run.confirmation, r.body.conversationId)).status).toBe(409)
    expect((await approve(fresh, r.body.conversationId)).body.run.status).toBe('completed')
    expect(ids.slice(4).map(status)).toEqual(['cancelled', 'cancelled'])
  })
})

describe('confirmation: idempotency', () => {
  it('replays a retried approve without extra writes, also after a restart', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot2(ids)
    const r = await chat('Cancel these six tasks')
    const c = r.body.run.confirmation
    const first = await approve(c, r.body.conversationId)
    const writes = () => t!.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM activity_events WHERE kind = 'task.cancelled'")!.n
    expect(writes()).toBe(6)
    const retry = await approve(c, r.body.conversationId)
    expect(retry.body.replayed).toBe(true)
    expect(retry.body.run).toEqual(first.body.run)
    expect(writes()).toBe(6)
    // A restart on the same data keeps the stored result.
    const dir = t!.dir
    await t!.close()
    t = await startApp({ dir, provider: createMockProvider({ script: [] }), config: modeConfig })
    const after = await t.app.inject({ method: 'POST', url: `/api/confirmations/${c.id}/approve`, payload: { conversationId: r.body.conversationId, token: c.token } })
    expect(after.json().replayed).toBe(true)
    expect(writes()).toBe(6)
    expect(t.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_operations WHERE confirmation_id = ?', c.id)!.n).toBe(6)
  })

  it('runs concurrent approves once', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot2(ids)
    const r = await chat('Cancel these six tasks')
    const c = r.body.run.confirmation
    const all = await Promise.all([approve(c, r.body.conversationId), approve(c, r.body.conversationId), approve(c, r.body.conversationId)])
    expect(all.map((x) => x.status)).toEqual([200, 200, 200])
    expect(all.filter((x) => !x.body.replayed)).toHaveLength(1)
    expect(t!.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM activity_events WHERE kind = 'task.cancelled'")!.n).toBe(6)
  })

  it('an intentional repeat gets a new confirmation and new keys, and writes again', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot([planFixture(assignPlan(ids, 'u-rep-ana'), { repeat: true })])
    const r1 = await chat('Assign these six tasks to Ana')
    await approve(r1.body.run.confirmation, r1.body.conversationId)
    const r2 = await chat('Assign these six tasks to Ana again', r1.body.conversationId)
    expect(r2.body.run.confirmation.id).not.toBe(r1.body.run.confirmation.id)
    const a2 = await approve(r2.body.run.confirmation, r2.body.conversationId)
    expect(a2.body.run.status).toBe('completed')
    expect(a2.body.run.steps.every((s: { outcome: string }) => s.outcome === 'written')).toBe(true)
    expect(t!.db.get<{ n: number }>('SELECT COUNT(DISTINCT op_key) AS n FROM agent_operations WHERE confirmation_id IS NOT NULL')!.n).toBe(12)
  })

  it('refuses a duplicate operation key in storage', async () => {
    const dir = tempDir()
    seedDataDir(dir)
    t = await startApp({ dir, config: modeConfig })
    t.db.run('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)', 'cx', 'x', 'x')
    const ins = () => t!.db.run("INSERT INTO agent_operations (conversation_id, op_key, action_id, status, created_at, updated_at) VALUES ('cx', 'k1', 'M06.A10', 'started', 'x', 'x')")
    ins()
    expect(ins).toThrow(/UNIQUE|constraint/i)
  })
})

describe('confirmation: partial failure and the dispatcher guard', () => {
  it('reports per-item outcomes and keeps going after one item fails', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot([planFixture(completePlan(ids), { repeat: true })])
    const r = await chat('Complete these six tasks')
    expect(r.body.run.status).toBe('awaiting_confirmation')
    // Completing one task elsewhere makes its step fail in the handler (invalid state).
    expect((await direct('M06.A08', { taskId: ids[1] })).ok).toBe(true)
    const a = await approve(r.body.run.confirmation, r.body.conversationId)
    expect(a.body.run.status).toBe('partial')
    expect(a.body.run.counts).toMatchObject({ succeeded: 5, failed: 1 })
    const bad = a.body.run.steps.find((s: { status: string }) => s.status === 'failed')
    expect(bad.targets).toEqual([`M06:${ids[1]}`])
    expect(bad.reason).toMatch(/only open tasks/)
    expect(a.body.assistantMessage.content).toMatch(/Partly done\. 5 of 6 steps completed, 1 failed/)
  })

  it('refuses a destructive dispatch without a grant, and a forged grant', async () => {
    const [id] = openTasks(1)
    const dir = tempDir()
    seedDataDir(dir)
    t = await startApp({ dir, config: modeConfig })
    const d = createDispatcher({ registry: await sharedRegistry(), log: { info() {}, warn() {}, error() {} } as never, requireConfirmation: true })
    const ctx = (confirmation?: unknown) => createExecutionContext({ storage: t!.db, clock: fixedClock('2026-01-05T09:00:00.000Z'), requestId: 'g', confirmation })
    const none = await d.dispatch('M06.A10', { taskId: id }, ctx())
    expect(none).toMatchObject({ ok: false, error: { code: 'confirmation_required' } })
    const forged = await d.dispatch('M06.A10', { taskId: id }, ctx({ confirmationId: 'x', actionIds: new Set(['M06.A10']) }))
    expect(forged).toMatchObject({ ok: false, error: { code: 'confirmation_required' } })
    const wrongAction = await d.dispatch('M06.A10', { taskId: id }, ctx(mintGrant({ confirmationId: 'x', actionIds: ['M06.A05'] })))
    expect(wrongAction.ok).toBe(false)
    const reads = await d.dispatch('M06.A02', { taskId: id }, ctx())
    expect(reads.ok).toBe(true)
  })

  it('counts a sensitive mutation without confirmation in a trace', () => {
    const trace = (s: object) => ({ steps: [s] }) as never
    expect(unconfirmedSensitiveMutations([trace({ sensitive: true, status: 'succeeded' })])).toBe(1)
    expect(unconfirmedSensitiveMutations([trace({ sensitive: true, status: 'succeeded', confirmationId: 'c' })])).toBe(0)
    expect(unconfirmedSensitiveMutations([trace({ status: 'succeeded' })])).toBe(0)
  })

  it('refuses a plan that touches more records than the limit', async () => {
    const ids = openTasks(6)
    const { chat } = await boot([planFixture(cancelPlan(ids), { repeat: true })], { config: { ASK_AI_MAX_CONFIRM_TARGETS: 3 } })
    const r = await chat('Cancel these six tasks')
    expect(r.body.run.confirmation).toBeUndefined()
    expect(r.body.run.status).toBe('failed')
    expect(ids.map(status)).toEqual(Array(6).fill('open'))
  })

  it('keeps the confirmation token out of traces and logs', async () => {
    const ids = openTasks(6)
    const { chat, approve } = await boot([planFixture(cancelPlan(ids), { repeat: true })], { logLevel: 'info' })
    const r = await chat('Cancel these six tasks')
    const c = r.body.run.confirmation
    await approve(c, r.body.conversationId)
    expect(JSON.stringify(allTraces())).not.toContain(c.token)
    expect(t!.logs.join('')).not.toContain(c.token)
  })
})

/** Boots with a bulk-cancel plan for the given ids that answers any "Cancel" message. */
function boot2(ids: string[]) {
  return boot([planFixture(cancelPlan(ids), { repeat: true })])
}
})
