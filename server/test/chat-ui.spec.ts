import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { createContact, planFixture } from './agent/scripts.js'
import { toStoredRun } from '../src/chat/runStore.js'
import { makeTitle } from '../src/chat/title.js'
import { LlmError } from '../src/llm/types.js'
import { createMockProvider } from '../src/llm/mockProvider.js'
import type { ActorResolver } from '../src/agent/confirmService.js'
import { seedDataDir } from '../src/storage/seed.js'
import { type TestApp, cleanup, startApp, tempDir } from './helpers.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

let currentActor = 'user-default'
const actorOf: ActorResolver = () => ({ id: currentActor, role: 'admin', kind: 'user' }) as ReturnType<ActorResolver>

const step = (id: string, actionId: string, args: Record<string, unknown>) => ({ id, actionId, args, dependsOn: [] as string[] })
const searchPlan = { kind: 'plan', steps: [step('s1', 'M06.A03', { status: 'open' }), step('s2', 'M06.A02', { taskId: 'task-nope' })] }
const cancelPlan = (ids: string[]) => ({ kind: 'plan', steps: ids.map((id, i) => step(`s${i + 1}`, 'M06.A10', { taskId: id })) })

async function boot(script: ReturnType<typeof planFixture>[]) {
  const dir = tempDir()
  seedDataDir(dir)
  const provider = createMockProvider({ script })
  currentActor = 'user-default'
  t = await startApp({ dir, provider, actorOf })
  return provider
}

interface Frame { id: number; type: string; data: Record<string, unknown> }
function frames(body: string): Frame[] {
  return body
    .split('\n\n')
    .filter((b) => b.includes('event:'))
    .map((b) => {
      const f = Object.fromEntries(b.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]))
      return { id: Number(f.id), type: f.event as string, data: JSON.parse(f.data as string) }
    })
}
const stream = async (payload: object) => {
  const res = await t!.app.inject({ method: 'POST', url: '/api/chat/stream', payload })
  return { res, frames: res.statusCode === 200 ? frames(res.body) : [] }
}
const events = async (turnId: string, after = 0) => {
  const res = await t!.app.inject({ method: 'GET', url: `/api/turns/${turnId}/events?after=${after}` })
  return { res, frames: frames(res.body) }
}
const count = (sql: string): number => t!.db.get<{ n: number }>(sql)!.n

describe('titles and stored runs', () => {
  it('masks emails, collapses whitespace and caps the length', () => {
    expect(makeTitle('  mail\n  ana@example.com   now ')).toBe('mail a***@example.com now')
    expect(makeTitle('x'.repeat(100))).toHaveLength(60)
  })

  it('keeps only public fields of a run', () => {
    const stored = toStoredRun({
      status: 'awaiting_confirmation',
      traceId: 'trace-1',
      counts: { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0, awaiting: 1, declined: 0 },
      steps: [{ id: 's1', actionId: 'M06.A10', name: 'Cancel', status: 'awaiting_confirmation', verified: 'not_available', summary: { email: 'a@b.co' }, ...({ args: { secret: 1 }, output: { x: 1 } } as object) }],
      confirmation: { id: 'c1', token: 'SECRET', status: 'pending', operation: 'op', reasons: ['bulk'], count: 6, examples: [], unknownScope: false, expiresAt: 'x' },
    })
    const json = JSON.stringify(stored)
    expect(json).not.toMatch(/SECRET|secret|"args"|"output"|traceId/)
  })
})

