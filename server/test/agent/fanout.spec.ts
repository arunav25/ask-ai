/**
 * J4 fan-out: code picks every rep, one confirmed run covers up to 25 leads, and the report names the true reason for each
 * lead that got no owner. Mock provider, HTTP level, frozen clock. The seeded reps are too few for 26 leads (5 open tasks
 * is the limit), so the fixture adds six idle reps and 26 leads in a one hour window of its own.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { FAN_OUT_PROMPT } from '../../src/agent/derived.js'
import { SEARCH_LIMITS } from '../../src/catalog/M03-leads.js'
import { POLICY } from '../../src/domain/policy.js'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import type { MockFixture } from '../../src/llm/mockScript.js'
import { createExecutionContext } from '../../src/registry/context.js'
import { createDispatcher } from '../../src/registry/index.js'
import { fixedClock, sequentialIds } from '../../src/runtime.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { createRepos } from '../../src/storage/repos/index.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { type TestApp, cleanup, sharedRegistry, startApp, tempDir } from '../helpers.js'
import { USAGE, lastUser } from './scripts.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
  SEARCH_LIMITS.rich = 2000
})

const NOW = new Date('2026-01-05T09:00:00.000Z')
const WINDOW = { createdFrom: '2026-01-01T12:00:00.000Z', createdTo: '2026-01-01T13:00:00.000Z' }
const step = (id: string, actionId: string, args: Record<string, unknown>, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const leadId = (i: number) => `lead-fo-${String(i).padStart(2, '0')}`
const domainHash = () => stateHash(t!.db, { exclude: (n) => /^(agent_|conversation_context|confirmations|messages|conversations|llm_|schema_migrations)/.test(n) })
const ownerOf = (id: string) => t!.db.get<{ owner_id: string | null }>('SELECT owner_id FROM leads WHERE id = ?', id)!.owner_id
const tasks = () => t!.db.all<{ id: string; lead_id: string; owner_id: string; due_date: string | null }>("SELECT id, lead_id, owner_id, due_date FROM tasks WHERE idempotency_key LIKE 'fu-%' ORDER BY lead_id")
const opCount = () => t!.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_operations')!.n
const auditCount = () => t!.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM activity_events WHERE kind = 'lead.owner_changed'")!.n

type Req = Parameters<NonNullable<MockFixture['when']>>[0]
type Planner = (req: Req) => unknown

/** Adds `nLeads` eligible leads in the test window and `nReps` idle reps to the seeded data. */
function fixture(nLeads: number, nReps: number, opts: { seededReps: boolean } = { seededReps: true }): string[] {
  const r = createRepos(t!.db, fixedClock(NOW.toISOString()), sequentialIds('fx'), 'default')
  const reps: string[] = []
  for (let i = 1; i <= nReps; i++) {
    const id = `u-fo-${i}`
    reps.push(id)
    r.users.insert({ id, name: `Fan Out ${i}`, email: `fo${i}@example.com`, role: 'rep', active: true, title: null, phone: null, deactivatedAt: null })
    r.teamMembers.insert({ id: `tm-fo-${i}`, teamId: 'team-sales', userId: id, active: true })
    r.availability.insert({ id: `av-fo-${i}`, userId: id, kind: 'working', startsAt: '2026-01-05T05:00:00.000Z', endsAt: '2026-01-06T04:00:00.000Z' })
  }
  if (!opts.seededReps) for (const u of ['u-rep-ana', 'u-rep-ben', 'u-rep-cleo', 'u-rep-eli', 'u-rep-dev']) t!.db.run('UPDATE users SET active = 0 WHERE id = ?', u)
  for (let i = 1; i <= nLeads; i++) {
    const created = `2026-01-01T12:${String(i).padStart(2, '0')}:00.000Z`
    r.contacts.insert({ id: `contact-fo-${i}`, createdAt: created, firstName: 'Fan', lastName: `Out${i}`, email: `fan.out${i}@example.com`, phone: `+1-555-02${String(i).padStart(2, '0')}`, companyId: null, ownerId: null, marketingOptIn: false, archived: false })
    r.leads.insert({ id: leadId(i), createdAt: created, contactId: `contact-fo-${i}`, campaignId: null, status: 'new', ownerId: null, source: 'web', score: 10 })
  }
  return reps
}

