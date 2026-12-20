import { afterEach, describe, expect, it } from 'vitest'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { LlmError } from '../../src/llm/types.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { type TestApp, cleanup, startApp, tempDir } from '../helpers.js'
import { createContact, createContactWithOwner, lastUser, planFixture } from './scripts.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

const domainHash = () => stateHash(t!.db, { exclude: (n) => /^(agent_|conversation_context|messages|conversations|llm_)/.test(n) })

async function boot(script: ReturnType<typeof planFixture>[], config = {}) {
  const dir = tempDir()
  seedDataDir(dir)
  const provider = createMockProvider({ script })
  t = await startApp({ dir, provider, config })
  const chat = async (message: string, conversationId?: string) => {
    const res = await t!.app.inject({ method: 'POST', url: '/api/chat', payload: { message, conversationId } })
    return { status: res.statusCode, body: res.json() }
  }
  const traces = async (id: string) => (await t!.app.inject({ url: `/api/conversations/${id}/traces` })).json().traces
  return { provider, chat, traces }
}

describe('plan rejection before effects', () => {
  it('rejects an unknown action, repairs once, then stops with a clear message and no change', async () => {
    const bad = { kind: 'plan', steps: [{ id: 's1', actionId: 'M01.A99', args: {}, dependsOn: [] }] }
    const { chat, provider, traces } = await boot([planFixture(bad), planFixture(bad)])
    const before = domainHash()
    const r = await chat('Create a contact named Sarah Chen sarah@example.test')
    expect(r.status).toBe(200)
    expect(r.body.run.status).toBe('invalid_plan')
    expect(r.body.assistantMessage.content).toMatch(/could not build a safe plan/)
    expect(r.body.usage.calls).toBe(2)
    expect(provider.calls).toHaveLength(2)
    expect(domainHash()).toBe(before)
    const [tr] = await traces(r.body.conversationId)
    expect(tr.issues).toContainEqual({ code: 'unknown_action', path: 'steps.0.actionId' })
    expect(tr.steps).toEqual([])
    // The ledger counts both attempts and marks the request as failed.
    expect(t!.db.get<{ calls: number; success: number }>('SELECT calls, success FROM llm_requests LIMIT 1')).toMatchObject({ calls: 2, success: 0 })
  })

  it('repairs a bad plan once and then runs the corrected plan', async () => {
    const bad = { kind: 'plan', steps: [{ id: 's1', actionId: 'M01.A99', args: {}, dependsOn: [] }] }
    const { chat, provider } = await boot([planFixture(bad), planFixture(createContact('Sarah', 'Chen', 'sarah.fix@example.test'))])
    const r = await chat('Create a contact named Sarah Chen sarah.fix@example.test')
    expect(r.body.run.status).toBe('completed')
    expect(r.body.usage.calls).toBe(2)
    expect(provider.remaining()).toBe(0)
  })

  it('rejects output that is not a plan after one repair', async () => {
    const { chat } = await boot([planFixture({ kind: 'dance' }), planFixture({ nope: true })])
    const r = await chat('Create a contact named Sarah Chen')
    expect(r.body.run.status).toBe('invalid_plan')
  })

  it('a cyclic plan changes nothing', async () => {
    const cyc = {
      kind: 'plan',
      steps: [
        { id: 's1', actionId: 'M01.A01', args: { firstName: 'A', lastName: 'B', email: 'cyc@example.test' }, dependsOn: ['s2'] },
        { id: 's2', actionId: 'M01.A03', args: {}, dependsOn: ['s1'] },
      ],
    }
    const { chat } = await boot([planFixture(cyc, { repeat: true })])
    const before = domainHash()
    const r = await chat('Create a contact named A B cyc@example.test')
    expect(r.body.run.status).toBe('invalid_plan')
    expect(domainHash()).toBe(before)
  })
})

describe('honest answers', () => {
  it('an unsupported request gets a plain answer, no steps and no writes', async () => {
    const { chat, provider } = await boot([planFixture({ kind: 'unsupported', text: 'I cannot book flights.' })])
    const before = domainHash()
    const r = await chat('Book me a flight to Paris')
    expect(r.body.run).toMatchObject({ status: 'unsupported', steps: [] })
    expect(r.body.assistantMessage.content).toBe('I cannot book flights.')
    expect(provider.calls).toHaveLength(1)
    expect(domainHash()).toBe(before)
  })

  it('a plan with steps is rejected when nothing in the catalog matches', async () => {
    const { chat } = await boot([planFixture(createContact('A', 'B', 'a@b.test'), { repeat: true })])
    const before = domainHash()
    const r = await chat('hello there')
    expect(r.body.run.status).toBe('invalid_plan')
    expect(domainHash()).toBe(before)
  })

  it('a greeting costs one model call and runs no handler', async () => {
    const { chat, provider, traces } = await boot([planFixture({ kind: 'answer', text: 'Hello! I can create and find contacts.' })])
    const r = await chat('hello there')
    expect(r.body.run.status).toBe('answered')
    expect(r.body.usage.calls).toBe(1)
    expect(provider.calls).toHaveLength(1)
    const [tr] = await traces(r.body.conversationId)
    expect(tr.retrieval.noMatch).toBe(true)
  })

  it('stays a plain chat when there is no script (mock echo)', async () => {
    t = await startApp()
    const res = await t.app.inject({ method: 'POST', url: '/api/chat', payload: { message: 'hello there' } })
    expect(res.json().assistantMessage.content).toBe('Mock reply #1: you said "hello there"')
  })

  it('maps a provider failure to the usual error and keeps the user message', async () => {
    const { chat } = await boot([{ error: new LlmError('provider_error', 'x', false), when: () => true } as never])
    const r = await chat('Create a contact named Sarah')
    expect(r.status).toBe(502)
    expect(r.body.error.details.conversationId).toBeTruthy()
  })
})

