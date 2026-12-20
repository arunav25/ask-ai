import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAnthropicProvider } from '../src/llm/anthropicProvider.js'
import { createMockProvider } from '../src/llm/mockProvider.js'
import { createProvider } from '../src/llm/provider.js'
import { LlmError } from '../src/llm/types.js'
import { callWithTimeout } from '../src/llm/withTimeout.js'

const req = { messages: [{ role: 'system' as const, content: 'sys' }, { role: 'user' as const, content: 'hi there' }] }

describe('mock provider', () => {
  it('is deterministic', async () => {
    const p = createMockProvider()
    const a = await p.complete(req)
    const b = await p.complete(req)
    expect({ ...a, latencyMs: 0 }).toEqual({ ...b, latencyMs: 0 })
    expect(a.text).toBe('Mock reply #1: you said "hi there"')
  })

  it('counts user messages and reports usage', async () => {
    const r = await createMockProvider().complete({
      messages: [...req.messages, { role: 'assistant', content: 'x' }, { role: 'user', content: 'again' }],
    })
    expect(r.text).toContain('#2')
    expect(r.usage).toMatchObject({ calls: 1, cachedInputTokens: 0 })
    expect(r.usage.inputTokens).toBeGreaterThan(0)
  })

  it('fails on triggers only when honouring them', async () => {
    const msg = (c: string) => ({ messages: [{ role: 'user' as const, content: c }] })
    await expect(createMockProvider().complete(msg('[[mock:timeout]]'))).rejects.toMatchObject({ code: 'timeout' })
    await expect(createMockProvider().complete(msg('[[mock:error]]'))).rejects.toMatchObject({ code: 'provider_error' })
    await expect(createMockProvider().complete(msg('[[mock:invalid]]'))).rejects.toMatchObject({ code: 'invalid_output' })
    const off = await createMockProvider({ honorTriggers: false }).complete(msg('[[mock:error]]'))
    expect(off.text).toContain('Mock reply')
  })
})

describe('provider factory and anthropic stub', () => {
  it('selects by config', () => {
    expect(createProvider({ ASK_AI_LLM_PROVIDER: 'mock', ANTHROPIC_MODEL: 'm' }).name).toBe('mock')
    expect(createProvider({ ASK_AI_LLM_PROVIDER: 'anthropic', ANTHROPIC_MODEL: 'm', ANTHROPIC_API_KEY: 'k' }).name).toBe('anthropic')
  })
  it('stub never calls out', async () => {
    await expect(createAnthropicProvider({ model: 'm' }).complete({ messages: [] })).rejects.toMatchObject({ code: 'not_configured' })
    await expect(createAnthropicProvider({ model: 'm', apiKey: 'k' }).complete({ messages: [] })).rejects.toBeInstanceOf(LlmError)
  })
})

describe('callWithTimeout', () => {
  afterEach(() => vi.useRealTimers())

  it('maps a hung call to a timeout error', async () => {
    vi.useFakeTimers()
    const p = callWithTimeout(20, undefined, () => new Promise<never>(() => {}))
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(25)
    await assertion
  })

  it('returns the value when fast', async () => {
    await expect(callWithTimeout(1000, undefined, async () => 7)).resolves.toBe(7)
  })
})
