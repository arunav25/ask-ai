import { describe, expect, it } from 'vitest'
import { createCatalogCache } from '../../../src/agent/improved/catalogCache.js'
import { compareRuns, type RunMetrics } from '../../../src/agent/improved/compare.js'
import { createContextRetriever } from '../../../src/agent/improved/contextRetriever.js'
import { classifyNoMatch, uncertainty } from '../../../src/agent/improved/coverage.js'
import { createReadCache } from '../../../src/agent/improved/dataCache.js'
import { ALL_FLAGS, BASELINE_FLAGS, DEFAULT_TUNING, resolveFlags } from '../../../src/agent/improved/flags.js'
import { assignTiers } from '../../../src/agent/improved/tiers.js'
import { planWaves, runPool } from '../../../src/agent/improved/waves.js'
import { createLexicalRetriever } from '../../../src/agent/retrieval.js'
import { emptyContext } from '../../../src/agent/types.js'
import { envSchema } from '../../../src/config.js'
import { fixedClock } from '../../../src/runtime.js'
import { sharedRegistry } from '../../helpers.js'
import { createWorld, step } from './world.js'

describe('flags', () => {
  it('are all off by default', () => {
    expect(resolveFlags({}).flags).toEqual(BASELINE_FLAGS)
  })
  it('master switch turns all on and each ASK_AI_OPT_* overrides it', () => {
    expect(resolveFlags({ ASK_AI_IMPROVED: true }).flags).toEqual(ALL_FLAGS)
    const f = resolveFlags({ ASK_AI_IMPROVED: true, ASK_AI_OPT_SELECTIVE_SCHEMAS: false, ASK_AI_OPT_CONCURRENT_READS: false }).flags
    expect(f).toMatchObject({ contextRetrieval: true, selectiveSchemas: false, concurrentReads: false, boundedWidening: true })
  })
  it('each flag works alone', () => {
    const keys = { contextRetrieval: 'ASK_AI_OPT_CONTEXT_RETRIEVAL', selectiveSchemas: 'ASK_AI_OPT_SELECTIVE_SCHEMAS', boundedWidening: 'ASK_AI_OPT_BOUNDED_WIDENING', concurrentReads: 'ASK_AI_OPT_CONCURRENT_READS' } as const
    for (const [flag, env] of Object.entries(keys)) {
      const on = Object.entries(resolveFlags({ [env]: true }).flags).filter(([, v]) => v).map(([k]) => k)
      expect(on).toEqual([flag])
    }
  })
  it('the cache switch sets both caches unless the data cache is given', () => {
    expect(resolveFlags({ ASK_AI_OPT_CACHE: true }).flags).toMatchObject({ catalogCache: true, dataCache: true })
    expect(resolveFlags({ ASK_AI_OPT_CACHE: true, ASK_AI_OPT_DATA_CACHE: false }).flags).toMatchObject({ catalogCache: true, dataCache: false })
  })
  it('a per-call override wins, and limits are clamped', () => {
    expect(resolveFlags({ ASK_AI_IMPROVED: true }, { dataCache: false }).flags.dataCache).toBe(false)
    expect(resolveFlags({ ASK_AI_READ_CONCURRENCY: 99 }).tuning.readConcurrency).toBe(8)
    expect(resolveFlags({ ASK_AI_WIDEN_ROUNDS: 9 }).tuning.widenRounds).toBe(2)
  })
  it('parses env booleans strictly: "false" is false', () => {
    const base = { ASK_AI_DATA_DIR: 'd' }
    expect(envSchema.parse({ ...base, ASK_AI_IMPROVED: 'false' }).ASK_AI_IMPROVED).toBe(false)
    expect(envSchema.parse({ ...base, ASK_AI_IMPROVED: '1' }).ASK_AI_IMPROVED).toBe(true)
    expect(envSchema.safeParse({ ...base, ASK_AI_IMPROVED: 'yes' }).success).toBe(false)
    expect(envSchema.safeParse({ ...base, ASK_AI_READ_CONCURRENCY: '9' }).success).toBe(false)
  })
})

