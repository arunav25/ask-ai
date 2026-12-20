import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_PROMPT_BYTES } from '../../../src/agent/planner.js'
import { type RunMetrics, compareRuns, renderComparison } from '../../../src/agent/improved/compare.js'
import type { Config } from '../../../src/config.js'
import { createMockProvider } from '../../../src/llm/mockProvider.js'
import { type TestApp, cleanup, sharedRegistry, startApp, tempDir } from '../../helpers.js'
import { NN_CASES } from './nn.js'
import { plannerFixture, promptActions } from './world.js'

let t: TestApp | undefined
afterEach(async () => {
  if (t) await t.close()
  if (t) cleanup(t.dir)
  t = undefined
})

interface Seen {
  full: string[]
  stub: string[]
}
async function boot(config: Partial<Config>, output: (seen: Seen) => unknown) {
  const provider = createMockProvider({ script: [plannerFixture((req) => output(promptActions(req)), { repeat: true })] })
  t = await startApp({ dir: tempDir(), provider, config, registry: await sharedRegistry() })
  const chat = async (message: string, conversationId?: string) => {
    const res = await t!.app.inject({ method: 'POST', url: '/api/chat', payload: { message, conversationId } })
    return { status: res.statusCode, body: res.json() }
  }
  const traces = async (id: string) => (await t!.app.inject({ url: `/api/conversations/${id}/traces` })).json().traces
  return { provider, chat, traces }
}

/** The mock model answers in chat. Only the prompt matters here: its size and which actions it lists. */
async function runScenarios(config: Partial<Config>) {
  let seen: Seen = { full: [], stub: [] }
  const { chat, traces } = await boot(config, (s) => {
    seen = s
    return { kind: 'answer', text: 'ok' }
  })
  const metrics: RunMetrics[] = []
  const flags: unknown[] = []
  let maxBytes = 0
  for (const c of NN_CASES.filter((x) => !x.selected)) {
    const r = await chat(c.query)
    const [tr] = await traces(r.body.conversationId)
    maxBytes = Math.max(maxBytes, tr.prompt.bytes)
    flags.push(tr.flags)
    metrics.push({ scenarioId: c.id, promptTokens: tr.planner.tokens.input, calls: tr.planner.calls, latencyMs: 0, selectionOk: [...seen.full, ...seen.stub].includes(c.expected) })
  }
  return { metrics, flags, maxBytes }
}

describe('improved path against baseline on the same scenarios (mock provider)', () => {
  it('lowers mean prompt tokens, does not lower selection, and records the flags', async () => {
    const base = await runScenarios({})
    await t!.close()
    cleanup(t!.dir)
    t = undefined
    const imp = await runScenarios({ ASK_AI_IMPROVED: true })
    const cmp = compareRuns(base.metrics, imp.metrics)
    // Regressions are listed, never filtered.
    console.log(`${renderComparison(cmp, { label: 'mock', flags: 'all' }).split('\n').slice(0, 12).join('\n')}\nregressions: ${cmp.regressions.length}`)
    expect(cmp.totals.meanTokensImp).toBeLessThan(cmp.totals.meanTokensBase)
    expect(cmp.totals.selectionImp).toBeGreaterThanOrEqual(cmp.totals.selectionBase)
    expect(cmp.totals.meanCallsImp).toBeLessThanOrEqual(cmp.totals.meanCallsBase)
    expect(imp.maxBytes).toBeLessThanOrEqual(MAX_PROMPT_BYTES)
    expect(base.flags.every((f) => Object.values(f as object).filter((v) => typeof v === 'boolean').every((v) => v === false))).toBe(true)
    expect(imp.flags.every((f) => (f as { selectiveSchemas: boolean }).selectiveSchemas)).toBe(true)
    if (process.env.ASK_AI_WRITE_EVIDENCE) {
      mkdirSync(dirname(process.env.ASK_AI_WRITE_EVIDENCE), { recursive: true })
      writeFileSync(process.env.ASK_AI_WRITE_EVIDENCE, renderComparison(cmp, { label: 'mock provider, near-neighbor fixture v1', flags: 'all six (ASK_AI_IMPROVED=true)' }))
    }
  }, 120_000)

  it('each optimization alone keeps calls per request and the byte cap', async () => {
    for (const config of [{ ASK_AI_OPT_SELECTIVE_SCHEMAS: true }, { ASK_AI_OPT_CONTEXT_RETRIEVAL: true }, { ASK_AI_OPT_BOUNDED_WIDENING: true }, { ASK_AI_OPT_CACHE: true }] as Array<Partial<Config>>) {
      const { chat, traces } = await boot(config, () => ({ kind: 'answer', text: 'ok' }))
      const r = await chat('find the lead Sam Rivers')
      const [tr] = await traces(r.body.conversationId)
      expect(tr.planner.calls).toBe(1)
      expect(tr.prompt.bytes).toBeLessThanOrEqual(MAX_PROMPT_BYTES)
      await t!.close()
      cleanup(t!.dir)
      t = undefined
    }
  })
})

