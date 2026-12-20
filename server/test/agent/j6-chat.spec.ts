import { afterEach, describe, expect, it } from 'vitest'
import { unconfirmedSensitiveMutations } from '../../src/agent/trace.js'
import { weekBounds } from '../../src/domain/policy.js'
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
const TZ = 'America/New_York'
const TEMPLATE = 'tpl-invoice-reminder'
const SENTENCE = 'For unpaid invoices overdue by more than 15 days, draft reminders, but skip customers who already received one this week'
const DRAFT_TURN = `Draft the reminders with template ${TEMPLATE} for the invoices of customers who were not reminded this week.`
const FOLLOW_UP = 'also skip anyone with an open support ticket'
const step = (id: string, actionId: string, args: Record<string, unknown>, dependsOn: string[] = []) => ({ id, actionId, args, dependsOn })
const domainHash = () => stateHash(t!.db, { exclude: (n) => /^(agent_|conversation_context|confirmations|messages|conversations|llm_|schema_migrations)/.test(n) })
const reminderRows = () => t!.db.all<{ id: string; invoice_id: string; contact_id: string; status: string; sent_at: string | null; subject: string; body: string }>(
  "SELECT id, invoice_id, contact_id, status, sent_at, subject, body FROM emails WHERE kind = 'reminder' AND invoice_id IS NOT NULL ORDER BY invoice_id",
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

const week = () => weekBounds(new Date(NOW), TZ)
const readPlan = () => ({
  kind: 'plan',
  steps: [
    step('s1', 'M28.A10', { moreThanDays: 15, limit: 50 }),
    step('s2', 'M13.A07', { kind: 'reminder', status: 'sent', from: week().start, to: week().end, limit: 100 }),
    step('s3', 'M13.A07', { kind: 'reminder', status: 'draft', limit: 100 }),
  ],
})

type Overdue = { id: string; contactId: string }
/** What the planner sees in the tool results, read with the agent's own actions. The plan is data. */
async function facts() {
  const overdue = (await direct('M28.A10', { moreThanDays: 15, limit: 50 })).items as Overdue[]
  const reminded = new Set(((await direct('M13.A07', { kind: 'reminder', status: 'sent', from: week().start, to: week().end, limit: 100 })).items as Array<{ contactId: string }>).map((e) => e.contactId))
  const drafted = new Set(((await direct('M13.A07', { kind: 'reminder', status: 'draft', limit: 100 })).items as Array<{ invoiceId: string }>).map((e) => e.invoiceId))
  return { overdue, reminded, drafted }
}

async function boot() {
  const plans = new Map<string, () => Promise<unknown>>()
  const pending = new Map<string, unknown>()
  const script: MockFixture[] = [
    {
      when: (req) => req.purpose === 'plan' && pending.has(lastUser(req)),
      output: (req) => ({ kind: 'json' as const, value: pending.get(lastUser(req)) }),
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
  /** Builds the plan from current state, then sends the message. */
  const say = async (message: string, build: () => Promise<unknown>, conversationId?: string) => {
    plans.set(message, build)
    pending.set(message, await build())
    return post('/api/chat', { message, conversationId })
  }
  const decide = (kind: 'approve' | 'decline', r: Awaited<ReturnType<typeof say>>) =>
    post(`/api/confirmations/${r.body.run.confirmation.id}/${kind}`, { conversationId: r.body.conversationId, token: r.body.run.confirmation.token })
  const draftPlan = async () => {
    const { overdue, reminded, drafted } = await facts()
    const todo = overdue.filter((i) => !reminded.has(i.contactId) && !drafted.has(i.id))
    return {
      kind: 'plan',
      steps: todo.flatMap((i, k) => [
        step(`r${k}`, 'M14.A09', { templateId: TEMPLATE, invoiceId: i.id }),
        step(`d${k}`, 'M13.A01', { contactId: i.contactId, templateId: TEMPLATE, subject: { $ref: `r${k}.subject` }, body: { $ref: `r${k}.body` }, kind: 'reminder', invoiceId: i.id }, [`r${k}`]),
      ]),
    }
  }
  const openTicketPlan = async (contactIds: string[]) => {
    // Only drafts this conversation created: the planner has seen their ids in the earlier turn's results.
    const drafts = reminderRows().filter((r) => r.status === 'draft' && contactIds.includes(r.contact_id) && !r.id.startsWith('email-'))
    return {
      kind: 'plan',
      steps: [step('s1', 'M47.A03', { status: 'open', limit: 100 }), ...drafts.map((d, k) => step(`c${k}`, 'M13.A05', { emailId: d.id, expectedVersion: 1 }, ['s1']))],
    }
  }
  return { post, say, decide, draftPlan, openTicketPlan }
}

const runDraftIds = () => reminderRows().filter((r) => r.status === 'draft').map((r) => r.invoice_id)
const J6_NEW = ['inv-j6-d16', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d20-never-reminded']

describe('J6 through /api/chat', () => {
  it('reads the overdue invoices and the week history, and writes nothing', async () => {
    const { say } = await boot()
    const before = domainHash()
    const r = await say(SENTENCE, async () => readPlan())
    expect(r.body.run.status).toBe('completed')
    expect(r.body.run.steps.map((s: { actionId: string }) => s.actionId)).toEqual(['M28.A10', 'M13.A07', 'M13.A07'])
    expect(domainHash()).toBe(before)
    const { overdue, reminded } = await facts()
    // Strict boundary: exactly 15 days is not overdue by more than 15 days.
    const ids = overdue.map((i) => i.id)
    expect(ids).not.toContain('inv-j6-d15')
    expect(ids).not.toContain('inv-j6-d14')
    expect(ids).toContain('inv-j6-d16')
    for (const id of ['inv-j6-d16-paid', 'inv-j6-d16-void', 'inv-j6-d16-draft']) expect(ids).not.toContain(id)
    expect(reminded.has('contact-cust-d16')).toBe(false)
  })

  it('drafts for customers not reminded this week, renders the content, leaves drafts unsent and calls no send action', async () => {
    const { say, draftPlan } = await boot()
    const first = await say(SENTENCE, async () => readPlan())
    const sentBefore = sentEmails()
    const timelineBefore = timeline()
    const second = await say(DRAFT_TURN, draftPlan, first.body.conversationId)
    expect(second.body.run.status).toBe('completed')
    expect(second.body.run.steps.every((s: { status: string }) => s.status === 'succeeded')).toBe(true)

    const rows = reminderRows()
    const mine = rows.filter((r) => r.status === 'draft' && J6_NEW.includes(r.invoice_id))
    expect(mine.map((r) => r.invoice_id).sort()).toEqual([...J6_NEW].sort())
    for (const r of mine) expect(r).toMatchObject({ status: 'draft', sent_at: null })
    // Customer-level history: the reminded customer and the same-customer second invoice get nothing; a draft-only history keeps its one draft.
    for (const id of ['inv-j6-d15', 'inv-j6-d14', 'inv-j6-d19-same-customer']) expect(rows.filter((r) => r.invoice_id === id)).toEqual([])
    expect(rows.filter((r) => r.invoice_id === 'inv-j6-d16-reminded-week' && r.status === 'draft')).toEqual([])
    expect(rows.filter((r) => r.invoice_id === 'inv-j6-d18-draft-reminder-only')).toHaveLength(1)
    // Last week's reminder does not skip the customer.
    expect(mine.map((r) => r.invoice_id)).toContain('inv-j6-d17-reminded-lastweek')
    // Rendered content.
    const d16 = mine.find((r) => r.invoice_id === 'inv-j6-d16')!
    expect(d16.subject).toBe('Reminder: invoice INV-D16 is overdue')
    expect(d16.body).toContain('INV-D16')
    expect(d16.body).toContain('1216.00 USD')
    expect(d16.body).toContain('2025-12-20')
    for (const r of mine) expect(r.subject + r.body).not.toContain('{{')
    // Nothing sent.
    expect(sentEmails()).toBe(sentBefore)
    expect(timeline()).toBe(timelineBefore)
    const ran = t!.db.all<{ trace: string }>('SELECT trace FROM agent_traces').flatMap((r) => (JSON.parse(r.trace).steps as Array<{ actionId: string }>).map((x) => x.actionId))
    expect(ran).toContain('M13.A01')
    for (const send of ['M13.A02', 'M13.A03', 'M13.A04', 'M13.A05', 'M28.A08', 'M47.A08']) expect(ran).not.toContain(send)
    expect(unconfirmedSensitiveMutations(t!.db.all<{ trace: string }>('SELECT trace FROM agent_traces').map((r) => JSON.parse(r.trace)))).toBe(0)
  })

  it('a repeated draft turn creates no second draft', async () => {
    const { say, draftPlan } = await boot()
    const first = await say(SENTENCE, async () => readPlan())
    const plan = await draftPlan()
    await say(DRAFT_TURN, async () => plan, first.body.conversationId)
    const hash = JSON.stringify(reminderRows())
    // The same drafts again: the handler refuses each one as a conflict, so no row is added.
    const again = await say(`${DRAFT_TURN} Again.`, async () => plan, first.body.conversationId)
    expect(again.body.run.status).not.toBe('invalid_plan')
    expect(JSON.stringify(reminderRows())).toBe(hash)
  })

  it('the follow-up withdraws the drafts of customers with an open ticket, keeps the others, and creates no duplicates', async () => {
    const { say, decide, draftPlan, openTicketPlan } = await boot()
    const first = await say(SENTENCE, async () => readPlan())
    const conv = first.body.conversationId as string
    await say(DRAFT_TURN, draftPlan, conv)
    // An open ticket for one customer with a draft, a closed one for another.
    await direct('M47.A01', { subject: 'Printer broken', description: 'Cannot print invoices.', requesterContactId: 'contact-cust-d20-never-reminded', idempotencyKey: 'j6-open' })
    const closed = await direct('M47.A01', { subject: 'Old issue', description: 'Solved long ago.', requesterContactId: 'contact-cust-d16', idempotencyKey: 'j6-closed' })
    await direct('M47.A06', { ticketId: closed.id, status: 'resolved', expectedVersion: closed.version })
    const before = JSON.stringify(reminderRows())
    const sentBefore = sentEmails()

    const r = await say(FOLLOW_UP, () => openTicketPlan(['contact-cust-d20-never-reminded']), conv)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    expect(JSON.stringify(reminderRows())).toBe(before)
    const approved = await decide('approve', r)
    expect(approved.body.run.status).toBe('completed')

    const active = runDraftIds()
    expect(active).not.toContain('inv-j6-d20-never-reminded')
    expect(active).toEqual(expect.arrayContaining(['inv-j6-d16', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d18-draft-reminder-only']))
    // One row per invoice: the follow-up edited the run, it did not add to it.
    const perInvoice = reminderRows().filter((x) => x.status === 'draft').map((x) => x.invoice_id)
    expect(new Set(perInvoice).size).toBe(perInvoice.length)
    expect(reminderRows().find((x) => x.invoice_id === 'inv-j6-d20-never-reminded')!.status).toBe('cancelled')
    expect(sentEmails()).toBe(sentBefore)
    // A resolved ticket does not skip its customer.
    expect(reminderRows().find((x) => x.invoice_id === 'inv-j6-d16' && x.status === 'draft')).toBeDefined()
  })

  it('declining the follow-up changes nothing', async () => {
    const { say, decide, draftPlan, openTicketPlan } = await boot()
    const first = await say(SENTENCE, async () => readPlan())
    const conv = first.body.conversationId as string
    await say(DRAFT_TURN, draftPlan, conv)
    await direct('M47.A01', { subject: 'Printer broken', description: 'Cannot print invoices.', requesterContactId: 'contact-cust-d20-never-reminded', idempotencyKey: 'j6-open' })
    const before = domainHash()
    const r = await say(FOLLOW_UP, () => openTicketPlan(['contact-cust-d20-never-reminded']), conv)
    expect(r.body.run.status).toBe('awaiting_confirmation')
    const d = await decide('decline', r)
    expect(d.body.run.status).toBe('declined')
    expect(domainHash()).toBe(before)
  })
})
