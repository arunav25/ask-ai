import { describe, expect, it } from 'vitest'
import { type Pricing } from '../../src/llm/cost.js'
import { createMockProvider } from '../../src/llm/mockProvider.js'
import { fail, hang, json, reply, transientError } from '../../src/llm/mockScript.js'
import { RequestBudget, type ResilienceConfig, createLlmClient } from '../../src/llm/resilience.js'
import { manualScheduler } from '../../src/llm/scheduler.js'
import { type AttemptRecord, LlmError, type LlmOutput } from '../../src/llm/types.js'
import { req } from './fixtures.js'

const cfg: ResilienceConfig = { maxRetries: 2, backoffBaseMs: 100, backoffCapMs: 1000, maxRepairs: 1, totalTimeoutMs: 20_000, maxRepairIssueChars: 50 }
const pricing: Pricing = { currency: 'USD', inputPerMTok: 1, outputPerMTok: 0, cacheReadPerMTok: 0, cacheWritePerMTok: 0, source: 'fixture', asOf: '2026-01-01' }

function setup(script: Parameters<typeof createMockProvider>[0], over: Partial<ResilienceConfig> = {}) {
  const sched = manualScheduler({ random: 1 }) // full jitter at its maximum: delay = min(cap, base * 2^n)
  const provider = createMockProvider({ ...script, scheduler: sched })
  const records: AttemptRecord[] = []
  const llm = createLlmClient({ provider, cfg: { ...cfg, ...over }, pricing, scheduler: sched, sink: { onAttempt: (r) => records.push(r) } })
  return { sched, provider, llm, records }
}
const needsText = (o: LlmOutput) => (o.kind === 'text' && o.text === 'good' ? null : [{ code: 'bad_text' }])

describe('retry', () => {
  it('retries transient errors with exponential backoff, then succeeds', async () => {
    const { sched, llm, provider, records } = setup({ script: [transientError(429), transientError(503), reply('ok', { input: 10 })] })
    const p = llm.complete(req())
    await sched.advance(100)
    await sched.advance(200)
    const res = await p
    expect(sched.sleeps).toEqual([100, 200])
    expect(provider.calls).toHaveLength(3)
    expect(res.calls).toBe(3)
    expect(records.map((r) => [r.kind, r.outcome, r.attempt])).toEqual([['first', 'error', 1], ['retry', 'error', 2], ['retry', 'ok', 3]])
  })

  it('gives up after maxRetries with the last error and a cap marker', async () => {
    const { sched, llm, provider } = setup({ script: [transientError(), transientError(), transientError(), reply('never')] })
    const p = llm.complete(req())
    const assertion = expect(p).rejects.toMatchObject({ code: 'provider_error', info: { capHit: 'max_retries', calls: 3 } })
    await sched.advance(100)
    await sched.advance(200)
    await assertion
    expect(provider.calls).toHaveLength(3)
  })

  it('caps the backoff delay', async () => {
    const { sched, llm } = setup({ script: [transientError(), transientError(), reply('ok')] }, { backoffBaseMs: 800, backoffCapMs: 1000 })
    const p = llm.complete(req())
    await sched.advance(800)
    await sched.advance(1000)
    await p
    expect(sched.sleeps).toEqual([800, 1000])
  })

  it('stops when the total time budget would be exceeded', async () => {
    const { sched, llm, provider } = setup({ script: [transientError(), reply('ok')] }, { totalTimeoutMs: 150, backoffBaseMs: 100 })
    await expect(llm.complete(req('x', { timeoutMs: 100 }))).rejects.toMatchObject({ info: { capHit: 'total_time' } })
    expect(provider.calls).toHaveLength(1)
    expect(sched.sleeps).toEqual([])
  })

  it.each([
    ['validation', new LlmError('validation', 'bad request', false, { status: 400 })],
    ['permission', new LlmError('permission', 'nope', false, { status: 401 })],
  ])('does not retry %s errors', async (_n, err) => {
    const { llm, provider } = setup({ script: [fail(err), reply('ok')] })
    await expect(llm.complete(req())).rejects.toMatchObject({ code: err.code })
    expect(provider.calls).toHaveLength(1)
  })

  it('honours maxRetries=0', async () => {
    const { llm, provider } = setup({ script: [transientError(), reply('ok')] }, { maxRetries: 0 })
    await expect(llm.complete(req())).rejects.toMatchObject({ info: { capHit: 'max_retries' } })
    expect(provider.calls).toHaveLength(1)
  })

  it('aborts during backoff without another call', async () => {
    const { sched, llm, provider } = setup({ script: [transientError(), reply('ok')] })
    const ctrl = new AbortController()
    const p = llm.complete(req('x', { signal: ctrl.signal }))
    const assertion = expect(p).rejects.toMatchObject({ code: 'aborted' })
    await sched.advance(10)
    ctrl.abort()
    await assertion
    expect(provider.calls).toHaveLength(1)
  })

  it('shares retry caps across calls through one budget', async () => {
    const { sched, llm, provider } = setup({ script: [transientError(), transientError(), reply('a'), transientError(), reply('b')] })
    const budget = new RequestBudget(cfg, () => sched.now())
    const first = llm.complete(req(), { budget })
    await sched.advance(100)
    await sched.advance(200)
    await first
    expect(budget.retriesLeft()).toBe(0)
    await expect(llm.complete(req(), { budget })).rejects.toMatchObject({ info: { capHit: 'max_retries' } })
    expect(provider.calls).toHaveLength(4)
  })
})