describe('catalog cache', () => {
  it('is keyed by registry version, rebuilds on a new version and counts hits', async () => {
    const reg = await sharedRegistry()
    const cache = createCatalogCache()
    const a = cache.get(reg)
    expect(cache.get(reg)).toBe(a)
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1, rebuilds: 1 })
    const v2 = Object.create(reg, { version: { value: 'other-version' } })
    const b = cache.get(v2)
    expect(b).not.toBe(a)
    expect(b.version).toBe('other-version')
    expect(cache.stats().rebuilds).toBe(2)
  })
  it('rebuilds every time when reuse is off, with the same content', async () => {
    const reg = await sharedRegistry()
    const cache = createCatalogCache()
    const a = cache.get(reg, false)
    const b = cache.get(reg, false)
    expect(b).not.toBe(a)
    expect(b.entries.get('M01.A03')).toEqual(a.entries.get('M01.A03'))
    expect(cache.stats().rebuilds).toBe(2)
  })
  it('stubs are much smaller than full schemas', async () => {
    const c = createCatalogCache().get(await sharedRegistry())
    let full = 0
    let stub = 0
    for (const e of c.entries.values()) {
      full += e.fullBytes
      stub += e.stubBytes
    }
    expect(stub).toBeLessThan(full / 3)
  })
})

describe('context retriever', () => {
  it('never exceeds the budget, is deterministic across builds and covers the modules named', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const q = 'find the lead and the task for Sarah'
    const a = createContextRetriever(reg, DEFAULT_TUNING).retrieve(q, { budget: 8, catalog: cat })
    const b = createContextRetriever(reg, DEFAULT_TUNING).retrieve(q, { budget: 8, catalog: cat })
    expect(a.candidates.length).toBeLessThanOrEqual(8)
    expect(a).toEqual(b)
    const mods = new Set(a.candidates.map((c) => c.moduleId))
    expect(mods.has('M03') && mods.has('M06')).toBe(true)
  })
  it('without boosts it keeps the baseline order', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const q = 'create a contact with an owner'
    const plain = createContextRetriever(reg, DEFAULT_TUNING).retrieve(q, { budget: 6, catalog: cat, boost: false }).candidates.map((c) => c.actionId)
    const base = createLexicalRetriever(reg).retrieve(q, { budget: 6 }).candidates.map((c) => c.actionId)
    expect(plain).toEqual(base)
  })
  it('uses the conversation context to break a tie between modules', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const r = createContextRetriever(reg, DEFAULT_TUNING)
    const ctx = { ...emptyContext('c'), selected: { M47: 'tkt-1' } }
    const withCtx = r.retrieve('set the priority to high', { budget: 12, ctx, catalog: cat })
    expect(withCtx.candidates[0]).toMatchObject({ actionId: 'M47.A05' })
    expect(withCtx.candidates[0]!.reasons).toContain('ctx:M47')
  })
  it('pins first and records reasons', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const r = createContextRetriever(reg, DEFAULT_TUNING).retrieve('sarah@example.test', { budget: 12, pin: ['M01.A01'], catalog: cat })
    expect(r.candidates[0]).toMatchObject({ actionId: 'M01.A01' })
    expect(r.noMatch).toBe(false)
  })
  it('widening adds candidates and a module the query names but the list lacks', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const r = createContextRetriever(reg, DEFAULT_TUNING)
    const q = 'find the lead and the task for Sarah'
    const r0 = r.retrieve(q, { budget: 4, catalog: cat })
    const r1 = r.retrieve(q, { budget: 4, catalog: cat, round: 1 })
    expect(r1.candidates.length).toBeGreaterThan(r0.candidates.length)
    expect(new Set(r1.candidates.map((c) => c.actionId)).size).toBe(r1.candidates.length)
  })
})

