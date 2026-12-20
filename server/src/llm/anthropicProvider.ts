import Anthropic from '@anthropic-ai/sdk'
import { redactSecrets } from './redact.js'
import {
  type AttemptResult,
  LlmError,
  type LlmOutput,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
} from './types.js'

export interface AnthropicMessageLike {
  content: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>
  stop_reason?: string | null
  model?: string
  usage?: AnthropicUsageLike
}
export interface AnthropicUsageLike {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}
/** The slice of the SDK client the adapter needs. Tests pass a fake. */
export interface AnthropicClientLike {
  messages: { create(body: never, opts?: { signal?: AbortSignal }): Promise<AnthropicMessageLike> }
}

/**
 * Anthropic reports input_tokens WITHOUT cache tokens. Total input is
 * input_tokens + cache_read_input_tokens + cache_creation_input_tokens (SDK doc on Usage).
 * The buckets are therefore already disjoint and are copied as they are.
 */
export function normalizeAnthropicUsage(u: AnthropicUsageLike | undefined): LlmUsage {
  return {
    input: u?.input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    cacheRead: u?.cache_read_input_tokens ?? 0,
    cacheWrite: u?.cache_creation_input_tokens ?? 0,
  }
}

/** Builds the message from a fixed vocabulary. Never from the SDK message or the response body. */
export function mapAnthropicError(e: unknown, secrets: string[] = []): LlmError {
  if (e instanceof LlmError) return e
  const err = e as { status?: unknown; name?: unknown } | null
  const status = typeof err?.status === 'number' ? err.status : undefined
  const info = status === undefined ? {} : { status }
  if (status === 429) return new LlmError('rate_limited', 'Anthropic rate limit (429)', true, info)
  if (status !== undefined && status >= 500) return new LlmError('provider_error', `Anthropic server error (${status})`, true, info)
  if (status === 401 || status === 403) return new LlmError('permission', `Anthropic rejected the credentials (${status})`, false, info)
  if (status !== undefined) return new LlmError('validation', `Anthropic rejected the request (${status})`, false, info)
  const name = redactSecrets(String(err?.name ?? ''), secrets)
  if (/Connection|Timeout|Abort|Fetch/i.test(name)) return new LlmError('provider_error', 'Anthropic connection error', true)
  return new LlmError('provider_error', 'Anthropic call failed', false)
}

function buildBody(req: LlmRequest, model: string): Record<string, unknown> {
  const blocks = typeof req.system === 'string' ? [{ text: req.system, cache: true }] : req.system
  const lastCache = blocks.map((b) => b.cache).lastIndexOf(true)
  const system = blocks.map((b, i) => ({
    type: 'text',
    text: b.text,
    ...(i === lastCache ? { cache_control: { type: 'ephemeral' } } : {}),
  }))
  const body: Record<string, unknown> = {
    model,
    max_tokens: req.maxTokens,
    temperature: 0,
    system,
    messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
  }
  if (req.schema) {
    body.tools = [{ name: req.schema.name, description: 'Return the answer in this structure.', input_schema: req.schema.jsonSchema }]
    body.tool_choice = { type: 'tool', name: req.schema.name }
  } else if (req.tools?.length) {
    // Sorted so the cached prefix is byte-stable between requests.
    const tools = [...req.tools]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))
    tools[tools.length - 1] = { ...tools[tools.length - 1]!, cache_control: { type: 'ephemeral' } } as (typeof tools)[number]
    body.tools = tools
    body.tool_choice = { type: 'auto' }
  }
  return body
}

function parseOutput(req: LlmRequest, msg: AnthropicMessageLike): LlmOutput {
  const tool = msg.content.find((b) => b.type === 'tool_use')
  if (req.schema) {
    if (!tool || msg.stop_reason === 'max_tokens') throw new LlmError('invalid_output', 'model did not return complete structured output', false)
    return { kind: 'json', value: tool.input }
  }
  if (tool) return { kind: 'tool_call', name: tool.name ?? '', input: tool.input, id: tool.id ?? '' }
  return { kind: 'text', text: msg.content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('') }
}

export function createAnthropicProvider(opts: {
  apiKey: string
  model: string
  client?: AnthropicClientLike
}): LlmProvider {
  if (!opts.apiKey) throw new LlmError('not_configured', 'ANTHROPIC_API_KEY is not set', false)
  // maxRetries: 0 makes the resilience wrapper the only retry authority.
  const client: AnthropicClientLike =
    opts.client ?? (new Anthropic({ apiKey: opts.apiKey, maxRetries: 0 }) as unknown as AnthropicClientLike)
  const secrets = [opts.apiKey]
  return {
    name: 'anthropic',
    model: opts.model,
    async attempt(req, signal): Promise<AttemptResult> {
      let msg: AnthropicMessageLike
      try {
        msg = await client.messages.create(buildBody(req, opts.model) as never, { signal })
      } catch (e) {
        throw mapAnthropicError(e, secrets)
      }
      const usage = normalizeAnthropicUsage(msg.usage)
      try {
        return { output: parseOutput(req, msg), usage, model: msg.model ?? opts.model }
      } catch (e) {
        if (e instanceof LlmError) e.info = { ...e.info, usage }
        throw e
      }
    },
  }
}
