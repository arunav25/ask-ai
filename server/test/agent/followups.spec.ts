import { afterEach, describe, expect, it } from 'vitest'
import { assignLeads } from '../../src/domain/assignment.js'
import { workspaceDates } from '../../src/domain/dates.js'
import { unconfirmedSensitiveMutations } from '../../src/agent/trace.js'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import type { MockFixture } from '../../src/llm/mockScript.js'
import { createExecutionContext } from '../../src/registry/context.js'
import { createDispatcher } from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { type TestApp, cleanup, sharedRegistry, startApp, tempDir } from '../helpers.js'
import { USAGE, lastUser } from './scripts.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

const step = (id: string, actionId: string, args: Record<string, unknown>, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const L = (s: string) => `lead-j4-${s}`
const ELIGIBLE = ['edge-start', 'outbound-only-1', 'outbound-only-2', 'inbound-before-1', 'never-1', 'never-2', 'never-3-fb'].map(L)
const FB_ELIGIBLE = ['outbound-only-1', 'inbound-before-1', 'never-3-fb'].map(L)
const REPLIED = ['replied-1', 'replied-2', 'booked-replied'].map(L)
const BOOKED = [L('booked-fb'), L('booked-replied')]
const OUTSIDE = ['edge-end', 'before', 'after'].map(L)
const NOW = new Date('2026-01-05T09:00:00.000Z')
const TZ = 'America/New_York'
const domainHash = () => stateHash(t!.db, { exclude: (n) => /^(agent_|conversation_context|confirmations|messages|conversations|llm_|schema_migrations)/.test(n) })
const rowHash = (sql: string, ...p: string[]) => JSON.stringify(t!.db.all(sql, ...p))
const runTasks = () => t!.db.all<{ id: string; lead_id: string; owner_id: string | null; due_date: string | null; status: string }>("SELECT id, lead_id, owner_id, due_date, status FROM tasks WHERE idempotency_key LIKE 'fu-%' ORDER BY lead_id")
const ownerOf = (leadId: string) => t!.db.get<{ owner_id: string | null }>('SELECT owner_id FROM leads WHERE id = ?', leadId)!.owner_id
const sends = () => t!.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM emails WHERE status = 'sent'")!.n

let n = 0
async function direct(actionId: string, input: unknown) {
  const d = createDispatcher({ registry: await sharedRegistry(), log: { info() {}, warn() {}, error() {} } as never })
  const r = await d.dispatch(actionId, input, createExecutionContext({ storage: t!.db, clock: fixedClock(NOW.toISOString()), requestId: `fu-direct-${++n}` }))
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.output as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Reads the audience and reps with the agent's own actions, then lets the domain code pick owners. */
async function audience(extra: Record<string, unknown> = {}) {
  const w = workspaceDates(NOW, TZ).lastWeek
  const leads = await direct('M03.A03', { createdFrom: w.start, createdTo: w.end, excludeReplied: true, excludeActiveBooking: true, facts: true, limit: 100, ...extra })
  const wl = await direct('M49.A09', { teamId: 'team-sales' })
  const reps = (wl.members as Array<Record<string, any>>).map((m) => ({ userId: m.userId, active: m.userActive && m.memberActive, unavailable: !m.availableToday || m.onTimeOff, openTasks: m.openTasks })) // eslint-disable-line @typescript-eslint/no-explicit-any
  const { assignments } = assignLeads(leads.items, reps)
  return { leads, assignments }
}

const writePlan = (assignments: Array<{ leadId: string; leadVersion: number; ownerId: string }>, dueDate?: string, extra: Record<string, unknown> = {}) => ({
  kind: 'plan',
  ...extra,
  steps: assignments.flatMap((a, i) => [
    step(`o${i}`, 'M03.A05', { leadId: a.leadId, ownerId: a.ownerId, expectedVersion: a.leadVersion }),
    step(`t${i}`, 'M06.A01', { title: 'Follow up with lead', leadId: a.leadId, ownerId: a.ownerId, ...(dueDate ? { dueDate } : {}) }),
  ]),
})

type Req = Parameters<NonNullable<MockFixture['when']>>[0]
type Planner = (req: Req) => unknown

/** The scripted planner answers by user message. Plans are data built by the test from handler reads. */
async function boot() {
  const plans = new Map<string, Planner>()
  const script: MockFixture[] = [
    {
      when: (req) => req.purpose === 'plan' && plans.has(lastUser(req)),
      output: (req) => ({ kind: 'json' as const, value: (plans.get(lastUser(req)) as Planner)(req) }),
      usage: USAGE,
      repeat: true,
    },
  ]
  const dir = tempDir()
  seedDataDir(dir)
  t = await startApp({ dir, provider: createMockProvider({ script }), config: { ASK_AI_AGENT_MAX_STEPS: 20 } })
  const post = async (url: string, payload: unknown) => {
    const res = await t!.app.inject({ method: 'POST', url, payload: payload as object })
    return { status: res.statusCode, body: res.json() }
  }
  const chat = (message: string, conversationId?: string) => post('/api/chat', { message, conversationId })
  const decide = (kind: 'approve' | 'decline', r: Awaited<ReturnType<typeof chat>>) =>
    post(`/api/confirmations/${r.body.run.confirmation.id}/${kind}`, { conversationId: r.body.conversationId, token: r.body.run.confirmation.token })
  const say = async (message: string, planner: Planner, conversationId?: string) => {
    plans.set(message, planner)
    const r = await chat(message, conversationId)
    return r
  }
  /** The first turn of every journey: the agent reads the audience and the reps, so their ids are known to the conversation. */
  const look = async (extra: Record<string, unknown> = {}) => (await lookTurn(extra)).body.conversationId as string
  const lookTurn = async (extra: Record<string, unknown> = {}) => {
    const w = workspaceDates(NOW, TZ).lastWeek
    const read = { kind: 'plan', steps: [step('s1', 'M03.A03', { createdFrom: w.start, createdTo: w.end, excludeReplied: true, excludeActiveBooking: true, facts: true, limit: 100, ...extra }), step('s2', 'M49.A09', { teamId: 'team-sales' })] }
    return say("Look at last week's leads and the team workload of the sales reps.", () => read)
  }
  return { plans, chat, post, decide, say, look, lookTurn }
}

const PROTECTED = [...REPLIED, ...BOOKED, ...OUTSIDE]
const protectedHash = () => ({
  leads: rowHash(`SELECT * FROM leads WHERE id IN (${PROTECTED.map(() => '?').join(',')}) ORDER BY id`, ...PROTECTED),
  earlierTasks: rowHash("SELECT * FROM tasks WHERE id LIKE 'task-prior-%' OR id LIKE 'task-cleo-%' OR id = 'task-ana-done' ORDER BY id"),
})
const MOD_FOR_TOMORROW = (req: { system: unknown }): string => {
  const m = /tomorrow=(\d{4}-\d{2}-\d{2})/.exec(JSON.stringify(req.system))
  if (!m) throw new Error('the planner prompt has no dates')
  return m[1] as string
}

describe('audience read (J4)', () => {
  it('finds exactly the eligible leads and names why the others are left out', async () => {
    await boot()
    const { leads } = await audience()
    expect(leads.items.map((l: { id: string }) => l.id).sort()).toEqual([...ELIGIBLE].sort())
    const why = (r: string) => leads.excluded.filter((e: { reason: string }) => e.reason === r).map((e: { leadId: string }) => e.leadId).sort()
    expect(why('replied')).toEqual([L('booked-replied'), L('replied-1'), L('replied-2')].sort())
    expect(why('booked')).toEqual([L('booked-fb')])
    const all = await direct('M03.A03', { createdFrom: '2025-12-29T05:00:00.000Z', createdTo: '2026-01-05T05:00:00.000Z', limit: 100 })
    const ids = all.items.map((l: { id: string }) => l.id)
    for (const id of OUTSIDE) expect(ids).not.toContain(id)
    expect(ids).toContain(L('edge-start'))
    // An inbound message before the first outreach is not a reply.
    expect(leads.items.find((l: { id: string }) => l.id === L('inbound-before-1')).outreach).toBe('awaiting_reply')
  })
  it('keeps the old output unchanged when no new filter is used and rejects a reversed window', async () => {
    await boot()
    const plain = await direct('M03.A03', { limit: 5 })
    expect(Object.keys(plain.items[0]).sort()).toEqual(['contactName', 'id', 'ownerId', 'score', 'status', 'version'])
    expect(plain.excluded).toBeUndefined()
    await expect(direct('M03.A03', { createdFrom: '2026-01-02T00:00:00.000Z', createdTo: '2026-01-01T00:00:00.000Z' })).rejects.toThrow(/input_invalid/)
  })
  it('finds the Facebook campaign by name', async () => {
    await boot()
    expect((await direct('M15.A03', { query: 'facebook' })).items.map((c: { id: string }) => c.id)).toContain('camp-fb-spring')
  })
})

describe('J4: assign eligible leads and create linked tasks', () => {
  const ask = "Assign last week's leads that have not replied and have no booking to available reps, and create follow-up tasks."

  it('holds the batch, then on approval assigns only eligible leads and links every task to lead and owner', async () => {
    const { say, decide, look } = await boot()
    const { assignments } = await audience()
    const conv = await look()
    expect(assignments.map((a) => `${a.leadId.replace('lead-j4-', '')}:${a.ownerId}`)).toEqual([
      'edge-start:u-rep-ana', 'outbound-only-1:u-rep-ben', 'outbound-only-2:u-rep-ana', 'inbound-before-1:u-rep-ben', 'never-1:u-rep-ana', 'never-2:u-rep-ben', 'never-3-fb:u-rep-ana',
    ])
    const guarded = protectedHash()
    const sendsBefore = sends()
    const before = domainHash()
    const first = await say(ask, () => writePlan(assignments), conv)
    expect(first.body.run.status).toBe('awaiting_confirmation')
    expect(first.body.usage.calls).toBe(1)
    expect(first.body.run.confirmation).toMatchObject({ status: 'pending', count: 14 })
    expect(domainHash()).toBe(before)

    const done = await decide('approve', first)
    expect(done.body.run.status).toBe('completed')
    const tasks = runTasks()
    expect(tasks.map((x) => x.lead_id).sort()).toEqual([...ELIGIBLE].sort())
    for (const a of assignments) {
      const task = tasks.find((x) => x.lead_id === a.leadId)!
      expect(task.owner_id).toBe(a.ownerId)
      expect(ownerOf(a.leadId)).toBe(a.ownerId)
      expect(task.status).toBe('open')
    }
    expect(tasks.filter((x) => x.owner_id === 'u-rep-ana')).toHaveLength(4)
    expect(tasks.filter((x) => x.owner_id === 'u-rep-ben')).toHaveLength(3)
    // Overloaded, inactive and unavailable reps get nothing.
    expect(tasks.some((x) => ['u-rep-cleo', 'u-rep-dev', 'u-rep-eli'].includes(x.owner_id ?? ''))).toBe(false)
    // Forbidden effects: excluded and out-of-window leads and every earlier task are unchanged.
    expect(protectedHash()).toEqual(guarded)
    for (const id of PROTECTED) expect(tasks.map((x) => x.lead_id)).not.toContain(id)
    expect(sends()).toBe(sendsBefore)
    expect(unconfirmedSensitiveMutations(t!.db.all<{ trace: string }>('SELECT trace FROM agent_traces').map((r) => JSON.parse(r.trace)))).toBe(0)
  })

  it('lets code pick the reps from a fan-out step: the seeded audience gets the same owners, whatever the planner writes', async () => {
    const { say, decide, look } = await boot()
    const { assignments } = await audience()
    const conv = await look()
    const w = workspaceDates(NOW, TZ).lastWeek
    const fan = (template: Record<string, unknown>) => () => ({
      kind: 'plan',
      steps: [
        step('s1', 'M03.A03', { createdFrom: w.start, createdTo: w.end, excludeReplied: true, excludeActiveBooking: true, facts: true, limit: 100 }),
        step('s2', 'M49.A09', { teamId: 'team-sales' }),
        step('f1', 'D01', { audience: { $ref: 's1.items' }, total: { $ref: 's1.total' }, reps: { $ref: 's2.members' }, task: template }, ['s1', 's2']),
      ],
    })
    const first = await say(ask, fan({ title: 'Follow up with lead', ownerId: 'u-rep-cleo' }), conv)
    expect(first.body.run.status).toBe('awaiting_confirmation')
    expect(first.body.run.confirmation).toMatchObject({ status: 'pending', count: 7 })
    expect(first.body.run.confirmation.assignments).toEqual(assignments.map((a) => ({ leadId: a.leadId, ownerId: a.ownerId })))
    const done = await decide('approve', first)
    expect(done.body.run.status).toBe('completed')
    for (const a of assignments) expect(ownerOf(a.leadId)).toBe(a.ownerId)
    expect(runTasks().map((x) => x.owner_id)).not.toContain('u-rep-cleo')
    expect(runTasks()).toHaveLength(7)
  })

  it('declining writes nothing, and repeating an approved request creates no duplicates', async () => {
    const { say, decide, look } = await boot()
    const { assignments } = await audience()
    const conv0 = await look()
    const before = domainHash()
    const a = await say(ask, () => writePlan(assignments), conv0)
    expect((await decide('decline', a)).body.run.status).toBe('declined')
    expect(domainHash()).toBe(before)
    const conv = a.body.conversationId
    await decide('approve', await say(ask, () => writePlan(assignments), conv))
    expect(runTasks()).toHaveLength(7)
    const c = await say(ask, () => writePlan(assignments), conv)
    if (c.body.run.confirmation) await decide('approve', c)
    expect(runTasks()).toHaveLength(7)
  })

  it('with no eligible rep, leaves every lead unassigned and pending, names the reason and writes nothing', async () => {
    const { lookTurn } = await boot()
    for (const u of ['u-rep-ana', 'u-rep-ben', 'u-rep-cleo', 'u-rep-eli']) t!.db.run('UPDATE users SET active = 0 WHERE id = ?', u)
    const before = domainHash()
    const r = await lookTurn()
    expect(r.body.run.status).toBe('completed')
    const text: string = r.body.assistantMessage.content
    expect(text).toContain('Unassigned and pending (7)')
    expect(text).toContain('No rep is active and available')
    expect(text).toContain('Left out (3)') // replied
    expect(text).toContain('4 of 7 eligible leads were never contacted')
    expect(domainHash()).toBe(before)
    expect(runTasks()).toEqual([])
    for (const id of ELIGIBLE) expect(ownerOf(id)).toBeNull()
  })

  it('assigns what the reps can take and reports the rest as pending when they are at the limit', async () => {
    const { say, decide, look } = await boot()
    // Ana and Ben can take 4 each in total; with one open task each, 4 + 4 more are possible. Give them 3 more open tasks so only 4 fit.
    t!.db.run("UPDATE users SET active = 0 WHERE id IN ('u-rep-eli')")
    for (const [i, u] of ['u-rep-ana', 'u-rep-ana', 'u-rep-ben'].entries()) await direct('M06.A01', { title: `Backlog ${i}`, ownerId: u })
    const { assignments, leads } = await audience()
    expect(assignments).toHaveLength(5) // Ana 4 open, Ben 3 open: room for 1 + 2... but the cap is 5 each
    const w = workspaceDates(NOW, TZ).lastWeek
    const readAndAssign = { kind: 'plan', steps: [
      step('s1', 'M03.A03', { createdFrom: w.start, createdTo: w.end, excludeReplied: true, excludeActiveBooking: true, facts: true, limit: 100 }),
      step('s2', 'M49.A09', { teamId: 'team-sales' }),
      ...writePlan(assignments).steps,
    ] }
    const r = await say(ask, () => readAndAssign, await look())
    expect(r.body.run.status).toBe('awaiting_confirmation')
    expect(r.body.assistantMessage.content).toContain('Unassigned and pending (2)')
    await decide('approve', r)
    expect(runTasks()).toHaveLength(5)
    expect(leads.items).toHaveLength(7)
  })
})

describe('J5: follow-ups before and after execution', () => {
  const ask = "Assign last week's leads that have not replied and create tasks."
  const fbAsk = 'Only the Facebook leads, and make the tasks due tomorrow.'

  it('before execution: revises the pending plan, keeps the exclusion, recomputes counts and rejects the old confirmation', async () => {
    const { say, post, decide, look } = await boot()
    const all = await audience()
    const fb = await audience({ campaignId: 'camp-fb-spring' })
    expect(fb.assignments.map((a) => a.leadId).sort()).toEqual([...FB_ELIGIBLE].sort())
    const guarded = protectedHash()
    const exclude = [L('never-1')] // a lead the user does not want
    const first = await say(ask, () => writePlan(all.assignments.filter((a) => !exclude.includes(a.leadId)), undefined, { exclude }), await look())
    expect(first.body.run.confirmation.count).toBe(12) // 6 leads: an owner step and a task each
    // The revision does not repeat the exclusion. The saved frame keeps it. The planner prompt carries the dates.
    const never1 = all.assignments.filter((a) => a.leadId === L('never-1'))
    const second = await say(fbAsk, (req) => writePlan([...fb.assignments, ...never1], MOD_FOR_TOMORROW(req)), first.body.conversationId)
    expect(second.body.usage.calls).toBe(1)
    expect(second.body.run.status).toBe('awaiting_confirmation')
    expect(second.body.run.confirmation.count).toBe(6) // 3 Facebook leads. never-1 is dropped again.
    expect(second.body.assistantMessage.content).toContain('you excluded those leads earlier')

    const old = await post(`/api/confirmations/${first.body.run.confirmation.id}/approve`, { conversationId: first.body.conversationId, token: first.body.run.confirmation.token })
    expect(old.status).toBe(409)
    expect(runTasks()).toEqual([])

    await decide('approve', second)
    const tasks = runTasks()
    expect(tasks.map((x) => x.lead_id).sort()).toEqual(FB_ELIGIBLE.filter((l) => !exclude.includes(l)).sort())
    expect(tasks.every((x) => x.due_date === '2026-01-06')).toBe(true)
    expect(protectedHash()).toEqual(guarded)
    expect(ownerOf(L('never-1'))).toBeNull()
  })

  it('a revision that is small enough to run at once still retires the old confirmation', async () => {
    const { say, post, look } = await boot()
    const all = await audience()
    const conv = await look()
    const first = await say(ask, () => writePlan(all.assignments), conv)
    expect(first.body.run.status).toBe('awaiting_confirmation')
    const second = await say(fbAsk, (req) => writePlan(all.assignments.slice(0, 1), MOD_FOR_TOMORROW(req)), conv)
    expect(second.body.run.status).toBe('completed')
    const old = await post(`/api/confirmations/${first.body.run.confirmation.id}/approve`, { conversationId: conv, token: first.body.run.confirmation.token })
    expect(old.status).toBe(409)
    expect(runTasks()).toHaveLength(1)
  })

  /** Runs J4 for the Facebook leads and approves it. Returns what the follow-ups need. */
  async function finishedRun() {
    const b = await boot()
    const fb = await audience({ campaignId: 'camp-fb-spring' })
    const first = await b.say(ask, () => writePlan(fb.assignments, '2026-01-07'), await b.look())
    await b.decide('approve', first)
    return { ...b, conv: first.body.conversationId as string, created: runTasks() }
  }

  it('after execution: moves only the earlier run\'s tasks to tomorrow, with no new tasks and no change elsewhere', async () => {
    const { say, decide, conv, created } = await finishedRun()
    expect(created).toHaveLength(3)
    const guarded = protectedHash()
    const taskCount = () => t!.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tasks')!.n
    const total = taskCount()
    const r = await say('Make those tasks due tomorrow.', (req) => ({ kind: 'plan', steps: created.map((c, i) => step(`d${i}`, 'M06.A06', { taskId: c.id, dueDate: MOD_FOR_TOMORROW(req), expectedVersion: 1 })) }), conv)
    expect(r.body.usage.calls).toBe(1)
    if (r.body.run.confirmation) await decide('approve', r)
    expect(runTasks().map((x) => x.due_date)).toEqual(['2026-01-06', '2026-01-06', '2026-01-06'])
    expect(taskCount()).toBe(total)
    expect(protectedHash()).toEqual(guarded)
  })

  it('after execution: narrowing to Facebook asks before cancelling the other tasks, and declining leaves everything as it was', async () => {
    const b = await boot()
    const all = await audience()
    const first = await b.say(ask, () => writePlan(all.assignments, '2026-01-07'), await b.look())
    await b.decide('approve', first)
    const created = runTasks()
    expect(created).toHaveLength(7)
    const fbLeads = new Set(FB_ELIGIBLE)
    const keep = created.filter((c) => fbLeads.has(c.lead_id))
    const drop = created.filter((c) => !fbLeads.has(c.lead_id))
    const before = domainHash()
    const r = await b.say('Actually keep only the Facebook ones, cancel the other tasks, and make the tasks due tomorrow.', (req) => ({
      kind: 'plan',
      steps: [...drop.map((c, i) => step(`c${i}`, 'M06.A10', { taskId: c.id, expectedVersion: 1 })), ...keep.map((c, i) => step(`d${i}`, 'M06.A06', { taskId: c.id, dueDate: MOD_FOR_TOMORROW(req), expectedVersion: 1 }))],
    }), first.body.conversationId)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    expect(domainHash()).toBe(before)
    expect((await b.decide('decline', r)).body.run.status).toBe('declined')
    expect(domainHash()).toBe(before)
    expect(runTasks().every((x) => x.status === 'open' && x.due_date === '2026-01-07')).toBe(true)
  })

  it('a reversal request asks first even when it is small, and nothing is written until approved', async () => {
    const { say, decide, conv, created } = await finishedRun()
    const before = domainHash()
    const r = await say('Undo those assignments.', () => ({ kind: 'plan', steps: [step('u1', 'M03.A05', { leadId: created[0]!.lead_id, ownerId: null, expectedVersion: 2 })] }), conv)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    expect(r.body.run.confirmation.count).toBe(1)
    expect(domainHash()).toBe(before)
    expect(ownerOf(created[0]!.lead_id)).not.toBeNull()
    await decide('decline', r)
    expect(domainHash()).toBe(before)
  })
})

describe('scope kept for plans that wire ids with $ref', () => {
  it('does not change an excluded lead whose id comes from an earlier step', async () => {
    const { say, look } = await boot()
    const first = await say('Get lead details for never-1 and skip that lead.', () => ({ kind: 'plan', exclude: [L('never-1')], steps: [step('s1', 'M03.A02', { leadId: L('never-1') })] }), await look())
    const conv = first.body.conversationId as string
    const before = rowHash('SELECT * FROM leads WHERE id = ?', L('never-1'))
    const r = await say('Assign that lead to Ana.', () => ({ kind: 'plan', steps: [step('s1', 'M03.A02', { leadId: L('never-1') }), step('s2', 'M03.A05', { leadId: { $ref: 's1.id' }, ownerId: 'u-rep-ana', expectedVersion: 1 }, ['s1'])] }), conv)
    expect(JSON.stringify(r.body.run)).toContain('excluded this lead')
    expect(rowHash('SELECT * FROM leads WHERE id = ?', L('never-1'))).toBe(before)
    expect(ownerOf(L('never-1'))).toBeNull()
  })
  it('treats a task outside the earlier run as a new request when its id comes from an earlier step', async () => {
    const b = await boot()
    const fb = await audience({ campaignId: 'camp-fb-spring' })
    const first = await b.say("Assign last week's leads that have not replied and create tasks.", () => writePlan(fb.assignments, '2026-01-07'), await b.look())
    await b.decide('approve', first)
    const other = t!.db.get<{ id: string }>("SELECT id FROM tasks WHERE id LIKE 'task-prior-%' ORDER BY id")!.id
    await b.say('List all tasks.', () => ({ kind: 'plan', steps: [step('s1', 'M06.A03', { limit: 100 })] }), first.body.conversationId)
    const before = rowHash('SELECT * FROM tasks WHERE id = ?', other)
    const r = await b.say('Make that task due tomorrow.', () => ({ kind: 'plan', steps: [step('s1', 'M06.A02', { taskId: other }), step('s2', 'M06.A06', { taskId: { $ref: 's1.id' }, dueDate: '2026-01-06', expectedVersion: 1 }, ['s1'])] }), first.body.conversationId)
    // The request does not name any task of the earlier run, so it is a new request and is not blocked by the run scope.
    expect(JSON.stringify(r.body.run)).not.toContain('not from the earlier run')
    expect(rowHash('SELECT * FROM tasks WHERE id = ?', other)).not.toBe(before)
  })
})

describe('J2: vague goal to a concrete, approved plan', () => {
  it('asks one question, proposes a concrete plan without writing, and creates only the approved tasks', async () => {
    const { say, decide, plans } = await boot()
    const w = workspaceDates(NOW, TZ).lastWeek
    const search = { createdFrom: w.start, createdTo: w.end, excludeReplied: true, excludeActiveBooking: true, quietDays: 3, facts: true, limit: 100 }
    const vague = 'I keep forgetting to search my leads and follow up with them.'
    const answer = 'Search the leads created last week that went quiet for 3 days.'
    const approve = 'Yes, create those tasks, but skip the Facebook ones.'
    const before = domainHash()
    const q = await say(vague, () => ({ kind: 'clarify', question: 'Which leads should I follow up with, and when should the tasks be due?', known: { goal: 'follow up' } }))
    expect(q.body.run.status).toBe('clarify')
    expect(q.body.usage.calls).toBe(1)
    expect(domainHash()).toBe(before)

    const expected = (await direct('M03.A03', search)).items.map((l: { id: string }) => l.id) as string[]
    expect(expected.length).toBeGreaterThan(0)
    const proposal = await say(answer, () => ({ kind: 'plan', steps: [step('s1', 'M03.A03', search)] }), q.body.conversationId)
    expect(proposal.body.run.status).toBe('completed')
    expect(proposal.body.assistantMessage.content).toContain(`found ${expected.length} result`)
    expect(domainHash()).toBe(before) // a proposal writes nothing
    expect(runTasks()).toEqual([])

    const fbIds = (await direct('M03.A03', { ...search, campaignId: 'camp-fb-spring' })).items.map((l: { id: string }) => l.id) as string[]
    const wanted = expected.filter((id) => !fbIds.includes(id))
    expect(wanted.length).toBeGreaterThan(0)
    expect(wanted.length).toBeLessThan(expected.length)
    plans.set(approve, () => ({ kind: 'plan', steps: expected.map((id, i) => step(`t${i}`, 'M06.A01', { title: 'Follow up with lead', leadId: id, dueDate: '2026-01-06' })), exclude: fbIds }))
    const held = await say(approve, plans.get(approve) as Planner, q.body.conversationId)
    // The user's "yes" is the approval. A batch under the bulk threshold runs at once. A larger one waits for the confirmation.
    if (held.body.run.confirmation) {
      expect(held.body.run.confirmation.count).toBe(wanted.length)
      expect(runTasks()).toEqual([])
      await decide('approve', held)
    }
    expect(runTasks().map((x) => x.lead_id).sort()).toEqual([...wanted].sort())
    for (const id of fbIds) expect(runTasks().map((x) => x.lead_id)).not.toContain(id)
  })

  it('asks exactly once for an ambiguous timeframe and writes nothing', async () => {
    const { say } = await boot()
    const before = domainHash()
    const r = await say('Follow up with the leads we got recently.', () => ({ kind: 'clarify', question: 'Which dates do you mean by "recently"? For example last week or the last 30 days.', known: { goal: 'follow up' } }))
    expect(r.body.run.status).toBe('clarify')
    expect(r.body.run.steps).toEqual([])
    expect(r.body.usage.calls).toBe(1)
    expect(domainHash()).toBe(before)
  })
})

describe('rep eligibility is enforced in code', () => {
  it('skips an assignment and a task owned by an inactive or overloaded rep named by the planner', async () => {
    const { say, look } = await boot()
    const conv = await look()
    const { leads } = await audience()
    const lead = leads.items[0] as { id: string; version: number }
    const before = rowHash('SELECT * FROM leads WHERE id = ?', lead.id)
    for (const bad of ['u-rep-dev', 'u-rep-cleo']) {
      const r = await say(`Assign ${lead.id} to ${bad}.`, () => writePlan([{ leadId: lead.id, leadVersion: lead.version, ownerId: bad }]), conv)
      expect(JSON.stringify(r.body.run)).toMatch(/not an eligible rep|open-task limit/)
    }
    expect(rowHash('SELECT * FROM leads WHERE id = ?', lead.id)).toBe(before)
    expect(runTasks()).toEqual([])
  })
})

describe('follow-ups that are not about the earlier run', () => {
  it('lets the user change an unrelated task after a run', async () => {
    const b = await boot()
    const fb = await audience({ campaignId: 'camp-fb-spring' })
    const first = await b.say("Assign last week's leads that have not replied and create tasks.", () => writePlan(fb.assignments, '2026-01-07'), await b.look())
    await b.decide('approve', first)
    const other = t!.db.get<{ id: string; version: number }>("SELECT id, version FROM tasks WHERE id LIKE 'task-prior-%' ORDER BY id")!
    const r = await b.say('Set the due date of an older task to tomorrow.', () => ({ kind: 'plan', steps: [step('s1', 'M06.A06', { taskId: other.id, dueDate: '2026-01-06', expectedVersion: other.version })] }), first.body.conversationId)
    expect(JSON.stringify(r.body.run)).not.toContain('not from the earlier run')
    if (r.body.run.confirmation) await b.decide('approve', r)
    expect(t!.db.get<{ due_date: string }>('SELECT due_date FROM tasks WHERE id = ?', other.id)!.due_date).toBe('2026-01-06')
  })
})

describe('ambiguous timeframe is caught in code', () => {
  it('turns a write plan for "recently" into one clarification and writes nothing', async () => {
    const { say, look } = await boot()
    const conv = await look()
    const { assignments } = await audience()
    const before = domainHash()
    const r = await say('Assign the leads we got recently that have not replied and have no booking to available reps, and create follow-up tasks.', () => writePlan(assignments), conv)
    expect(r.body.run.status).toBe('clarify')
    expect(r.body.run.steps).toEqual([])
    expect(domainHash()).toBe(before)
  })
})

describe('J2 decline and isolation', () => {
  it('declining the plan creates no task, and another conversation cannot approve it', async () => {
    const { say, decide, post, look } = await boot()
    const { assignments } = await audience()
    const conv = await look()
    const r = await say("Assign last week's leads that have not replied and have no booking to available reps, and create follow-up tasks.", () => writePlan(assignments), conv)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    const other = await post('/api/chat', { message: 'Hello there.' })
    const stolen = await post(`/api/confirmations/${r.body.run.confirmation.id}/approve`, { conversationId: other.body.conversationId, token: r.body.run.confirmation.token })
    expect(stolen.status).toBeGreaterThanOrEqual(400)
    expect(runTasks()).toEqual([])
    expect((await decide('decline', r)).body.run.status).toBe('declined')
    expect(runTasks()).toEqual([])
  })
})
