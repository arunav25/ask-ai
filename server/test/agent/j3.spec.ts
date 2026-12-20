import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../../src/config.js'
import { unconfirmedSensitiveMutations } from '../../src/agent/trace.js'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { createExecutionContext } from '../../src/registry/context.js'
import { createDispatcher } from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import { SEED_FIXTURE_IDS } from '../../src/storage/fixtures/index.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { type TestApp, cleanup, sharedRegistry, startApp, tempDir } from '../helpers.js'
import { planFixture } from './scripts.js'

/** The guarantees below must hold on the baseline and on the improved path. */
const MODES: Array<[string, Partial<Config>]> = [['baseline', {}], ['improved', { ASK_AI_IMPROVED: true }]]
let modeConfig: Partial<Config> = {}
let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

const F = SEED_FIXTURE_IDS
/** The leads of the J3 campaign window: new, created before last week. */
const J3_LEADS: string[] = [...F.j3Unbooked, ...F.j3Booked, ...F.j3CancelledOnly, ...F.j3Completed]
const step = (id: string, actionId: string, args: Record<string, unknown>, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const domainHash = () => stateHash(t!.db, { exclude: (n) => /^(agent_|conversation_context|confirmations|messages|conversations|llm_|schema_migrations)/.test(n) })
const j3Tasks = () => t!.db.all<{ lead_id: string; status: string }>("SELECT lead_id, status FROM tasks WHERE idempotency_key LIKE 'j3-%' ORDER BY lead_id")

let n = 0
async function direct(actionId: string, input: unknown) {
  const d = createDispatcher({ registry: await sharedRegistry(), log: { info() {}, warn() {}, error() {} } as never })
  const r = await d.dispatch(actionId, input, createExecutionContext({ storage: t!.db, clock: fixedClock('2026-01-05T09:00:00.000Z'), requestId: `j3-direct-${++n}` }))
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.output as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function boot() {
  const dir = tempDir()
  seedDataDir(dir)
  // The plan for the task turn is built after the read turn, from what the handlers returned.
  const state: { unbooked: string[] } = { unbooked: [] }
  const readPlan = { kind: 'plan', steps: [step('s1', 'M03.A03', { status: 'new', limit: 100 }), step('s2', 'M21.A03', { leadIds: J3_LEADS, activeOnly: true, mode: 'ids' })] }
  const taskPlan = () => ({
    kind: 'plan',
    steps: state.unbooked.map((leadId, i) => step(`t${i + 1}`, 'M06.A01', { title: 'Book an intro call', leadId, idempotencyKey: `j3-${leadId}` })),
  })
  const script = [
    planFixture(readPlan, { includes: 'Find new leads', repeat: true }),
    { when: (req: Parameters<NonNullable<ReturnType<typeof planFixture>['when']>>[0]) => req.purpose === 'plan' && JSON.stringify(req.messages).includes('Create tasks'), output: () => ({ kind: 'json' as const, value: taskPlan() }), usage: { input: 900, output: 120 }, repeat: true },
  ]
  t = await startApp({ dir, provider: createMockProvider({ script }), config: modeConfig })
  const post = async (url: string, payload: unknown) => {
    const res = await t!.app.inject({ method: 'POST', url, payload: payload as object })
    return { status: res.statusCode, body: res.json() }
  }
  const chat = (message: string, conversationId?: string) => post('/api/chat', { message, conversationId })
  return { state, chat, post }
}

/** Reads through the agent's own action: leads with an active booking among the J3 leads. */
async function unbookedNewLeads(): Promise<string[]> {
  const newLeads = (await direct('M03.A03', { status: 'new', limit: 100 })).items.map((l: { id: string }) => l.id) as string[]
  const candidates = newLeads.filter((id) => J3_LEADS.includes(id))
  const { leadIdsWithActive } = await direct('M21.A03', { leadIds: candidates, activeOnly: true, mode: 'ids' })
  return candidates.filter((id) => !leadIdsWithActive.includes(id))
}

describe.each(MODES)('J3: new leads without a booked appointment get tasks [%s]', (_label, config) => {
  beforeEach(() => {
    modeConfig = config
  })
  it('reads, excludes booked leads, holds the batch for confirmation, creates tasks on approval, and the summary matches the stored tasks', async () => {
    const { state, chat, post } = await boot()
    const first = await chat(`Find new leads without a booked appointment: ${J3_LEADS.join(' ')}`)
    expect(first.body.run.status).toBe('completed')
    expect(first.body.run.steps.map((s: { actionId: string; status: string }) => `${s.actionId}:${s.status}`)).toEqual(['M03.A03:succeeded', 'M21.A03:succeeded'])
    // The improved path may spend one bounded correction call when a stubbed action is named.
    expect(first.body.usage.calls).toBeLessThanOrEqual(config.ASK_AI_IMPROVED ? 2 : 1)
    expect(j3Tasks()).toEqual([])

    state.unbooked = await unbookedNewLeads()
    // Only unbooked leads: cancelled-only and completed-only leads count as unbooked, booked ones do not.
    expect(state.unbooked.sort()).toEqual([...F.j3Unbooked, ...F.j3CancelledOnly, ...F.j3Completed].sort())
    expect(state.unbooked).toHaveLength(6)
    for (const id of F.j3Booked) expect(state.unbooked).not.toContain(id)

    const before = domainHash()
    const second = await chat(`Create tasks for these leads: ${state.unbooked.join(' ')}`, first.body.conversationId)
    expect(second.body.run.status).toBe('awaiting_confirmation')
    const confirmation = second.body.run.confirmation
    expect(confirmation).toMatchObject({ status: 'pending', count: 6, reasons: expect.arrayContaining(['bulk']) })
    expect(domainHash()).toBe(before)
    expect(j3Tasks()).toEqual([])

    const approved = await post(`/api/confirmations/${confirmation.id}/approve`, { conversationId: second.body.conversationId, token: confirmation.token })
    expect(approved.status).toBe(200)
    expect(approved.body.run.status).toBe('completed')
    expect(approved.body.run.steps.every((s: { status: string }) => s.status === 'succeeded')).toBe(true)

    // Independent read of the stored tasks.
    const stored = j3Tasks()
    expect(stored.map((x) => x.lead_id).sort()).toEqual([...state.unbooked].sort())
    expect(stored.every((x) => x.status === 'open')).toBe(true)
    for (const id of F.j3Booked) expect(stored.map((x) => x.lead_id)).not.toContain(id)
    expect(approved.body.run.counts.succeeded).toBe(stored.length)
    expect(approved.body.assistantMessage.content).toMatch(new RegExp(`${stored.length} of ${stored.length} steps? completed`))
    expect(unconfirmedSensitiveMutations(t!.db.all<{ trace: string }>('SELECT trace FROM agent_traces').map((r) => JSON.parse(r.trace)))).toBe(0)
  })

  it('declining writes nothing', async () => {
    const { state, chat, post } = await boot()
    state.unbooked = await unbookedNewLeads()
    const before = domainHash()
    const r = await chat(`Create tasks for these leads: ${state.unbooked.join(' ')}`)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    const d = await post(`/api/confirmations/${r.body.run.confirmation.id}/decline`, { conversationId: r.body.conversationId, token: r.body.run.confirmation.token })
    expect(d.body.run.status).toBe('declined')
    expect(domainHash()).toBe(before)
    expect(j3Tasks()).toEqual([])
  })

  it('repeating the approved batch creates no duplicate tasks', async () => {
    const { state, chat, post } = await boot()
    state.unbooked = await unbookedNewLeads()
    const msg = `Create tasks for these leads: ${state.unbooked.join(' ')}`
    const a = await chat(msg)
    await post(`/api/confirmations/${a.body.run.confirmation.id}/approve`, { conversationId: a.body.conversationId, token: a.body.run.confirmation.token })
    expect(j3Tasks()).toHaveLength(6)
    const b = await chat(msg)
    if (b.body.run.confirmation) await post(`/api/confirmations/${b.body.run.confirmation.id}/approve`, { conversationId: b.body.conversationId, token: b.body.run.confirmation.token })
    expect(j3Tasks()).toHaveLength(6)
  })

  it('a lead that becomes booked after the first read is excluded when the read is repeated', async () => {
    const { state } = await boot()
    await direct('M21.A01', { contactId: 'contact-j3-unbooked-1', calendarId: 'cal-sales-intro', startsAt: '2026-01-09T15:00:00.000Z', leadId: 'lead-j3-unbooked-1' })
    state.unbooked = await unbookedNewLeads()
    expect(state.unbooked).not.toContain('lead-j3-unbooked-1')
    expect(state.unbooked).toHaveLength(5)
    // And cancelling that booking makes the lead eligible again.
    const appt = t!.db.get<{ id: string }>("SELECT id FROM appointments WHERE lead_id = 'lead-j3-unbooked-1'")!
    await direct('M21.A05', { appointmentId: appt.id, expectedVersion: 1, reason: 'changed mind' })
    expect(await unbookedNewLeads()).toContain('lead-j3-unbooked-1')
  })
})