describe('execution', () => {
  it('asks which user when the lookup returns several, and creates the contact without an owner', async () => {
    const { chat } = await boot([planFixture(createContactWithOwner('Zed', 'Quinn', 'zed.quinn@example.test', 'a'), { repeat: true })])
    const r = await chat('Create contact Zed Quinn zed.quinn@example.test owner a')
    const s3 = r.body.run.steps.find((x: { id: string }) => x.id === 's3')
    expect(s3.status).toBe('needs_input')
    expect(r.body.run.status).toBe('partial')
    expect(r.body.run.clarification.options.length).toBeGreaterThan(1)
    expect(t!.db.get<{ owner_id: string | null }>("SELECT owner_id FROM contacts WHERE email = 'zed.quinn@example.test'")?.owner_id).toBeNull()
  })

  it('marks a step blocked when its action is not a plain read or write', async () => {
    const plan = { kind: 'plan', steps: [{ id: 's1', actionId: 'M01.A05', args: { id: 'c1' }, dependsOn: [] }] }
    const { chat } = await boot([planFixture(plan, { repeat: true })])
    const r = await chat('delete contact c1')
    expect(['awaiting_confirmation', 'invalid_plan']).toContain(r.body.run.status)
  })

  it('records usage and cost in the trace', async () => {
    const { chat, traces } = await boot([planFixture(createContact('Sarah', 'Chen', 'sarah.cost@example.test'), { usage: { input: 1000, output: 100 } })])
    const r = await chat('Create a contact named Sarah Chen sarah.cost@example.test')
    const [tr] = await traces(r.body.conversationId)
    expect(tr.planner).toMatchObject({ calls: 1, repairs: 0, tokens: { input: 1000, output: 100 } })
    expect(tr.steps[0]).toMatchObject({ actionId: 'M01.A01', status: 'succeeded', verified: 'yes' })
  })
})

describe('conversation isolation', () => {
  it('keeps pending questions, selection and seen ids apart', async () => {
    const { chat } = await boot([
      planFixture({ kind: 'clarify', question: 'What email for Ann Lee?', known: { firstName: 'Ann' } }, { includes: 'Ann Lee' }),
      planFixture({ kind: 'clarify', question: 'What email for Bo Ray?', known: { firstName: 'Bo' } }, { includes: 'Bo Ray' }),
      planFixture(createContact('Ann', 'Lee', 'ann.iso@example.test'), { includes: 'ann.iso@' }),
    ])
    const a = await chat('Create a contact named Ann Lee')
    const b = await chat('Create a contact named Bo Ray')
    const ctxOf = (id: string) => JSON.parse(t!.db.get<{ data: string }>('SELECT data FROM conversation_context WHERE conversation_id = ?', id)!.data)
    expect(ctxOf(a.body.conversationId).pending.question).toContain('Ann Lee')
    expect(ctxOf(b.body.conversationId).pending.question).toContain('Bo Ray')
    await chat('ann.iso@example.test', a.body.conversationId)
    expect(ctxOf(a.body.conversationId).pending).toBeUndefined()
    expect(Object.keys(ctxOf(a.body.conversationId).selected)).toContain('M01')
    // B did not see A's contact or answer.
    expect(ctxOf(b.body.conversationId).pending.question).toContain('Bo Ray')
    expect(ctxOf(b.body.conversationId).selected).toEqual({})
    expect(ctxOf(b.body.conversationId).seenIds).toEqual([])
  })

  it('rejects an id that another conversation produced', async () => {
    let id = ''
    const useId: ReturnType<typeof planFixture> = {
      when: (req) => req.purpose === 'plan' && lastUser(req).includes('show contact'),
      output: () => ({ kind: 'json', value: { kind: 'plan', steps: [{ id: 's1', actionId: 'M01.A02', args: { id }, dependsOn: [] }] } }),
      repeat: true,
    }
    const { chat } = await boot([planFixture(createContact('Ann', 'Lee', 'ann.iso2@example.test'), { includes: 'Ann Lee' }), useId])
    const a = await chat('Create a contact named Ann Lee ann.iso2@example.test')
    id = a.body.run.steps[0].summary.id as string
    expect(id).toBeTruthy()
    // Conversation A may use its own id. A new conversation may not.
    const own = await chat('show contact details', a.body.conversationId)
    expect(own.body.run.status).toBe('completed')
    const other = await chat('show contact details')
    expect(other.body.run.status).toBe('invalid_plan')
  })
})
