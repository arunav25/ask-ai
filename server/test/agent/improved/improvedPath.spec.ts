import { afterEach, describe, expect, it } from 'vitest'
import { RETRIEVAL_MISS_TEXT } from '../../../src/agent/agent.js'
import type { Config } from '../../../src/config.js'
import { createMockProvider } from '../../../src/llm/mockProvider.js'
import { type Action, createRegistry, defineModule } from '../../../src/registry/index.js'
import type { MockFixture } from '../../../src/llm/mockScript.js'
import { type TestApp, cleanup, startApp, tempDir } from '../../helpers.js'
import { type World, createWorld, planOf, plannerFixture, step } from './world.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

async function boot(script: MockFixture[], config: Partial<Config> = {}, world: World = createWorld()) {
  const provider = createMockProvider({ script })
  t = await startApp({ dir: tempDir(), provider, config, registry: world.registry })
  const chat = async (message: string, conversationId?: string) => {
    const res = await t!.app.inject({ method: 'POST', url: '/api/chat', payload: { message, conversationId } })
    return { status: res.statusCode, body: res.json() }
  }
  const traces = async (id: string) => (await t!.app.inject({ url: `/api/conversations/${id}/traces` })).json().traces
  return { world, provider, chat, traces }
}

const ON: Partial<Config> = { ASK_AI_IMPROVED: true }

describe('flags in traces', () => {
  it('records all flags off by default', async () => {
    const { chat, traces } = await boot([plannerFixture({ kind: 'answer', text: 'ok' })])
    const r = await chat('search widgets')
    const [tr] = await traces(r.body.conversationId)
    expect(tr.flags).toMatchObject({ contextRetrieval: false, selectiveSchemas: false, boundedWidening: false, concurrentReads: false, catalogCache: false, dataCache: false })
  })
  it('records the flags that are on, one by one', async () => {
    const { chat, traces } = await boot([plannerFixture({ kind: 'answer', text: 'ok' }, { repeat: true })], { ASK_AI_OPT_SELECTIVE_SCHEMAS: true, ASK_AI_OPT_CACHE: true, ASK_AI_READ_CONCURRENCY: 2 })
    const r = await chat('search widgets')
    const [tr] = await traces(r.body.conversationId)
    expect(tr.flags).toMatchObject({ contextRetrieval: false, selectiveSchemas: true, boundedWidening: false, concurrentReads: false, catalogCache: true, dataCache: true, tuning: { readConcurrency: 2 } })
  })
})

describe('data cache through the agent', () => {
  const search = planOf(step('s1', 'M05.A01', { q: 'a' }))
  const create = planOf(step('s1', 'M05.A02', { name: 'Beta' }))

  it('serves a repeated read from the cache and refreshes it after a write', async () => {
    const { chat, world, traces } = await boot([plannerFixture(search), plannerFixture(search), plannerFixture(create), plannerFixture(search)], ON)
    const a = await chat('search widgets')
    expect(a.body.run.steps[0].summary.total).toBe(1)
    const b = await chat('search widgets', a.body.conversationId)
    expect(b.body.run.steps[0].summary.total).toBe(1)
    expect(world.calls['M05.A01']).toBe(1)
    const w = await chat('create widget Beta', a.body.conversationId)
    expect(w.body.run.status).toBe('completed')
    // The write cleared the cache, so this read is fresh and sees the new widget.
    const c = await chat('search widgets', a.body.conversationId)
    expect(c.body.run.steps[0].summary.total).toBe(2)
    expect(world.calls['M05.A01']).toBe(2)
    const trs = await traces(a.body.conversationId)
    expect(trs[1].cache.data.hits).toBe(1)
    expect(trs[3].cache.data.invalidations).toBeGreaterThanOrEqual(1)
  })
  it('does not cache when the flag is off', async () => {
    const { chat, world } = await boot([plannerFixture(search), plannerFixture(search)], { ASK_AI_IMPROVED: true, ASK_AI_OPT_DATA_CACHE: false })
    const a = await chat('search widgets')
    await chat('search widgets', a.body.conversationId)
    expect(world.calls['M05.A01']).toBe(2)
  })
  it('does not cache a failed read', async () => {
    const world = createWorld()
    let fail = true
    const orig = world.registry.get('M05.A01')!.action.execute
    ;(world.registry.get('M05.A01')!.action as { execute: unknown }).execute = async (...args: unknown[]) => {
      if (fail) throw new Error('down')
      return (orig as (...a: unknown[]) => unknown)(...args)
    }
    const { chat } = await boot([plannerFixture(search, { repeat: true })], ON, world)
    const a = await chat('search widgets')
    expect(a.body.run.steps[0].status).toBe('failed')
    fail = false
    const b = await chat('search widgets', a.body.conversationId)
    expect(b.body.run.steps[0].status).toBe('succeeded')
  })
})

