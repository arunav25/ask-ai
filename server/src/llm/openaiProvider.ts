import { type FetchLike, flattenSystem, hasSchema, jsonOrText, num, postJson } from './httpProvider.js'
import { type AttemptResult, LlmError, type LlmOutput, type LlmProvider, type LlmRequest, type LlmUsage } from './types.js'

const BASE_URL = 'https://api.openai.com/v1'

interface OpenAiResponse {
  model?: string
  choices?: Array<{
    finish_reason?: string | null
    message?: { content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> }
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
}

/** prompt_tokens includes cached tokens, so cached tokens are moved to their own bucket. */
export function normalizeOpenAiUsage(u: OpenAiResponse['usage']): LlmUsage {
  const cached = num(u?.prompt_tokens_details?.cached_tokens)
  return { input: Math.max(0, num(u?.prompt_tokens) - cached), output: num(u?.completion_tokens), cacheRead: cached, cacheWrite: 0 }
}

function buildBody(req: LlmRequest, model: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    max_completion_tokens: req.maxTokens,
    messages: [{ role: 'system', content: flattenSystem(req.system) }, ...req.messages.map((m) => ({ role: m.role, content: m.content }))],
  }
  if (req.schema) {
    // strict is off: the planner schema is not limited to the strict subset. The validator and repair loop cover drift.
    body.response_format = { type: 'json_schema', json_schema: { name: req.schema.name, schema: req.schema.jsonSchema, strict: false } }
  } else if (req.tools?.length) {
    body.tools = [...req.tools]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }))
    body.tool_choice = 'auto'
  }
  return body
}

function parseOutput(req: LlmRequest, res: OpenAiResponse): LlmOutput {
  const choice = res.choices?.[0]
  const text = choice?.message?.content ?? ''
  if (hasSchema(req)) {
    if (choice?.finish_reason === 'length') throw new LlmError('invalid_output', 'model did not return complete structured output', false)
    if (!text) throw new LlmError('invalid_output', 'model did not return structured output', false)
    return jsonOrText(text)
  }
  const call = choice?.message?.tool_calls?.[0]
  if (call) {
    let input: unknown = {}
    try {
      input = JSON.parse(call.function?.arguments || '{}')
    } catch {
      throw new LlmError('invalid_output', 'tool call arguments were not valid JSON', false)
    }
    return { kind: 'tool_call', name: call.function?.name ?? '', input, id: call.id ?? '' }
  }
  return { kind: 'text', text }
}

export function createOpenAiProvider(opts: { apiKey: string; model: string; fetch?: FetchLike; baseUrl?: string }): LlmProvider {
  if (!opts.apiKey) throw new LlmError('not_configured', 'OPENAI_API_KEY is not set', false)
  const fetchFn: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init))
  const base = opts.baseUrl ?? BASE_URL
  return {
    name: 'openai',
    model: opts.model,
    async attempt(req, signal): Promise<AttemptResult> {
      const json = await postJson('OpenAI', fetchFn, `${base}/chat/completions`, { authorization: `Bearer ${opts.apiKey}` }, buildBody(req, opts.model), signal, [opts.apiKey])
      const res = json as OpenAiResponse
      const usage = normalizeOpenAiUsage(res.usage)
      try {
        return { output: parseOutput(req, res), usage, model: res.model ?? opts.model }
      } catch (e) {
        if (e instanceof LlmError) e.info = { ...e.info, usage }
        throw e
      }
    },
  }
}