describe('coverage', () => {
  it('flags uncertainty on a weak top score and a cross-module tie, and stays quiet on a confident match', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const r = createContextRetriever(reg, DEFAULT_TUNING)
    expect(uncertainty(r.retrieve('Find the contact Sarah Chen', { budget: 12, catalog: cat }), DEFAULT_TUNING)).toEqual([])
    const weak = uncertainty(r.retrieve('weather forecast in Paris', { budget: 12, catalog: cat }), DEFAULT_TUNING).map((t) => t.kind)
    expect(weak).toContain('cross_module_tie')
    expect(uncertainty(r.retrieve('hello', { budget: 12, catalog: cat }), DEFAULT_TUNING).map((t) => t.kind)).toContain('low_top')
  })
  it('tells a miss from an unsupported capability using catalog vocabulary', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const all = new Set(cat.entries.keys())
    expect(classifyNoMatch('the contacts that match', all, cat, DEFAULT_TUNING)).toBe('miss')
    expect(classifyNoMatch('juggle penguins quickly', all, cat, DEFAULT_TUNING)).toBe('unsupported')
    expect(classifyNoMatch('hello', all, cat, DEFAULT_TUNING)).toBe('defer')
    // A module the actor may not use is not evidence of a miss.
    const noContacts = new Set([...all].filter((id) => !id.startsWith('M01.')))
    expect(classifyNoMatch('contacts', noContacts, cat, DEFAULT_TUNING)).not.toBe('miss')
  })
  it('is stable across catalog rebuilds', async () => {
    const reg = await sharedRegistry()
    const a = createCatalogCache().get(reg)
    const b = createCatalogCache().get(reg)
    for (const q of ['the contacts that match', 'juggle penguins quickly']) {
      expect(classifyNoMatch(q, new Set(a.entries.keys()), a, DEFAULT_TUNING)).toBe(classifyNoMatch(q, new Set(b.entries.keys()), b, DEFAULT_TUNING))
    }
  })
})

describe('tiers', () => {
  it('gives the top k and pinned actions a full schema and the rest a stub', async () => {
    const reg = await sharedRegistry()
    const cat = createCatalogCache().get(reg)
    const r = createContextRetriever(reg, DEFAULT_TUNING).retrieve('find the lead and the task for Sarah', { budget: 12, catalog: cat })
    const t = assignTiers(r, 3, new Set([r.candidates[7]!.actionId]))
    expect(t.full).toHaveLength(4)
    expect(t.full.length + t.stub.length).toBe(r.candidates.length)
    expect(t.full).toContain(r.candidates[7]!.actionId)
  })
})

describe('data cache', () => {
  const mk = async (over: { ttlMs?: number; maxEntries?: number } = {}) => {
    const world = createWorld()
    const clock = { t: Date.parse('2026-01-05T09:00:00Z'), now() { return new Date(this.t) } }
    const cache = createReadCache({ clock, registry: world.registry, ttlMs: over.ttlMs ?? 5000, maxEntries: over.maxEntries ?? 100 })
    return { cache, clock }
  }
  const key = (over: Partial<{ workspaceId: string; actorId: string; actorRole: string; actionId: string; args: unknown }> = {}) => ({ workspaceId: 'w1', actorId: 'u1', actorRole: 'admin', actionId: 'M05.A01', args: { q: 'a' }, ...over })
  const store = (cache: Awaited<ReturnType<typeof mk>>['cache'], k = key(), out: unknown = { n: 1 }) => {
    const l = cache.lookup(k)
    if (l.hit || !l.token) throw new Error('expected a miss')
    return cache.populate(l.token, out)
  }

  it('only reads are eligible', async () => {
    const { cache } = await mk()
    expect(cache.eligible('M05.A01')).toBe(true)
    expect(cache.eligible('M05.A02')).toBe(false)
    expect(cache.eligible('nope')).toBe(false)
  })
  it('hits return a copy, so a caller cannot change the cache', async () => {
    const { cache } = await mk()
    store(cache)
    const h = cache.lookup(key())
    expect(h).toEqual({ hit: true, output: { n: 1 } })
    if (h.hit) (h.output as { n: number }).n = 99
    expect(cache.lookup(key())).toEqual({ hit: true, output: { n: 1 } })
  })
  it('never serves a result across workspaces, actors or roles, or for other args', async () => {
    const { cache } = await mk()
    store(cache)
    expect(cache.lookup(key({ workspaceId: 'w2' })).hit).toBe(false)
    expect(cache.lookup(key({ actorId: 'u2' })).hit).toBe(false)
    expect(cache.lookup(key({ actorRole: 'rep' })).hit).toBe(false)
    expect(cache.lookup(key({ args: { q: 'b' } })).hit).toBe(false)
    expect(cache.lookup(key({ args: { q: 'a' } })).hit).toBe(true)
  })
  it('a write clears only its own workspace', async () => {
    const { cache } = await mk()
    store(cache)
    store(cache, key({ workspaceId: 'w2' }))
    cache.beginWrite('w1')
    cache.endWrite('w1')
    expect(cache.lookup(key()).hit).toBe(false)
    expect(cache.lookup(key({ workspaceId: 'w2' })).hit).toBe(true)
    expect(cache.stats().invalidations).toBe(1)
  })
  it('does not store a read that was in flight during a write', async () => {
    const { cache } = await mk()
    const l = cache.lookup(key())
    cache.beginWrite('w1')
    cache.endWrite('w1')
    if (l.hit || !l.token) throw new Error('expected a miss')
    expect(cache.populate(l.token, { stale: true })).toBe(false)
    expect(cache.lookup(key()).hit).toBe(false)
    expect(cache.stats().populateRejected).toBe(1)
  })
  it('does not store while a write is running', async () => {
    const { cache } = await mk()
    cache.beginWrite('w1')
    const l = cache.lookup(key())
    cache.endWrite('w1')
    if (l.hit || !l.token) throw new Error('expected a miss')
    expect(cache.populate(l.token, {})).toBe(false)
  })
  it('expires entries on the injected clock', async () => {
    const { cache, clock } = await mk({ ttlMs: 1000 })
    store(cache)
    clock.t += 999
    expect(cache.lookup(key()).hit).toBe(true)
    clock.t += 2
    expect(cache.lookup(key()).hit).toBe(false)
  })
  it('evicts the oldest entry at capacity', async () => {
    const { cache } = await mk({ maxEntries: 2 })
    store(cache, key({ args: 1 }))
    store(cache, key({ args: 2 }))
    store(cache, key({ args: 3 }))
    expect(cache.stats()).toMatchObject({ size: 2, evictions: 1 })
    expect(cache.lookup(key({ args: 1 })).hit).toBe(false)
    expect(cache.lookup(key({ args: 3 })).hit).toBe(true)
  })
  it('is off with a zero ttl', async () => {
    const { cache } = await mk({ ttlMs: 0 })
    expect(cache.lookup(key())).toEqual({ hit: false, token: undefined })
  })
})