describe('widening', () => {
  const widen = async (config: Partial<Config>, query: string) => {
    const { chat, traces } = await boot({ ASK_AI_OPT_BOUNDED_WIDENING: true, ...config }, () => ({ kind: 'unsupported', text: 'No.' }))
    const r = await chat(query)
    const [tr] = await traces(r.body.conversationId)
    return tr
  }
  it('widens when coverage is uncertain, and logs the trigger and the ids it added', async () => {
    // Without context ranking the plain BM25 scores of two modules are close for this request.
    const tr = await widen({}, 'Find the contact Sarah Chen')
    expect(tr.retrieval.widening).toHaveLength(1)
    expect(tr.retrieval.widening[0]).toMatchObject({ round: 1, triggers: expect.arrayContaining(['cross_module_tie']) })
    expect(tr.retrieval.widening[0].added.length).toBeGreaterThan(0)
    expect(tr.retrieval.candidates.length).toBeGreaterThan(12)
  })
  it('does not widen on a confident match', async () => {
    const tr = await widen({ ASK_AI_OPT_CONTEXT_RETRIEVAL: true }, 'Find the contact Sarah Chen')
    expect(tr.retrieval.widening).toBeUndefined()
    expect(tr.retrieval.candidates).toHaveLength(12)
  })
  it('never runs more rounds than configured', async () => {
    expect((await widen({ ASK_AI_WIDEN_ROUNDS: 2 }, 'weather forecast in Paris')).retrieval.widening.length).toBeLessThanOrEqual(2)
    expect((await widen({ ASK_AI_WIDEN_ROUNDS: 0 }, 'weather forecast in Paris')).retrieval.widening).toBeUndefined()
  })
})

describe('selective schemas', () => {
  it('names a read-only stub with its required args: one call, no correction round', async () => {
    let named: string | undefined
    const { chat, provider, traces } = await boot({ ASK_AI_OPT_SELECTIVE_SCHEMAS: true, ASK_AI_FULL_SCHEMA_K: 1 }, (s) => {
      const id = s.stub.find((x) => /^M\d+\.A03$/.test(x))
      named = id
      return id ? { kind: 'plan', steps: [{ id: 's1', actionId: id, args: {}, dependsOn: [] }] } : { kind: 'answer', text: 'ok' }
    })
    const r = await chat('find the lead and the task for Sarah')
    expect(named).toBeDefined()
    expect(provider.calls).toHaveLength(1)
    expect(r.body.usage.calls).toBe(1)
    const [tr] = await traces(r.body.conversationId)
    expect(tr.prompt.widenedOnRepair).toBe(false)
  })
  it('names a stub action with an invalid argument: one correction round re-sends it with its full schema, within the call budget', async () => {
    let first: string | undefined
    const prompts: Seen[] = []
    const { chat, provider, traces } = await boot({ ASK_AI_OPT_SELECTIVE_SCHEMAS: true, ASK_AI_FULL_SCHEMA_K: 1 }, (s) => {
      prompts.push(s)
      if (!first) {
        first = s.stub[0]
        return { kind: 'plan', steps: [{ id: 's1', actionId: first, args: { notAnArg: 1 }, dependsOn: [] }] }
      }
      return { kind: 'answer', text: 'ok' }
    })
    const r = await chat('find the lead and the task for Sarah')
    expect(provider.calls).toHaveLength(2)
    expect(prompts[0]!.stub).toContain(first)
    expect(prompts[1]!.full).toContain(first)
    expect(r.body.usage.calls).toBe(2)
    const [tr] = await traces(r.body.conversationId)
    expect(tr.prompt.widenedOnRepair).toBe(true)
    expect(tr.retrievalOutcome).toBe('widened')
  })
  it('an unlisted action adds the next widening tranche to the correction prompt', async () => {
    const prompts: Seen[] = []
    const { chat } = await boot({ ASK_AI_IMPROVED: true }, (s) => {
      prompts.push(s)
      return prompts.length === 1 ? { kind: 'plan', steps: [{ id: 's1', actionId: 'M99.A01', args: {}, dependsOn: [] }] } : { kind: 'answer', text: 'ok' }
    })
    await chat('Find the contact Sarah Chen')
    expect(prompts).toHaveLength(2)
    expect(prompts[1]!.full.length + prompts[1]!.stub.length).toBeGreaterThan(prompts[0]!.full.length + prompts[0]!.stub.length)
  })
})