describe('bounded concurrency through the agent', () => {
  /** Reads hold until `n` are in flight or a short time passes, so a test can see real parallelism. */
  const holdUntil = (world: World, n: number) => {
    world.gate = {
      wait: async () => {
        const end = Date.now() + 60
        while (world.flight.now < n && Date.now() < end) await new Promise((r) => setTimeout(r, 2))
      },
    }
  }
  const reads = (n: number) => planOf(...Array.from({ length: n }, (_, i) => step(`r${i}`, i % 2 ? 'M06.A01' : 'M05.A01', { q: String(i) })))

  it('runs independent reads in parallel up to the limit', async () => {
    const world = createWorld()
    holdUntil(world, 99)
    const { chat, traces } = await boot([plannerFixture(reads(6))], { ...ON, ASK_AI_READ_CONCURRENCY: 3, ASK_AI_OPT_DATA_CACHE: false }, world)
    const r = await chat('search widgets and gadgets')
    expect(r.body.run.status).toBe('completed')
    expect(world.flight.max).toBe(3)
    const [tr] = await traces(r.body.conversationId)
    expect(tr.exec).toMatchObject({ maxParallel: 3, readLimit: 3, waves: 1 })
  })
  it('runs reads one at a time when the flag is off', async () => {
    const world = createWorld()
    holdUntil(world, 99)
    const { chat } = await boot([plannerFixture(reads(4))], {}, world)
    await chat('search widgets and gadgets')
    expect(world.flight.max).toBe(1)
  })
  it('gives the same results and step order as the serial run', async () => {
    const run = async (config: Partial<Config>) => {
      const world = createWorld()
      const { chat } = await boot([plannerFixture(reads(5))], config, world)
      const r = await chat('search widgets and gadgets')
      await t!.close()
      cleanup(t!.dir)
      t = undefined
      return r.body.run.steps
    }
    expect(await run({ ASK_AI_OPT_CONCURRENT_READS: true })).toEqual(await run({}))
  })
  it('serializes writes and keeps their order, with reads around them', async () => {
    const world = createWorld()
    holdUntil(world, 99)
    const plan = planOf(step('r1', 'M05.A01'), step('r2', 'M06.A01'), step('w1', 'M05.A02', { name: 'A' }), step('w2', 'M05.A02', { name: 'B' }), step('r3', 'M05.A01'), step('r4', 'M06.A01'))
    const { chat } = await boot([plannerFixture(plan)], ON, world)
    const r = await chat('create widgets A and B and search widgets and gadgets')
    expect(r.body.run.status).toBe('completed')
    expect(world.writeLog).toEqual(['start:A', 'end:A', 'start:B', 'end:B'])
    // The read after the writes sees both of them.
    expect(r.body.run.steps.find((s: { id: string }) => s.id === 'r3').summary.total).toBe(3)
    expect(r.body.run.steps.find((s: { id: string }) => s.id === 'r1').summary.total).toBe(1)
  })
  it('one failed read does not cancel its siblings', async () => {
    const world = createWorld()
    const act = world.registry.get('M05.A01')!.action as { execute: unknown }
    const orig = act.execute as (...a: unknown[]) => Promise<unknown>
    act.execute = async (i: { q?: string }, ...rest: unknown[]) => {
      if (i.q === '0') throw new Error('boom')
      return orig(i, ...rest)
    }
    const { chat } = await boot([plannerFixture(reads(3))], ON, world)
    const r = await chat('search widgets and gadgets')
    expect(r.body.run.steps.map((s: { status: string }) => s.status)).toEqual(['failed', 'succeeded', 'succeeded'])
    expect(r.body.run.status).toBe('partial')
  })
})