async function direct(actionId: string, input: unknown) {
  const d = createDispatcher({ registry: await sharedRegistry(), log: { info() {}, warn() {}, error() {} } as never })
  const res = await d.dispatch(actionId, input, createExecutionContext({ storage: t!.db, clock: fixedClock(NOW.toISOString()), requestId: `fo-${Math.random()}` }))
  if (!res.ok) throw new Error(JSON.stringify(res.error))
  return res.output as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** An independent model of the rule, written from the policy text and not from assignLeads. */
async function expectedOwners(ids: string[]): Promise<Record<string, string>> {
  const wl = await direct('M49.A09', { teamId: 'team-sales' })
  const load = new Map<string, number>()
  for (const m of wl.members as Array<{ userId: string; userActive: boolean; memberActive: boolean; availableToday: boolean; onTimeOff: boolean; openTasks: number }>) if (m.userActive && m.memberActive && m.availableToday && !m.onTimeOff && m.openTasks < 5) load.set(m.userId, m.openTasks)
  const out: Record<string, string> = {}
  for (const id of ids) {
    const best = [...load].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))[0]
    if (!best) break
    out[id] = best[0]
    load.set(best[0], best[1] + 1)
    if (best[1] + 1 >= 5) load.delete(best[0])
  }
  return out
}

async function boot() {
  const plans = new Map<string, Planner>()
  const script: MockFixture[] = [
    { when: (req) => req.purpose === 'plan' && plans.has(lastUser(req)), output: (req) => ({ kind: 'json' as const, value: (plans.get(lastUser(req)) as Planner)(req) }), usage: USAGE, repeat: true },
  ]
  const dir = tempDir()
  seedDataDir(dir)
  t = await startApp({ dir, provider: createMockProvider({ script }), config: { ASK_AI_AGENT_MAX_STEPS: 8 } })
  const post = async (url: string, payload: unknown) => {
    const res = await t!.app.inject({ method: 'POST', url, payload: payload as object })
    return { status: res.statusCode, body: res.json() }
  }
  const decide = (kind: 'approve' | 'decline', r: { body: any }) => // eslint-disable-line @typescript-eslint/no-explicit-any
    post(`/api/confirmations/${r.body.run.confirmation.id}/${kind}`, { conversationId: r.body.conversationId, token: r.body.run.confirmation.token })
  const say = (message: string, planner: Planner, conversationId?: string) => {
    plans.set(message, planner)
    return post('/api/chat', { message, conversationId })
  }
  /** The first turn: the agent reads the leads and reps, so their ids are known to the conversation. */
  const look = async () => (await say('Look at the new leads and the team workload of the sales reps.', () => ({ kind: 'plan', steps: [step('s1', 'M03.A03', { ...WINDOW, facts: true, limit: 100 }), step('s2', 'M49.A09', { teamId: 'team-sales' })] }))).body.conversationId as string
  return { say, decide, post, look }
}

const ask = 'Assign the new leads to available reps and create follow-up tasks.'
const fanOutPlan = (template: Record<string, unknown> = { title: 'Follow up with lead' }, extra: Record<string, unknown> = {}) => () => ({
  kind: 'plan',
  ...extra,
  steps: [
    step('s1', 'M03.A03', { ...WINDOW, facts: true, limit: 100 }),
    step('s2', 'M49.A09', { teamId: 'team-sales' }),
    step('f1', 'D01', { audience: { $ref: 's1.items' }, total: { $ref: 's1.total' }, reps: { $ref: 's2.members' }, task: template }, ['s1', 's2']),
  ],
})

