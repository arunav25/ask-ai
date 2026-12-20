import { afterEach, describe, expect, it } from 'vitest'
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

/** J6 through POST /api/chat: unpaid invoices over 15 days, reminder drafts, customers reminded this week skipped. */
let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

const NOW = '2026-01-05T09:00:00.000Z'
const SENTENCE = 'For unpaid invoices overdue by more than 15 days, draft reminders, but skip customers who already received one this week'
const FOLLOW_UP = 'also skip anyone with an open support ticket'
const step = (id: string, actionId: string, args: Record<string, unknown>, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const domainHash = () => stateHash(t!.db, { exclude: (n) => /^(agent_|conversation_context|confirmations|messages|conversations|llm_|schema_migrations)/.test(n) })
const reminderRows = () => t!.db.all<{ id: string; invoice_id: string; contact_id: string; status: string; sent_at: string | null; subject: string; body: string }>(
  "SELECT id, invoice_id, contact_id, status, sent_at, subject, body FROM emails WHERE kind = 'reminder' AND invoice_id IS NOT NULL ORDER BY invoice_id, id",
)
const count = (sql: string) => t!.db.get<{ n: number }>(sql)!.n
const sentEmails = () => count("SELECT COUNT(*) AS n FROM emails WHERE status = 'sent'")
const timeline = () => count('SELECT COUNT(*) AS n FROM crm_messages')

let n = 0
async function direct(actionId: string, input: unknown) {
  const d = createDispatcher({ registry: await sharedRegistry(), log: { info() {}, warn() {}, error() {} } as never })
  const r = await d.dispatch(actionId, input, createExecutionContext({ storage: t!.db, clock: fixedClock(NOW), requestId: `j6-direct-${++n}` }))
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.output as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** The planner's plans carry no invoice, customer or template id: the reminders step takes references and two flags. */
const plan = (skip: Record<string, boolean>) => ({
  kind: 'plan',
  steps: [
    step('s1', 'M28.A10', { moreThanDays: 15, limit: 50 }),
    step('s2', 'M14.A03', { text: 'reminder', kind: 'email' }),
    step('s3', 'D02', { invoices: { $ref: 's1.items' }, total: { $ref: 's1.total' }, template: { $ref: 's2.items[].id' }, skip }, ['s1', 's2']),
  ],
})

async function boot() {
  const script: MockFixture[] = [
    { when: (req) => req.purpose === 'plan' && lastUser(req).includes('also skip anyone'), output: () => ({ kind: 'json' as const, value: plan({ openTicket: true }) }), usage: USAGE, repeat: true },
    { when: (req) => req.purpose === 'plan' && lastUser(req).includes('draft reminders'), output: () => ({ kind: 'json' as const, value: plan({}) }), usage: USAGE, repeat: true },
  ]
  const dir = tempDir()
  seedDataDir(dir)
  t = await startApp({ dir, provider: createMockProvider({ script }), config: { ASK_AI_AGENT_MAX_STEPS: 20 } })
  const post = async (url: string, payload: unknown) => {
    const res = await t!.app.inject({ method: 'POST', url, payload: payload as object })
    return { status: res.statusCode, body: res.json() }
  }
  const say = (message: string, conversationId?: string) => post('/api/chat', { message, conversationId })
  const decide = (kind: 'approve' | 'decline', r: Awaited<ReturnType<typeof say>>) =>
    post(`/api/confirmations/${r.body.run.confirmation.id}/${kind}`, { conversationId: r.body.conversationId, token: r.body.run.confirmation.token })
  return { say, decide }
}

const active = () => reminderRows().filter((r) => r.status === 'draft').map((r) => r.invoice_id)
const J6_NEW = ['inv-j6-d16', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d20-never-reminded']
const traced = () => t!.db.all<{ trace: string }>('SELECT trace FROM agent_traces').flatMap((r) => (JSON.parse(r.trace).steps as Array<{ actionId: string }>).map((x) => x.actionId))
/** A support ticket on a customer, opened through the catalog like any user would. */
async function ticket(contactId: string, key: string, status?: string) {
  const made = await direct('M47.A01', { subject: 'Question about my account', description: 'Customer question.', requesterContactId: contactId, idempotencyKey: key })
  if (status) await direct('M47.A06', { ticketId: made.id, status, expectedVersion: made.version })
}

describe('J6 through /api/chat', () => {
  it('drafts for customers not reminded this week from one sentence, renders the content, leaves drafts unsent and calls no send action', async () => {
    const { say } = await boot()
    const sentBefore = sentEmails()
    const timelineBefore = timeline()
    const r = await say(SENTENCE)
    expect(r.body.run.status).toBe('completed')
    expect(r.body.run.steps.some((s: { status: string }) => ['failed', 'blocked', 'awaiting_confirmation'].includes(s.status))).toBe(false)
    expect(r.body.run.confirmation).toBeUndefined()
    expect(r.body.usage.calls).toBe(1)

    const rows = reminderRows()
    const mine = rows.filter((x) => x.status === 'draft' && J6_NEW.includes(x.invoice_id))
    expect(mine.map((x) => x.invoice_id).sort()).toEqual([...J6_NEW].sort())
    for (const x of mine) expect(x).toMatchObject({ status: 'draft', sent_at: null })
    // Strict boundary, customer-level history, draft-only history, last week.
    for (const id of ['inv-j6-d15', 'inv-j6-d14', 'inv-j6-d19-same-customer']) expect(rows.filter((x) => x.invoice_id === id)).toEqual([])
    expect(rows.filter((x) => x.invoice_id === 'inv-j6-d16-reminded-week' && x.status === 'draft')).toEqual([])
    expect(rows.filter((x) => x.invoice_id === 'inv-j6-d18-draft-reminder-only')).toHaveLength(1)
    const d16 = mine.find((x) => x.invoice_id === 'inv-j6-d16')!
    expect(d16.subject).toBe('Reminder: invoice INV-D16 is overdue')
    expect(d16.body).toContain('INV-D16')
    expect(d16.body).toContain('1216.00 USD')
    expect(d16.body).toContain('2025-12-20')
    for (const x of mine) expect(x.subject + x.body).not.toContain('{{')
    expect(r.body.assistantMessage.content).toContain('Nothing was sent.')
    expect(sentEmails()).toBe(sentBefore)
    expect(timeline()).toBe(timelineBefore)
    const ran = traced()
    expect(ran).toContain('M13.A01')
    for (const send of ['M13.A02', 'M13.A03', 'M13.A04', 'M13.A05', 'M28.A08', 'M47.A08']) expect(ran).not.toContain(send)
    expect(unconfirmedSensitiveMutations(t!.db.all<{ trace: string }>('SELECT trace FROM agent_traces').map((x) => JSON.parse(x.trace)))).toBe(0)
  })

  it('a repeated request creates no second draft', async () => {
    const { say } = await boot()
    await say(SENTENCE)
    const hash = JSON.stringify(reminderRows())
    const again = await say(SENTENCE)
    expect(again.body.run.status).toBe('completed')
    expect(JSON.stringify(reminderRows())).toBe(hash)
  })

  it('rejects a plan that names a customer or template by id', async () => {
    const { say } = await boot()
    const bad = { kind: 'plan', steps: [step('s1', 'M28.A10', { moreThanDays: 15, limit: 50 }), step('s3', 'D02', { invoices: { $ref: 's1.items' }, template: 'tpl-invoice-reminder', skip: {} }, ['s1'])] }
    const script: MockFixture[] = [{ when: (req) => req.purpose === 'plan', output: () => ({ kind: 'json' as const, value: bad }), usage: USAGE, repeat: true }]
    await t!.close()
    cleanup(t!.dir)
    const dir = tempDir()
    seedDataDir(dir)
    t = await startApp({ dir, provider: createMockProvider({ script }), config: {} })
    const before = domainHash()
    const r = await t.app.inject({ method: 'POST', url: '/api/chat', payload: { message: SENTENCE } })
    expect(r.json().run.status).not.toBe('completed')
    expect(domainHash()).toBe(before)
    void say
  })

  it('the follow-up withdraws the drafts of customers with an open ticket after approval, keeps the others and creates no duplicates', async () => {
    const { say, decide } = await boot()
    const first = await say(SENTENCE)
    const conv = first.body.conversationId as string
    await ticket('contact-cust-d20-never-reminded', 'j6-open')
    await ticket('contact-cust-d16', 'j6-resolved', 'resolved')
    const before = JSON.stringify(reminderRows())
    const sentBefore = sentEmails()
    const cancelledBefore = count("SELECT COUNT(*) AS n FROM emails WHERE status = 'cancelled'")

    const r = await say(FOLLOW_UP, conv)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    expect(JSON.stringify(reminderRows())).toBe(before)
    expect(r.body.run.confirmation.reasons).toContain('destructive')
    const approved = await decide('approve', r)
    expect(approved.body.run.status).toBe('completed')

    expect(active()).not.toContain('inv-j6-d20-never-reminded')
    expect(active()).toEqual(expect.arrayContaining(['inv-j6-d16', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d18-draft-reminder-only']))
    const perInvoice = active()
    expect(new Set(perInvoice).size).toBe(perInvoice.length)
    expect(reminderRows().filter((x) => x.invoice_id === 'inv-j6-d20-never-reminded').map((x) => x.status)).toEqual(['cancelled'])
    expect(sentEmails()).toBe(sentBefore)
    expect(count("SELECT COUNT(*) AS n FROM emails WHERE status = 'cancelled'")).toBe(cancelledBefore + 1)
    // The pre-existing draft of another customer was never touched.
    expect(reminderRows().find((x) => x.id === 'email-rem-draft')!.status).toBe('draft')

    // The rule stays on: repeating the first request does not bring the withdrawn draft back.
    const hash = JSON.stringify(reminderRows())
    const again = await say(SENTENCE, conv)
    expect(again.body.run.status).toBe('completed')
    expect(JSON.stringify(reminderRows())).toBe(hash)
  })

  it('declining the follow-up changes nothing', async () => {
    const { say, decide } = await boot()
    const first = await say(SENTENCE)
    await ticket('contact-cust-d20-never-reminded', 'j6-open')
    const before = domainHash()
    const r = await say(FOLLOW_UP, first.body.conversationId)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    const d = await decide('decline', r)
    expect(d.body.run.status).toBe('declined')
    expect(domainHash()).toBe(before)
    expect(active()).toContain('inv-j6-d20-never-reminded')
  })

  it('a follow-up with no open tickets completes without a confirmation', async () => {
    const { say } = await boot()
    const first = await say(SENTENCE)
    const before = domainHash()
    const r = await say(FOLLOW_UP, first.body.conversationId)
    expect(r.body.run.status).toBe('completed')
    expect(domainHash()).toBe(before)
  })
})
