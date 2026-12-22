import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../src/config.js'
import { planJsonSchema } from '../../src/agent/types.js'
import { createGeminiProvider, decodeFreeObjects, GEMINI_THINKING_HEADROOM, geminiSafeSchema } from '../../src/llm/geminiProvider.js'
import { type FetchLike, parseRetryAfter } from '../../src/llm/httpProvider.js'
import { createOpenAiProvider } from '../../src/llm/openaiProvider.js'
import { createLlm, createProvider, pricingFromConfig } from '../../src/llm/provider.js'
import { manualScheduler } from '../../src/llm/scheduler.js'
import type { LlmProvider } from '../../src/llm/types.js'
import { tempDir } from '../helpers.js'
import { req } from './fixtures.js'
import gemini from './fixtures/gemini.json' with { type: 'json' }
import openai from './fixtures/openai.json' with { type: 'json' }

const sig = new AbortController().signal
type Seen = { url: string; headers: Record<string, string>; body: Record<string, unknown> }
function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const seen: Seen[] = []
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> })
    return { ok: status < 400, status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, json: async () => body }
  }
  return { fetch, seen }
}
const schema = { name: 'plan', jsonSchema: { type: 'object' } }
const wrapGemini = (text: string) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } })
const wrapOpenAi = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 2 } })

const providers: Array<[string, (f: FetchLike) => LlmProvider, (t: string) => unknown, unknown, unknown]> = [
  ['gemini', (fetch) => createGeminiProvider({ apiKey: 'key-123456', model: 'm', fetch }), wrapGemini, gemini.json, gemini.text],
  ['openai', (fetch) => createOpenAiProvider({ apiKey: 'key-123456', model: 'm', fetch }), wrapOpenAi, openai.json, openai.text],
]

describe.each(providers)('%s provider (recorded fixtures)', (name, make, wrap, jsonFixture, textFixture) => {
  it('returns structured JSON and maps usage with cached tokens split out', async () => {
    const { fetch, seen } = fakeFetch(200, jsonFixture)
    const out = await make(fetch).attempt(req('x', { schema }), sig)
    expect(out.output).toEqual({ kind: 'json', value: { intent: 'list' } })
    expect(out.usage).toEqual({ input: 60, output: name === 'gemini' ? 12 : 8, cacheRead: 40, cacheWrite: 0 })
    expect(JSON.stringify(seen[0]!.body)).toContain('"type":"object"')
  })

  it('returns plain text', async () => {
    const out = await make(fakeFetch(200, textFixture).fetch).attempt(req(), sig)
    expect(out.output).toEqual({ kind: 'text', text: 'hello' })
  })

  it('sends the key in a header, never in the URL', async () => {
    const { fetch, seen } = fakeFetch(200, wrap('{}'))
    await make(fetch).attempt(req('x', { schema }), sig)
    expect(seen[0]!.url).not.toContain('key-123456')
    expect(Object.values(seen[0]!.headers).join(' ')).toContain('key-123456')
  })

  it.each([
    [401, 'not_configured', false],
    [403, 'not_configured', false],
    [429, 'rate_limited', true],
    [500, 'provider_error', true],
    [503, 'provider_error', true],
    [400, 'validation', false],
    [404, 'validation', false],
  ])('maps HTTP %i to %s (transient %s) without echoing the body', async (status, code, transient) => {
    const { fetch } = fakeFetch(status, { error: 'raw body key-123456' })
    const err = await make(fetch).attempt(req(), sig).catch((e) => e)
    expect(err).toMatchObject({ code, transient, info: { status } })
    expect(err.message).not.toContain('key-123456')
  })

  it('maps a network failure to a transient error', async () => {
    const fetch: FetchLike = async () => {
      throw Object.assign(new TypeError('fetch failed key-123456'), { name: 'TypeError' })
    }
    const err = await make(fetch).attempt(req(), sig).catch((e) => e)
    expect(err).toMatchObject({ code: 'provider_error', transient: true })
    expect(err.message).not.toContain('key-123456')
  })

  it('carries Retry-After on a 429', async () => {
    const err = await make(fakeFetch(429, {}, { 'retry-after': '7' }).fetch).attempt(req(), sig).catch((e) => e)
    expect(err.info.retryAfterMs).toBe(7000)
  })

  it('treats truncated structured output as invalid and keeps its usage', async () => {
    const cut = name === 'gemini'
      ? { candidates: [{ content: { parts: [{ text: '{"a"' }] }, finishReason: 'MAX_TOKENS' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 9 } }
      : { choices: [{ finish_reason: 'length', message: { content: '{"a"' } }], usage: { prompt_tokens: 3, completion_tokens: 9 } }
    const err = await make(fakeFetch(200, cut).fetch).attempt(req('x', { schema }), sig).catch((e) => e)
    expect(err).toMatchObject({ code: 'invalid_output', info: { usage: { input: 3, output: 9 } } })
  })

  it('repairs unparsable JSON through the existing repair loop', async () => {
    const bodies = [wrap('not json {'), wrap('{"ok":true}')]
    const sent: Seen[] = []
    const fetch: FetchLike = async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> })
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => bodies.shift() }
    }
    const llm = createLlm(loadConfig({ ASK_AI_DATA_DIR: tempDir() }), { provider: make(fetch), scheduler: manualScheduler() })
    const res = await llm.complete(
      req('x', { schema, validate: (o) => (o.kind === 'json' ? null : [{ code: 'not_json' }]) }),
    )
    expect(res.output).toEqual({ kind: 'json', value: { ok: true } })
    expect(res.calls).toBe(2)
    expect(JSON.stringify(sent[1]!.body)).toContain('not_json')
  })

  it('retries a 429 and waits at least Retry-After', async () => {
    const answers = [{ status: 429, body: {}, ra: '3' }, { status: 200, body: wrap('{}'), ra: null }]
    const fetch: FetchLike = async () => {
      const a = answers.shift()!
      return { ok: a.status < 400, status: a.status, headers: { get: () => a.ra }, json: async () => a.body }
    }
    const sched = manualScheduler()
    const cfg = loadConfig({ ASK_AI_DATA_DIR: tempDir(), ASK_AI_LLM_TOTAL_TIMEOUT_MS: '60000', ASK_AI_LLM_TIMEOUT_MS: '15000' })
    const llm = createLlm(cfg, { provider: make(fetch), scheduler: sched })
    const p = llm.complete(req('x', { schema }))
    await sched.advance(3000)
    const res = await p
    expect(res.calls).toBe(2)
    expect(sched.sleeps[0]).toBeGreaterThanOrEqual(3000)
  })
})

