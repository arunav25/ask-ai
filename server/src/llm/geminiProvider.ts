import { type FetchLike, flattenSystem, hasSchema, jsonOrText, num, postJson } from './httpProvider.js'
import { type AttemptResult, LlmError, type LlmOutput, type LlmProvider, type LlmRequest, type LlmUsage } from './types.js'

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean; functionCall?: { name?: string; args?: unknown; id?: string } }> }; finishReason?: string }>
  usageMetadata?: Record<string, unknown>
  modelVersion?: string
}

/** promptTokenCount includes cached tokens, so cached tokens are moved to their own bucket. Thinking tokens bill as output. */
export function normalizeGeminiUsage(u: Record<string, unknown> | undefined): LlmUsage {
  const cached = num(u?.cachedContentTokenCount)
  return {
    input: Math.max(0, num(u?.promptTokenCount) - cached),
    output: num(u?.candidatesTokenCount) + num(u?.thoughtsTokenCount),
    cacheRead: cached,
    cacheWrite: 0,
  }
}

function buildBody(req: LlmRequest): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxTokens }
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: flattenSystem(req.system) }] },
    contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig,
  }
  if (req.schema) {
    generationConfig.responseMimeType = 'application/json'
    generationConfig.responseJsonSchema = req.schema.jsonSchema
  } else if (req.tools?.length) {
    body.tools = [
      {
        functionDeclarations: [...req.tools]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.inputSchema })),
      },
    ]
    body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } }
  }
  return body
}

function parseOutput(req: LlmRequest, res: GeminiResponse): LlmOutput {
  const cand = res.candidates?.[0]
  const parts = (cand?.content?.parts ?? []).filter((p) => !p.thought)
  const text = parts.map((p) => p.text ?? '').join('')
  if (hasSchema(req)) {
    if (cand?.finishReason === 'MAX_TOKENS') throw new LlmError('invalid_output', 'model did not return complete structured output', false)
    if (!text) throw new LlmError('invalid_output', 'model did not return structured output', false)
    return jsonOrText(text)
  }
  const call = parts.find((p) => p.functionCall)?.functionCall
  if (call) return { kind: 'tool_call', name: call.name ?? '', input: call.args ?? {}, id: call.id ?? call.name ?? '' }
  return { kind: 'text', text }
}

export function createGeminiProvider(opts: { apiKey: string; model: string; fetch?: FetchLike; baseUrl?: string }): LlmProvider {
  if (!opts.apiKey) throw new LlmError('not_configured', 'GEMINI_API_KEY is not set', false)
  const fetchFn: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init))
  const base = opts.baseUrl ?? BASE_URL
  return {
    name: 'gemini',
    model: opts.model,
    async attempt(req, signal): Promise<AttemptResult> {
      const json = await postJson(
        'Gemini',
        fetchFn,
        `${base}/models/${encodeURIComponent(opts.model)}:generateContent`,
        { 'x-goog-api-key': opts.apiKey },
        buildBody(req),
        signal,
        [opts.apiKey],
      )
      const res = json as GeminiResponse
      const usage = normalizeGeminiUsage(res.usageMetadata)
      try {
        return { output: parseOutput(req, res), usage, model: res.modelVersion ?? opts.model }
      } catch (e) {
        if (e instanceof LlmError) e.info = { ...e.info, usage }
        throw e
      }
    },
  }
}