describe('streamed turns', () => {
  it('streams ordered events and persists the run with the history', async () => {
    await boot([planFixture(searchPlan, { includes: 'partial', repeat: true })])
    const turnId = randomUUID()
    const { res, frames: f } = await stream({ message: 'partial please task-nope', turnId })
    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(f.map((x) => x.id)).toEqual(f.map((_, i) => i + 1))
    expect(f[0]?.type).toBe('turn_started')
    expect(f.map((x) => x.type)).toEqual(['turn_started', 'phase', 'phase', 'step', 'step', 'step', 'step', 'done'])
    const steps = f.filter((x) => x.type === 'step').map((x) => (x.data.step as { id: string; status: string }))
    expect(steps.map((s) => `${s.id}:${s.status}`)).toEqual(['s1:running', 's1:succeeded', 's2:running', 's2:failed'])
    const done = f.at(-1)!.data as { run: { status: string; counts: { failed: number } }; assistantMessage: { id: string } }
    expect(done.run.status).toBe('partial')
    expect(done.run.counts.failed).toBe(1)
    // No private fields anywhere in the stream.
    expect(res.body).not.toMatch(/"(args|output|token|reasoning)"/)

    const conv = f[0]!.data.conversationId as string
    const hist = (await t!.app.inject({ method: 'GET', url: `/api/conversations/${conv}` })).json()
    expect(hist.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant'])
    expect(hist.messages[1].run.status).toBe('partial')
    expect(hist.messages[1].run.steps).toHaveLength(2)
  })

  it('replays a finished turn without a model or handler call', async () => {
    const provider = await boot([planFixture(searchPlan, { includes: 'partial', repeat: true })])
    const turnId = randomUUID()
    const msgs0 = count('SELECT COUNT(*) AS n FROM messages')
    const convs0 = count('SELECT COUNT(*) AS n FROM conversations')
    const first = await stream({ message: 'partial please task-nope', turnId })
    const conv = first.frames[0]!.data.conversationId as string
    expect(provider.calls).toHaveLength(1)
    const again = await stream({ message: 'partial please task-nope', turnId, conversationId: undefined })
    expect(again.frames.at(-1)?.type).toBe('done')
    expect(again.frames[0]?.data.conversationId).toBe(conv)
    expect(provider.calls).toHaveLength(1)
    expect(count('SELECT COUNT(*) AS n FROM messages')).toBe(msgs0 + 2)
    expect(count('SELECT COUNT(*) AS n FROM conversations')).toBe(convs0 + 1)
  })

  it('resumes after a given event and attach never starts a second run', async () => {
    const provider = await boot([planFixture(searchPlan, { includes: 'partial', repeat: true })])
    const turnId = randomUUID()
    const first = await stream({ message: 'partial please task-nope', turnId })
    const resumed = await events(turnId, 4)
    expect(resumed.frames.map((x) => x.id)).toEqual(first.frames.filter((x) => x.id > 4).map((x) => x.id))
    expect(resumed.frames.at(-1)?.type).toBe('done')
    expect(provider.calls).toHaveLength(1)
    expect((await events(turnId, 0)).res.statusCode).toBe(200)
    expect((await t!.app.inject({ method: 'GET', url: `/api/turns/${turnId}/events?after=-1` })).statusCode).toBe(400)
    const status = (await t!.app.inject({ method: 'GET', url: `/api/turns/${turnId}` })).json()
    expect(status.status).toBe('done')
  })

  it('rejects a turn id reused for a different message, and a bad body', async () => {
    await boot([planFixture({ kind: 'answer', text: 'ok' }, { repeat: true })])
    const turnId = randomUUID()
    await stream({ message: 'one', turnId })
    expect((await stream({ message: 'two', turnId })).res.statusCode).toBe(409)
    expect((await stream({ message: 'x', turnId: 'nope' })).res.statusCode).toBe(400)
    expect((await stream({ message: '', turnId: randomUUID() })).res.statusCode).toBe(400)
  })

  it('a model failure is retryable under the same turn id and adds no second user message', async () => {
    const provider = await boot([
      { when: (r) => r.purpose === 'plan', error: new LlmError('provider_error', 'boom', false) },
      planFixture({ kind: 'answer', text: 'Recovered.' }, { repeat: true }),
    ])
    const turnId = randomUUID()
    const users0 = count("SELECT COUNT(*) AS n FROM messages WHERE role = 'user'")
    const first = await stream({ message: 'hello', turnId })
    const err = first.frames.at(-1)!
    expect(err.type).toBe('error')
    expect(err.data).toMatchObject({ code: 'llm_error', retryable: true })
    expect(Object.keys(err.data).sort()).toEqual(['code', 'message', 'retryable', 'seq', 'type'])
    const second = await stream({ message: 'hello', turnId, conversationId: undefined })
    expect(second.frames.at(-1)?.type).toBe('done')
    expect(count("SELECT COUNT(*) AS n FROM messages WHERE role = 'user'")).toBe(users0 + 1)
    expect(provider.calls.length).toBe(2)
    // After success, a third attempt replays and makes no call.
    await stream({ message: 'hello', turnId })
    expect(provider.calls.length).toBe(2)
  })

  it('a held plan streams confirmation_required without a token and writes nothing', async () => {
    const ids = ['task-chen-call', 'task-chen-proposal', 'task-cleo-1', 'task-cleo-2', 'task-cleo-3', 'task-cleo-4']
    await boot([planFixture(cancelPlan(ids), { repeat: true })])
    const before = count("SELECT COUNT(*) AS n FROM tasks WHERE status = 'cancelled'")
    const { res, frames: f } = await stream({ message: `cancel ${ids.join(' ')}`, turnId: randomUUID() })
    const c = f.find((x) => x.type === 'confirmation_required')!.data.confirmation as Record<string, unknown>
    expect(c.count).toBe(6)
    expect(c).not.toHaveProperty('token')
    expect(res.body).not.toContain('"token"')
    expect(count("SELECT COUNT(*) AS n FROM tasks WHERE status = 'cancelled'")).toBe(before)
    // The card comes back through the restore route, with a token.
    const conv = f[0]!.data.conversationId as string
    const restored = (await t!.app.inject({ method: 'GET', url: `/api/conversations/${conv}/confirmation` })).json()
    expect(restored.confirmation.token).toBeTruthy()
  })

  it('marks a turn that was running at boot as interrupted', async () => {
    await boot([planFixture({ kind: 'answer', text: 'ok' }, { repeat: true })])
    const turnId = randomUUID()
    const conv = (await stream({ message: 'hi', turnId })).frames[0]!.data.conversationId as string
    t!.db.run("INSERT INTO turns (actor_id, turn_id, conversation_id, message_hash, status, created_at, updated_at) VALUES ('user-default', 'stuck-turn', ?, 'h', 'running', 'x', 'x')", conv)
    const { createTurnRegistry } = await import('../src/chat/turnRegistry.js')
    const reg = createTurnRegistry({ db: t!.db, clock: { now: () => new Date() }, repo: null as never, chat: null as never, opts: { bufferMax: 10, ttlMs: 1, maxStreamsPerActor: 1 } })
    expect(reg.markInterruptedOnBoot()).toBe(1)
    expect(reg.status({ actor: { id: 'user-default' } as never, turnId: 'stuck-turn' }).status).toBe('interrupted')
  })

  it('limits open streams per actor', async () => {
    await boot([planFixture({ kind: 'answer', text: 'ok' }, { repeat: true })])
    const { createTurnRegistry } = await import('../src/chat/turnRegistry.js')
    const reg = createTurnRegistry({ db: t!.db, clock: { now: () => new Date() }, repo: null as never, chat: null as never, opts: { bufferMax: 10, ttlMs: 1, maxStreamsPerActor: 2 } })
    const actor = { id: 'a' } as never
    const r1 = reg.acquire(actor)
    reg.acquire(actor)
    expect(() => reg.acquire(actor)).toThrow(/Too many/)
    r1()
    expect(() => reg.acquire(actor)).not.toThrow()
  })
})

describe('writes under repeat and resume', () => {
  it('a repeated and a resumed turn create the record once', async () => {
    const provider = await boot([planFixture(createContact('Rae', 'Stone', 'rae.stone@example.test'), { includes: 'rae.stone', repeat: true })])
    const turnId = randomUUID()
    const message = 'create a contact named Rae Stone with email rae.stone@example.test'
    const n = () => count("SELECT COUNT(*) AS n FROM contacts WHERE email = 'rae.stone@example.test'")
    const first = await stream({ message, turnId })
    expect(first.frames.at(-1)?.type).toBe('done')
    expect(n()).toBe(1)
    await stream({ message, turnId })
    await events(turnId, 2)
    await events(turnId, 0)
    expect(n()).toBe(1)
    expect(provider.calls).toHaveLength(1)
    // A new turn id with the same words is a new request. The executor key still prevents a second record.
    const again = await stream({ message, turnId: randomUUID(), conversationId: first.frames[0]!.data.conversationId as string })
    expect(again.frames.at(-1)?.type).toBe('done')
    expect(n()).toBe(1)
  })
})

describe('conversation list and actor scoping', () => {
  it('lists newest first with titles, pages with a cursor, and hides other actors', async () => {
    await boot([planFixture({ kind: 'answer', text: 'ok' }, { repeat: true })])
    const seeded = count('SELECT COUNT(*) AS n FROM conversations')
    for (const m of ['first ana@example.com', 'second', 'third']) await stream({ message: m, turnId: randomUUID() })
    const total = seeded + 3
    const page1 = (await t!.app.inject({ method: 'GET', url: '/api/conversations?limit=2' })).json()
    expect(page1.items).toHaveLength(2)
    expect(page1.next).toBeTruthy()
    const page2 = (await t!.app.inject({ method: 'GET', url: `/api/conversations?limit=50&cursor=${page1.next}` })).json()
    expect(page2.items).toHaveLength(total - 2)
    const all = [...page1.items, ...page2.items]
    expect(new Set(all.map((c: { id: string }) => c.id)).size).toBe(total)
    expect(all.map((c: { title: string }) => c.title)).toContain('first a***@example.com')
    expect(page1.items[0]).toMatchObject({ messageCount: 2, status: 'idle' })
    expect((await t!.app.inject({ method: 'GET', url: '/api/conversations?cursor=%%%' })).statusCode).toBe(400)

    const id = page1.items[0].id as string
    currentActor = 'user-other'
    expect((await t!.app.inject({ method: 'GET', url: '/api/conversations' })).json().items).toEqual([])
    for (const url of [`/api/conversations/${id}`, `/api/conversations/${id}/confirmation`, `/api/conversations/${id}/traces`]) {
      expect((await t!.app.inject({ method: 'GET', url })).statusCode).toBe(404)
    }
    expect((await stream({ message: 'hi', turnId: randomUUID(), conversationId: id })).res.statusCode).toBe(404)
    const turn = (await t!.app.inject({ method: 'GET', url: `/api/turns/${randomUUID()}` })).statusCode
    expect(turn).toBe(404)
  })

  it('loads old messages that have no stored run', async () => {
    await boot([planFixture({ kind: 'answer', text: 'ok' }, { repeat: true })])
    const conv = (await stream({ message: 'hi', turnId: randomUUID() })).frames[0]!.data.conversationId as string
    t!.db.run('UPDATE messages SET run_json = NULL')
    const hist = (await t!.app.inject({ method: 'GET', url: `/api/conversations/${conv}` })).json()
    expect(hist.messages[1].run).toBeNull()
  })
})