describe('retrieval outcomes', () => {
  it('reports an unsupported capability without a model call and says so in status and trace', async () => {
    const { chat, provider, traces } = await boot([], { ...ON })
    const r = await chat('juggle penguins quickly')
    expect(r.body.run.status).toBe('unsupported')
    expect(provider.calls).toHaveLength(0)
    expect(r.body.usage.calls).toBe(0)
    const [tr] = await traces(r.body.conversationId)
    expect(tr.retrievalOutcome).toBe('unsupported')
    expect(tr.status).toBe('unsupported')
  })
  it('chit-chat still reaches the planner', async () => {
    const { chat, provider } = await boot([plannerFixture({ kind: 'answer', text: 'Hi.' })], ON)
    const r = await chat('hello there')
    expect(r.body.run.status).toBe('answered')
    expect(provider.calls).toHaveLength(1)
  })
  it('reports a retrieval miss when the request names a known area but nothing ranks, after widening', async () => {
    // One action in the catalog: every BM25 score is below the floor, so nothing is retrieved.
    const world = createWorld()
    const tiny = createRegistry([defineModule({ id: 'M05', name: 'Widgets', description: 'w', actions: [world.registry.get('M05.A01')!.action as Action] })])
    const { chat, provider, traces } = await boot([], ON, { ...world, registry: tiny })
    const r = await chat('what widgets are there')
    expect(r.body.run.status).toBe('retrieval_miss')
    expect(r.body.assistantMessage.content).toBe(RETRIEVAL_MISS_TEXT)
    expect(provider.calls).toHaveLength(0)
    const [tr] = await traces(r.body.conversationId)
    expect(tr.retrievalOutcome).toBe('miss')
    expect(tr.retrieval.widening).toBeDefined()
  })
  it('the baseline does not short-circuit', async () => {
    const { chat, provider } = await boot([plannerFixture({ kind: 'unsupported', text: 'No.' })], {})
    const r = await chat('juggle penguins quickly')
    expect(provider.calls).toHaveLength(1)
    expect(r.body.run.status).toBe('unsupported')
  })
})

describe('follow-ups', () => {
  it('a short follow-up with no content words reaches the planner', async () => {
    const { chat, provider } = await boot([plannerFixture({ kind: 'answer', text: 'Hi.' }), plannerFixture({ kind: 'answer', text: 'Sure.' })], ON)
    const a = await chat('hello there')
    const b = await chat('juggle penguins quickly', a.body.conversationId)
    expect(provider.calls).toHaveLength(2)
    expect(b.body.run.status).toBe('answered')
  })
})

describe('restart', () => {
  it('starts with a cold cache and still reads correct data', async () => {
    const search = planOf(step('s1', 'M05.A01', { q: 'a' }))
    const create = planOf(step('s1', 'M05.A02', { name: 'Beta' }))
    const world = createWorld()
    const { chat } = await boot([plannerFixture(search), plannerFixture(search), plannerFixture(create)], ON, world)
    const a = await chat('search widgets')
    await chat('search widgets', a.body.conversationId)
    expect(world.calls['M05.A01']).toBe(1)
    await chat('create widget Beta', a.body.conversationId)
    // A new app on the same registry has its own, empty cache: the first read calls the handler.
    await t!.close()
    const provider = createMockProvider({ script: [plannerFixture(search)] })
    t = await startApp({ dir: t!.dir, provider, config: ON, registry: world.registry })
    const r = await t.app.inject({ method: 'POST', url: '/api/chat', payload: { message: 'search widgets', conversationId: a.body.conversationId } })
    expect(r.json()).toMatchObject({ run: { status: 'completed' } })
    expect(world.calls['M05.A01']).toBe(2)
  })
})
