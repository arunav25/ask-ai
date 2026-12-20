import { describe, expect, it } from 'vitest'
import { type AnthropicClientLike, type AnthropicMessageLike, createAnthropicProvider, mapAnthropicError } from '../../src/llm/anthropicProvider.js'
import { createProvider } from '../../src/llm/provider.js'
import { LlmError } from '../../src/llm/types.js'
import { req } from './fixtures.js'

// Loosely typed view of the request body the adapter sends.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>
const sig = new AbortController().signal
function fake(res: AnthropicMessageLike | Error) {
  const seen: Array<{ body: Body; opts: { signal?: AbortSignal } | undefined }> = []
  const client: AnthropicClientLike = {
    messages: {
      async create(body, opts) {
        seen.push({ body: body as Body, opts })
        if (res instanceof Error) throw res
        return res
      },
    },
  }
  return { client, seen }
}
const text = (t: string): AnthropicMessageLike => ({
  content: [{ type: 'text', text: t }],
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 },
})
const apiError = (status: number, name = 'APIError') => Object.assign(new Error('raw body sk-ant-LEAK'), { status, name })

describe('anthropic provider (fake client)', () => {
  it('sends model, max_tokens, signal and a cache mark on the stable system prefix', async () => {
    const { client, seen } = fake(text('hello'))
    const p = createAnthropicProvider({ apiKey: 'k-123456', model: 'claude-x', client })
    const out = await p.attempt(req('hi', { system: [{ text: 'stable', cache: true }, { text: 'volatile' }], maxTokens: 77 }), sig)
    expect(out.output).toEqual({ kind: 'text', text: 'hello' })
    expect(out.usage).toEqual({ input: 10, output: 5, cacheRead: 100, cacheWrite: 0 })
    const { body, opts } = seen[0]!
    expect(body).toMatchObject({ model: 'claude-x', max_tokens: 77, temperature: 0, messages: [{ role: 'user', content: 'hi' }] })
    expect(body.system[0]).toMatchObject({ text: 'stable', cache_control: { type: 'ephemeral' } })
    expect(body.system[1]).not.toHaveProperty('cache_control')
    expect(opts?.signal).toBe(sig)
  })

  it('marks a plain string system prompt as cacheable', async () => {
    const { client, seen } = fake(text('x'))
    await createAnthropicProvider({ apiKey: 'k-123456', model: 'm', client }).attempt(req(), sig)
    expect(seen[0]!.body.system[0].cache_control).toEqual({ type: 'ephemeral' })
  })

  it('sorts tools, marks the last one for caching and returns a tool call', async () => {
    const { client, seen } = fake({ content: [{ type: 'tool_use', id: 't1', name: 'a_tool', input: { x: 1 } }], usage: { input_tokens: 1, output_tokens: 1 } })
    const tools = [
      { name: 'z_tool', description: 'z', inputSchema: { type: 'object' } },
      { name: 'a_tool', description: 'a', inputSchema: { type: 'object' } },
    ]
    const out = await createAnthropicProvider({ apiKey: 'k-123456', model: 'm', client }).attempt(req('x', { tools }), sig)
    expect(out.output).toEqual({ kind: 'tool_call', name: 'a_tool', input: { x: 1 }, id: 't1' })
    const sent = seen[0]!.body
    expect(sent.tools.map((t: { name: string }) => t.name)).toEqual(['a_tool', 'z_tool'])
    expect(sent.tools[0]).not.toHaveProperty('cache_control')
    expect(sent.tools[1].cache_control).toEqual({ type: 'ephemeral' })
    expect(sent.tool_choice).toEqual({ type: 'auto' })
  })

  it('forces a tool for a schema and returns json; truncated output is invalid', async () => {
    const schema = { name: 'answer', jsonSchema: { type: 'object' } }
    const ok = fake({ content: [{ type: 'tool_use', id: 't', name: 'answer', input: { v: 1 } }], stop_reason: 'tool_use' })
    const out = await createAnthropicProvider({ apiKey: 'k-123456', model: 'm', client: ok.client }).attempt(req('x', { schema }), sig)
    expect(out.output).toEqual({ kind: 'json', value: { v: 1 } })
    expect(ok.seen[0]!.body.tool_choice).toEqual({ type: 'tool', name: 'answer' })
    const cut = fake({ content: [{ type: 'tool_use', id: 't', name: 'answer', input: {} }], stop_reason: 'max_tokens', usage: { input_tokens: 3, output_tokens: 9 } })
    await expect(createAnthropicProvider({ apiKey: 'k-123456', model: 'm', client: cut.client }).attempt(req('x', { schema }), sig)).rejects.toMatchObject({
      code: 'invalid_output',
      info: { usage: { input: 3, output: 9 } },
    })
  })

  it.each([
    [429, 'rate_limited', true],
    [500, 'provider_error', true],
    [529, 'provider_error', true],
    [400, 'validation', false],
    [404, 'validation', false],
    [401, 'permission', false],
    [403, 'permission', false],
  ])('maps HTTP %i to %s (transient=%s) without leaking the raw message', async (status, code, transient) => {
    const { client } = fake(apiError(status))
    const e = await createAnthropicProvider({ apiKey: 'k-123456', model: 'm', client }).attempt(req(), sig).catch((x) => x)
    expect(e).toBeInstanceOf(LlmError)
    expect(e).toMatchObject({ code, transient, info: { status } })
    expect(e.message).not.toMatch(/LEAK|sk-ant/)
  })

  it('maps connection errors to transient and unknown errors to non-transient', () => {
    expect(mapAnthropicError(Object.assign(new Error('x'), { name: 'APIConnectionError' }))).toMatchObject({ transient: true })
    expect(mapAnthropicError(new TypeError('bug'))).toMatchObject({ transient: false })
  })

  it('fails clearly without a key and the factory selects by config', () => {
    expect(() => createProvider({ ASK_AI_LLM_PROVIDER: 'anthropic', ANTHROPIC_MODEL: 'm' })).toThrow(/ANTHROPIC_API_KEY/)
    expect(createProvider({ ASK_AI_LLM_PROVIDER: 'mock', ANTHROPIC_MODEL: 'm' }).name).toBe('mock')
    expect(createProvider({ ASK_AI_LLM_PROVIDER: 'anthropic', ANTHROPIC_MODEL: 'm', ANTHROPIC_API_KEY: 'k-123456' }).name).toBe('anthropic')
  })
})
