import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../../src/config.js'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { type TestApp, cleanup, startApp, tempDir } from '../helpers.js'
import { clarifyEmail, createContact, createContactWithOwner, planFixture } from './scripts.js'

/** The guarantees below must hold on the baseline and on the improved path. */
const MODES: Array<[string, Partial<Config>]> = [['baseline', {}], ['improved', { ASK_AI_IMPROVED: true }]]
let modeConfig: Partial<Config> = {}
let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

async function boot(script: ReturnType<typeof planFixture>[]) {
  const dir = tempDir()
  seedDataDir(dir)
  const provider = createMockProvider({ script })
  t = await startApp({ dir, provider, config: modeConfig })
  const chat = async (message: string, conversationId?: string) => {
    const res = await t!.app.inject({ method: 'POST', url: '/api/chat', payload: { message, conversationId } })
    return { status: res.statusCode, body: res.json() }
  }
  const contacts = (email: string) => t!.db.all<{ id: string; owner_id: string | null }>('SELECT id, owner_id FROM contacts WHERE lower(email) = lower(?)', email)
  const traces = async (id: string) => (await t!.app.inject({ url: `/api/conversations/${id}/traces` })).json().traces
  return { provider, chat, contacts, traces }
}

const EMAIL = 'sarah.chen.j1@example.test'

describe.each(MODES)('J1 through the chat service with the mock provider [%s]', (_label, config) => {
  beforeEach(() => {
    modeConfig = config
  })
  it('asks one question when the email is missing, then creates and verifies one contact', async () => {
    const { chat, contacts, traces, provider } = await boot([
      planFixture(clarifyEmail('Sarah', 'Chen'), { excludes: '@' }),
      planFixture(createContact('Sarah', 'Chen', EMAIL), { includes: EMAIL }),
    ])
    const first = await chat('Create a contact named Sarah Chen')
    expect(first.status).toBe(200)
    expect(first.body.run.status).toBe('clarify')
    expect(first.body.run.clarification.question).toMatch(/email/i)
    expect(first.body.assistantMessage.content).toMatch(/email/i)
    expect(contacts(EMAIL)).toHaveLength(0)
    expect(first.body.usage.calls).toBe(1)

    const second = await chat(EMAIL, first.body.conversationId)
    expect(second.body.run.status).toBe('completed')
    const step = second.body.run.steps[0]
    expect(step).toMatchObject({ actionId: 'M01.A01', status: 'succeeded', outcome: 'written', verified: 'yes' })
    expect(contacts(EMAIL)).toHaveLength(1)
    expect(second.body.assistantMessage.content).toContain('Verified by a separate read')
    expect(provider.calls).toHaveLength(2)
    expect(provider.remaining()).toBe(0)

    const tr = await traces(first.body.conversationId)
    expect(tr).toHaveLength(2)
    expect(tr[0].steps).toEqual([])
    expect(tr[1].retrieval.candidates.map((c: { actionId: string }) => c.actionId)).toContain('M01.A01')
    expect(tr[1].selected).toEqual(['M01.A01'])
    expect(tr[1].steps[0].args.email).not.toContain('sarah.chen')
    expect(tr[1].planner.tokens.input).toBe(900)
    expect(tr[1].planner.calls).toBe(1)
    expect(JSON.stringify(tr)).not.toContain(EMAIL)
  })

  it('a duplicate retry in the same conversation creates no second contact', async () => {
    const { chat, contacts } = await boot([planFixture(createContact('Sarah', 'Chen', EMAIL), { repeat: true })])
    const a = await chat(`Create contact Sarah Chen ${EMAIL}`)
    const b = await chat(`Create contact Sarah Chen ${EMAIL}`, a.body.conversationId)
    expect(contacts(EMAIL)).toHaveLength(1)
    expect(b.body.run.steps[0]).toMatchObject({ status: 'succeeded', outcome: 'replayed', verified: 'yes' })
    expect(b.body.assistantMessage.content).toMatch(/already done/)
  })

  it('a duplicate in a new conversation reconciles to the existing contact', async () => {
    const { chat, contacts } = await boot([planFixture(createContact('Sarah', 'Chen', EMAIL), { repeat: true })])
    await chat(`Create contact Sarah Chen ${EMAIL}`)
    const b = await chat(`Create contact Sarah Chen ${EMAIL}`)
    expect(contacts(EMAIL)).toHaveLength(1)
    expect(b.body.run.steps[0]).toMatchObject({ status: 'succeeded', outcome: 'already_existed', verified: 'yes' })
    expect(b.body.assistantMessage.content).toMatch(/already existed/)
  })

  it('owner variant: looks up the owner and assigns it with the returned contact id', async () => {
    const { chat, contacts } = await boot([planFixture(createContactWithOwner('Priya', 'Nair', 'priya.nair.j1@example.test', 'Ana'), { repeat: true })])
    const r = await chat('Create contact Priya Nair, priya.nair.j1@example.test, owner Ana Reyes')
    expect(r.body.run.status).toBe('completed')
    expect(r.body.run.steps.map((s: { status: string }) => s.status)).toEqual(['succeeded', 'succeeded', 'succeeded'])
    const rows = contacts('priya.nair.j1@example.test')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.owner_id).toBe('u-rep-ana')
  })

  it('an owner that matches nobody fails only the assignment; the created contact is still reported, with no false success', async () => {
    const { chat, contacts } = await boot([planFixture(createContactWithOwner('Priya', 'Nair', 'priya.nair.j1@example.test', 'Dev'), { repeat: true })])
    const r = await chat('Create contact Priya Nair priya.nair.j1@example.test owner Dev')
    // M48.A03 lists active users by default, so the lookup finds nobody.
    expect(r.body.run.status).toBe('partial')
    const s = r.body.run.steps as Array<{ id: string; status: string }>
    expect(s.find((x) => x.id === 's1')?.status).toBe('succeeded')
    expect(s.find((x) => x.id === 's3')?.status).toBe('failed')
    expect(contacts('priya.nair.j1@example.test')).toHaveLength(1)
    expect(contacts('priya.nair.j1@example.test')[0]!.owner_id).toBeNull()
    expect(r.body.assistantMessage.content).not.toMatch(/^Done\./)
  })

  it('reports a handler failure and makes no change', async () => {
    const plan = { kind: 'plan', steps: [{ id: 's1', actionId: 'M01.A01', args: { firstName: 'No', lastName: 'Contact' }, dependsOn: [] }] }
    const { chat, db } = await boot([planFixture(plan, { repeat: true })]).then((b) => ({ ...b, db: t!.db }))
    const before = stateHash(db)
    const r = await chat('Create a contact named No Contact')
    expect(r.body.run.status).toBe('failed')
    expect(r.body.run.steps[0].status).toBe('failed')
    expect(r.body.assistantMessage.content).toMatch(/email or a phone/)
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM contacts WHERE last_name = 'Contact'")?.n).toBe(0)
    expect(before).not.toBe('')
  })
})