describe('timeout', () => {
  it('surfaces a typed timeout error after one bounded retry', async () => {
    const { sched, llm, provider } = setup({ script: [hang(), hang(), hang()] })
    const p = llm.complete(req('x', { timeoutMs: 500 }))
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout', transient: true })
    await sched.advance(500)
    await sched.advance(100)
    await sched.advance(500)
    await assertion
    expect(provider.calls).toHaveLength(2)
  })

  it('timeout then success works', async () => {
    const { sched, llm } = setup({ script: [hang(), reply('ok')] })
    const p = llm.complete(req('x', { timeoutMs: 500 }))
    await sched.advance(500)
    await sched.advance(100)
    expect((await p).output).toEqual({ kind: 'text', text: 'ok' })
  })

  it('treats latency above the timeout as a timeout', async () => {
    const { sched, llm } = setup({ script: [{ output: { kind: 'text', text: 'slow' }, latencyMs: 900 }] }, { maxRetries: 0 })
    const p = llm.complete(req('x', { timeoutMs: 500 }))
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout' })
    await sched.advance(500)
    await assertion
  })
})

describe('repair', () => {
  it('re-asks once with issue codes and succeeds, summing usage', async () => {
    const { llm, provider, records } = setup({ script: [reply('bad', { input: 10, output: 1 }), reply('good', { input: 20, output: 2 })] })
    const res = await llm.complete(req('x', { validate: needsText }))
    expect(res.calls).toBe(2)
    expect(res.usage).toMatchObject({ input: 30, output: 3 })
    const second = provider.calls[1]!
    expect(second.messages.at(-1)!.content).toContain('bad_text')
    expect(second.messages.at(-2)).toEqual({ role: 'assistant', content: 'bad' })
    expect(records.map((r) => r.kind)).toEqual(['first', 'repair'])
  })

  it('stops with a clear invalid_output error after the repair', async () => {
    const { llm, provider } = setup({ script: [reply('bad'), reply('bad'), reply('good')] })
    await expect(llm.complete(req('x', { validate: needsText }))).rejects.toMatchObject({
      code: 'invalid_output',
      transient: false,
      info: { attempts: 2, capHit: 'max_repairs', issues: [{ code: 'bad_text' }] },
    })
    expect(provider.calls).toHaveLength(2)
  })

  it('does not repair when maxRepairs is 0, and bounds the echoed output', async () => {
    const a = setup({ script: [reply('bad'), reply('good')] }, { maxRepairs: 0 })
    await expect(a.llm.complete(req('x', { validate: needsText }))).rejects.toMatchObject({ code: 'invalid_output', info: { attempts: 1 } })
    const b = setup({ script: [reply('z'.repeat(500)), reply('good')] })
    await b.llm.complete(req('x', { validate: needsText }))
    expect(b.provider.calls[1]!.messages.at(-2)!.content).toHaveLength(50)
  })
})

describe('accounting', () => {
  it('sums failed attempts, retries and repairs into the request cost', async () => {
    const { sched, llm } = setup({ script: [transientError(), reply('bad', { input: 100 }), reply('good', { input: 50 })] })
    const p = llm.complete(req('x', { validate: needsText }))
    await sched.advance(100)
    const res = await p
    expect(res.calls).toBe(3)
    // pricing is 1 micro-USD per input token
    expect(res.costUsd).toBeCloseTo(150e-6, 10)
    expect(res.usage.input).toBe(150)
  })

  it('carries usage on a final failure and survives a throwing sink', async () => {
    const sched = manualScheduler()
    const provider = createMockProvider({ script: [json({ a: 1 }, { input: 40 })], scheduler: sched })
    const llm = createLlmClient({ provider, cfg: { ...cfg, maxRepairs: 0 }, pricing, scheduler: sched, sink: { onAttempt: () => { throw new Error('disk full') } } })
    await expect(llm.complete(req('x', { validate: () => [{ code: 'never_valid' }] }))).rejects.toMatchObject({ info: { usage: { input: 40 }, calls: 1 } })
  })
})