describe('provider selection and config', () => {
  const base = { ASK_AI_DATA_DIR: '' }
  it('selects by env', () => {
    const cfg = (o: Record<string, string>) => loadConfig({ ASK_AI_DATA_DIR: tempDir(), ...o })
    expect(createProvider(cfg({ ASK_AI_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'g' }))).toMatchObject({ name: 'gemini', model: 'g' })
    expect(createProvider(cfg({ ASK_AI_LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k', OPENAI_MODEL: 'o' }))).toMatchObject({ name: 'openai', model: 'o' })
    expect(createProvider(cfg({})).name).toBe('mock')
    void base
  })

  it('fails at startup with not_configured when the key or model is missing, but mock still loads', () => {
    const dir = tempDir()
    expect(() => loadConfig({ ASK_AI_DATA_DIR: dir, ASK_AI_LLM_PROVIDER: 'gemini', GEMINI_MODEL: 'g' })).toThrow(/GEMINI_API_KEY: not_configured/)
    expect(() => loadConfig({ ASK_AI_DATA_DIR: dir, ASK_AI_LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k' })).toThrow(/OPENAI_MODEL: not_configured/)
    expect(loadConfig({ ASK_AI_DATA_DIR: dir, ASK_AI_LLM_PROVIDER: 'mock' }).ASK_AI_LLM_PROVIDER).toBe('mock')
  })

  it('the factory throws not_configured without a key', () => {
    const c = { ASK_AI_LLM_PROVIDER: 'openai' as const, ANTHROPIC_MODEL: 'm', OPENAI_MODEL: 'o' }
    expect(() => createProvider(c)).toThrow(/OPENAI_API_KEY/)
    expect(() => createProvider({ ...c, ASK_AI_LLM_PROVIDER: 'gemini', GEMINI_MODEL: 'g' })).toThrow(/GEMINI_API_KEY/)
  })

  it('has no built-in rates for gemini and openai, and takes them from env when set', () => {
    const env = { ASK_AI_DATA_DIR: tempDir(), ASK_AI_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'g' }
    expect(pricingFromConfig(loadConfig(env))).toMatchObject({ inputPerMTok: 0, outputPerMTok: 0 })
    const set = loadConfig({ ...env, ASK_AI_PRICE_INPUT_PER_MTOK: '1', ASK_AI_PRICE_OUTPUT_PER_MTOK: '2', ASK_AI_PRICE_SOURCE: 'https://example.com/p' })
    expect(pricingFromConfig(set)).toMatchObject({ inputPerMTok: 1, outputPerMTok: 2, source: 'https://example.com/p' })
  })

  it('parses Retry-After seconds and dates', () => {
    expect(parseRetryAfter('2')).toBe(2000)
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:05 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(5000)
    expect(parseRetryAfter('soon')).toBeUndefined()
    expect(parseRetryAfter(null)).toBeUndefined()
  })
})

describe('gemini structured output with free-form objects', () => {
  const plan = { name: 'plan', jsonSchema: planJsonSchema }
  const reply = JSON.stringify({
    kind: 'plan',
    steps: [{ id: 's1', actionId: 'M01.A03', args: JSON.stringify({ query: 'Sarah Chen', limit: 5 }), dependsOn: [] }],
    known: '{}',
  })

  it('sends free-form objects (step args, known) as JSON strings, since Gemini fills an object with no properties as {}', async () => {
    const { fetch, seen } = fakeFetch(200, wrapGemini(reply))
    await createGeminiProvider({ apiKey: 'key-123456', model: 'm', fetch }).attempt(req('x', { schema: plan }), sig)
    const sent = (seen[0]!.body.generationConfig as { responseJsonSchema: { properties: Record<string, { type: string; items?: { properties: Record<string, { type: string }> } }> } }).responseJsonSchema
    expect(sent.properties.steps!.items!.properties.args!.type).toBe('string')
    expect(sent.properties.known!.type).toBe('string')
    expect(sent.properties.steps!.items!.properties.dependsOn!.type).toBe('array')
    // The shared schema is not changed for other providers.
    expect((planJsonSchema.properties as Record<string, { items: { properties: Record<string, unknown> } }>).steps!.items.properties.args).toEqual({ type: 'object' })
  })

  it('decodes them back, so the planner gets the args object', async () => {
    const { fetch } = fakeFetch(200, wrapGemini(reply))
    const out = await createGeminiProvider({ apiKey: 'key-123456', model: 'm', fetch }).attempt(req('x', { schema: plan }), sig)
    expect(out.output).toEqual({ kind: 'json', value: { kind: 'plan', steps: [{ id: 's1', actionId: 'M01.A03', args: { query: 'Sarah Chen', limit: 5 }, dependsOn: [] }], known: {} } })
  })

  it('adds thinking headroom to the output limit, since Gemini counts thinking tokens against it', async () => {
    const { fetch, seen } = fakeFetch(200, wrapGemini(reply))
    const r = req('x', { schema: plan })
    await createGeminiProvider({ apiKey: 'key-123456', model: 'm', fetch }).attempt(r, sig)
    expect((seen[0]!.body.generationConfig as { maxOutputTokens: number }).maxOutputTokens).toBe(r.maxTokens + GEMINI_THINKING_HEADROOM)
  })

  it('sends OpenAI-compatible requests to OPENAI_BASE_URL when set, and to OpenAI otherwise', async () => {
    const reply = { choices: [{ finish_reason: 'stop', message: { content: '{"kind":"answer","answer":"ok"}' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }
    const base = { ASK_AI_DATA_DIR: tempDir(), ASK_AI_LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'key-123456', OPENAI_MODEL: 'm' }
    expect(loadConfig(base).OPENAI_BASE_URL).toBeUndefined()
    expect(() => loadConfig({ ...base, OPENAI_BASE_URL: 'http://api.x.ai/v1' })).toThrow()
    const cfg = loadConfig({ ...base, OPENAI_BASE_URL: 'https://api.x.ai/v1/' })
    const { fetch, seen } = fakeFetch(200, reply)
    await createOpenAiProvider({ apiKey: 'key-123456', model: 'm', fetch, baseUrl: 'https://api.x.ai/v1' }).attempt(req('x'), sig)
    expect(seen[0]!.url).toBe('https://api.x.ai/v1/chat/completions')
    expect(createProvider(cfg).name).toBe('openai')
  })

  it('sends the thinking level only when one is set', async () => {
    const a = fakeFetch(200, wrapGemini(reply))
    await createGeminiProvider({ apiKey: 'key-123456', model: 'm', fetch: a.fetch }).attempt(req('x', { schema: plan }), sig)
    expect(a.seen[0]!.body.generationConfig).not.toHaveProperty('thinkingConfig')
    const b = fakeFetch(200, wrapGemini(reply))
    await createGeminiProvider({ apiKey: 'key-123456', model: 'm', thinkingLevel: 'low', fetch: b.fetch }).attempt(req('x', { schema: plan }), sig)
    expect(b.seen[0]!.body.generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: 'low' } })
  })

  it('passes GEMINI_THINKING_LEVEL from config to the provider and rejects unknown levels', async () => {
    const dir = tempDir()
    const base = { ASK_AI_DATA_DIR: dir, ASK_AI_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'key-123456', GEMINI_MODEL: 'm' }
    expect(loadConfig({ ...base, GEMINI_THINKING_LEVEL: 'low' }).GEMINI_THINKING_LEVEL).toBe('low')
    expect(loadConfig(base).GEMINI_THINKING_LEVEL).toBeUndefined()
    expect(() => loadConfig({ ...base, GEMINI_THINKING_LEVEL: 'turbo' })).toThrow()
  })

  it('leaves a real object, or a string that is not a JSON object, as the model sent it', () => {
    const s = { type: 'object', properties: { args: { type: 'object' } } }
    expect(decodeFreeObjects(s, { args: { a: 1 } })).toEqual({ args: { a: 1 } })
    expect(decodeFreeObjects(s, { args: 'not json' })).toEqual({ args: 'not json' })
    expect(decodeFreeObjects(s, { args: '[1]' })).toEqual({ args: '[1]' })
    expect(geminiSafeSchema({ type: 'object' })).toEqual({ type: 'object' })
  })
})