describe('waves and pool', () => {
  const world = createWorld()
  it('groups consecutive independent reads and makes writes barriers', () => {
    const steps = [step('a', 'M05.A01'), step('b', 'M06.A01'), step('c', 'M05.A02', { name: 'x' }), step('d', 'M05.A01'), step('e', 'M06.A01', {}, ['d'])]
    const w = planWaves(steps, world.registry).map((x) => (x.kind === 'read' ? x.steps.map((s) => s.id).join('') : `!${x.step.id}`))
    expect(w).toEqual(['ab', '!c', 'd', 'e'])
  })
  it('runs at most `limit` tasks at once, keeps result order and isolates failures', async () => {
    let now = 0
    let max = 0
    const stats = { maxInFlight: 0 }
    const task = (i: number) => async () => {
      now++
      max = Math.max(max, now)
      await new Promise((r) => setTimeout(r, 5))
      now--
      if (i === 2) throw new Error('boom')
      return i
    }
    const res = await runPool(Array.from({ length: 7 }, (_, i) => task(i)), 3, undefined, stats)
    expect(max).toBe(3)
    expect(stats.maxInFlight).toBe(3)
    expect(res.map((r) => (r.status === 'fulfilled' ? r.value : 'x'))).toEqual([0, 1, 'x', 3, 4, 5, 6])
  })
  it('stops starting tasks after an abort', async () => {
    const ac = new AbortController()
    let started = 0
    const res = await runPool(
      Array.from({ length: 4 }, () => async () => {
        started++
        ac.abort()
      }),
      1,
      ac.signal,
    )
    expect(started).toBe(1)
    expect(res.filter((r) => r.status === 'rejected')).toHaveLength(3)
  })
})

describe('compareRuns', () => {
  const m = (id: string, over: Partial<RunMetrics> = {}): RunMetrics => ({ scenarioId: id, promptTokens: 100, calls: 1, latencyMs: 10, selectionOk: true, ...over })
  it('reports savings and lists every regression', () => {
    const c = compareRuns([m('a'), m('b')], [m('a', { promptTokens: 60 }), m('b', { promptTokens: 120, selectionOk: false })])
    expect(c.totals.dMeanTokensPct).toBeCloseTo(-0.1)
    expect(c.rows[1]!.regressions).toEqual(['selection', 'tokens'])
    expect(c.regressions).toHaveLength(2)
  })
  it('refuses runs over different scenarios', () => {
    expect(() => compareRuns([m('a')], [m('b')])).toThrow(/same scenarios/)
  })
})

describe('trace clock', () => {
  it('fixedClock is available for cache tests', () => {
    expect(fixedClock('2026-01-05T09:00:00.000Z').now().toISOString()).toBe('2026-01-05T09:00:00.000Z')
  })
})