describe('J4 fan-out', () => {
  it('assigns 25 of 26 eligible leads in one confirmed run, shows the same list in the preview and reports the 26th as over the cap', async () => {
    const { say, decide, look } = await boot()
    fixture(26, 6)
    const ids = Array.from({ length: 26 }, (_, i) => leadId(i + 1))
    const expected = await expectedOwners(ids.slice(0, 25))
    const conv = await look()
    const before = domainHash()
    const first = await say(ask, fanOutPlan(), conv)
    expect(first.body.usage.calls).toBe(1)
    expect(first.body.run.status).toBe('awaiting_confirmation')
    expect(domainHash()).toBe(before)
    const conf = first.body.run.confirmation
    expect(conf.count).toBe(25)
    expect(conf.reasons).toContain('bulk')
    expect(conf.reasons).not.toContain('unknown_scope')
    // The preview is the list code computed.
    expect(Object.fromEntries(conf.assignments.map((a: { leadId: string; ownerId: string }) => [a.leadId, a.ownerId]))).toEqual(expected)
    expect(first.body.assistantMessage.content).toContain('Unassigned (1)')

    const done = await decide('approve', first)
    expect(done.status).toBe(200)
    expect(done.body.usage?.calls ?? 0).toBe(0)
    expect(done.body.run.status).toBe('completed')
    // An independent read: owners on the leads and on the tasks equal the preview.
    for (const [id, owner] of Object.entries(expected)) expect(ownerOf(id)).toBe(owner)
    expect(ownerOf(leadId(26))).toBeNull()
    expect(tasks().map((x) => [x.lead_id, x.owner_id])).toEqual(Object.entries(expected).sort())
    expect(tasks().map((x) => x.lead_id)).not.toContain(leadId(26))
    expect(done.body.assistantMessage.content).toContain('at most 25 leads')
    expect(done.body.assistantMessage.content).toContain(leadId(26))
    expect(done.body.run.steps.every((s: { status: string }) => s.status === 'succeeded')).toBe(true)
    // Every write was verified by a separate read.
    expect(done.body.run.steps.filter((s: { actionId: string }) => s.actionId === 'M03.A05' || s.actionId === 'M06.A01').every((s: { verified: string }) => s.verified === 'yes')).toBe(true)
  })

  it('creates no duplicates when the approval is retried or the request is repeated', async () => {
    const { say, decide, look } = await boot()
    fixture(12, 6)
    const conv = await look()
    const first = await say(ask, fanOutPlan(), conv)
    await decide('approve', first)
    const snapshot = { tasks: tasks(), ops: opCount(), audit: auditCount(), owners: Array.from({ length: 12 }, (_, i) => ownerOf(leadId(i + 1))) }
    expect(snapshot.tasks).toHaveLength(12)
    const again = await decide('approve', first)
    expect(again.status).toBe(200)
    expect(again.body.replayed).toBe(true)
    const repeat = await say(ask, fanOutPlan(), conv)
    if (repeat.body.run.confirmation) await decide('approve', repeat)
    expect(tasks()).toEqual(snapshot.tasks)
    expect(Array.from({ length: 12 }, (_, i) => ownerOf(leadId(i + 1)))).toEqual(snapshot.owners)
    expect(auditCount()).toBe(snapshot.audit)
    // The repeat names the leads it left alone.
    expect(repeat.body.assistantMessage.content).toContain('already has an owner')
  })

  it('ignores any owner the planner proposes', async () => {
    const { say, decide, look } = await boot()
    fixture(10, 3)
    const ids = Array.from({ length: 10 }, (_, i) => leadId(i + 1))
    const expected = await expectedOwners(ids)
    const conv = await look()
    // The template carries owners: an overloaded rep, an inactive rep, an unavailable rep, and one that is simply not the least loaded.
    for (const wrong of ['u-rep-cleo', 'u-rep-dev', 'u-rep-eli', 'u-rep-ana']) {
      const r = await say(`${ask} ${wrong}`, fanOutPlan({ title: 'Follow up with lead', ownerId: wrong }), conv)
      expect(r.body.run.status).toBe('awaiting_confirmation')
      expect(Object.fromEntries(r.body.run.confirmation.assignments.map((a: { leadId: string; ownerId: string }) => [a.leadId, a.ownerId]))).toEqual(expected)
    }
    const r = await say(`${ask} u-rep-cleo`, fanOutPlan({ title: 'Follow up with lead', ownerId: 'u-rep-cleo' }), conv)
    await decide('approve', r)
    for (const [id, owner] of Object.entries(expected)) expect(ownerOf(id)).toBe(owner)
    expect(tasks().some((x) => ['u-rep-cleo', 'u-rep-dev', 'u-rep-eli'].includes(x.owner_id))).toBe(false)
  })

  it('reports rep_overloaded for the leads no rep can take', async () => {
    const { say, decide, look } = await boot()
    fixture(12, 2, { seededReps: false })
    const conv = await look()
    const first = await say(ask, fanOutPlan(), conv)
    expect(first.body.run.confirmation.count).toBe(10)
    expect(first.body.assistantMessage.content).toMatch(/Unassigned \(2\): Every available rep is at the open-task limit/)
    const done = await decide('approve', first)
    expect(done.body.assistantMessage.content).toMatch(/Unassigned \(2\): Every available rep is at the open-task limit/)
    expect(tasks()).toHaveLength(10)
    expect(ownerOf(leadId(11))).toBeNull()
    expect(ownerOf(leadId(12))).toBeNull()
  })

  it('reports no_eligible_rep, asks for no confirmation and writes nothing when no rep can work', async () => {
    const { say, look } = await boot()
    fixture(6, 0, { seededReps: false })
    const conv = await look()
    const before = domainHash()
    const r = await say(ask, fanOutPlan(), conv)
    expect(r.body.run.status).toBe('completed')
    expect(r.body.run.confirmation).toBeUndefined()
    expect(r.body.assistantMessage.content).toMatch(/Unassigned \(6\): No rep is active and available/)
    expect(domainHash()).toBe(before)
  })

  it('runs a small batch at once, with every write verified', async () => {
    const { say, look } = await boot()
    fixture(3, 3)
    const r = await say(ask, fanOutPlan({ title: 'Call the lead', dueDate: '2026-01-07' }), await look())
    expect(r.body.run.status).toBe('completed')
    expect(tasks()).toHaveLength(3)
    expect(tasks().every((x) => x.due_date === '2026-01-07')).toBe(true)
  })

  it('does not reassign a lead whose rep reached the limit after the preview, and says the check skipped it', async () => {
    const { say, decide, look } = await boot()
    const reps = fixture(10, 2, { seededReps: false })
    const conv = await look()
    const first = await say(ask, fanOutPlan(), conv)
    expect(first.body.run.confirmation.count).toBe(10)
    // After the preview the first rep takes five tasks elsewhere.
    for (let i = 0; i < 5; i++) await direct('M06.A01', { title: `Other ${i}`, ownerId: reps[0] })
    const done = await decide('approve', first)
    expect(done.status).toBe(200)
    expect(done.body.run.status).toBe('partial')
    expect(done.body.assistantMessage.content).toMatch(/Unassigned \(\d+\): A check stopped the change/)
    const mine = first.body.run.confirmation.assignments.filter((a: { ownerId: string }) => a.ownerId === reps[0])
    for (const a of mine) expect(ownerOf(a.leadId)).toBeNull()
    for (const a of first.body.run.confirmation.assignments.filter((x: { ownerId: string }) => x.ownerId === reps[1])) expect(ownerOf(a.leadId)).toBe(reps[1])
    expect(tasks().some((x) => x.owner_id === reps[0])).toBe(false)
  })

  it('re-expands a revised request in code, rejects the old confirmation and leaves the excluded lead alone', async () => {
    const { say, decide, look, post } = await boot()
    fixture(8, 3)
    const conv = await look()
    const first = await say(ask, fanOutPlan(), conv)
    const skip = leadId(3)
    const second = await say(`Skip ${skip}.`, fanOutPlan(undefined, { exclude: [skip] }), conv)
    expect(second.body.run.confirmation.count).toBe(7)
    expect(second.body.run.confirmation.assignments.map((a: { leadId: string }) => a.leadId)).not.toContain(skip)
    expect(second.body.assistantMessage.content).toContain('You excluded this lead earlier')
    const old = await post(`/api/confirmations/${first.body.run.confirmation.id}/approve`, { conversationId: conv, token: first.body.run.confirmation.token })
    expect(old.status).toBe(409)
    await decide('approve', second)
    expect(tasks()).toHaveLength(7)
    expect(ownerOf(skip)).toBeNull()
  })

  it('writes nothing when the plan is declined, and another conversation cannot approve it', async () => {
    const { say, decide, look, post } = await boot()
    fixture(6, 3)
    const conv = await look()
    const before = domainHash()
    const first = await say(ask, fanOutPlan(), conv)
    const other = await post('/api/chat', { message: 'hello there' })
    const stolen = await post(`/api/confirmations/${first.body.run.confirmation.id}/approve`, { conversationId: other.body.conversationId, token: first.body.run.confirmation.token })
    expect([400, 403, 404]).toContain(stolen.status)
    expect(ownerOf(leadId(1))).toBeNull()
    expect((await decide('decline', first)).body.run.status).toBe('declined')
    expect(domainHash()).toBe(before)
  })

  it('refuses a fan-out whose references do not point at the leads and the workload', async () => {
    const { say, look } = await boot()
    fixture(3, 3)
    const conv = await look()
    const bad = () => ({
      kind: 'plan',
      steps: [step('s1', 'M03.A03', { ...WINDOW, facts: true }), step('s2', 'M49.A09', { teamId: 'team-sales' }), step('f1', 'D01', { audience: { $ref: 's2.members' }, reps: { $ref: 's1.items' }, task: { title: 'x' } }, ['s1', 's2'])],
    })
    const r = await say(ask, bad, conv)
    expect(r.body.run.status).toBe('invalid_plan')
    expect(tasks()).toHaveLength(0)
  })

  it('keeps an exclusion named in a clarifying turn', async () => {
    const { say, decide, look } = await boot()
    fixture(6, 3)
    const conv = await look()
    const skip = leadId(2)
    const q = await say('Assign the new leads but not one of them.', () => ({ kind: 'clarify', question: 'Which tasks should I create?', exclude: [skip] }), conv)
    expect(q.body.run.status).toBe('clarify')
    const r = await say('A short follow-up task.', fanOutPlan(), conv)
    await decide('approve', r)
    expect(ownerOf(skip)).toBeNull()
    expect(tasks()).toHaveLength(5)
  })

  it('says when the search stopped at its row limit', async () => {
    const { say, look } = await boot()
    fixture(8, 3)
    SEARCH_LIMITS.rich = 5
    const r = await say(ask, fanOutPlan(), await look())
    expect(r.body.assistantMessage.content).toContain('row limit')
  })

  it('holds a write whose null owner came from a reference, and runs one whose owner is a real value', async () => {
    const { say, decide, look } = await boot()
    fixture(2, 1)
    await direct('M03.A05', { leadId: leadId(1), ownerId: 'u-fo-1', expectedVersion: 1 })
    const conv = await look()
    const before = domainHash()
    const clear = (lead: string, version: number) => () => ({
      kind: 'plan',
      steps: [step('s1', 'M03.A02', { leadId: lead }), step('s2', 'M03.A05', { leadId: lead, ownerId: { $ref: 's1.ownerId' }, expectedVersion: version }, ['s1'])],
    })
    // The lead has no owner, so the reference is null: the step undoes an owner and asks first.
    const held = await say('Get lead details, then assign lead owner: set the second new lead to its current owner.', clear(leadId(2), 1), conv)
    expect(held.body.run.status).toBe('awaiting_confirmation')
    expect(domainHash()).toBe(before)
    await decide('decline', held)
    // A real owner is not a reversal.
    const run = await say('Get lead details, then assign lead owner: set the first new lead to its current owner.', clear(leadId(1), 2), conv)
    expect(run.body.run.status).toBe('completed')
  })
})

describe('fan-out prompt', () => {
  it('names the default sales team, so a live model does not guess the team id', () => {
    expect(FAN_OUT_PROMPT).toContain(`teamId "${POLICY.defaultAssignTeamId}"`)
  })
})
