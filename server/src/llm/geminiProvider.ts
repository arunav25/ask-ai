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

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
/** An object schema with no declared properties: Gemini's structured output fills it as {}. */
const isFreeObject = (s: unknown): boolean => isObj(s) && s.type === 'object' && !isObj(s.properties)
const FREE_OBJECT_AS_STRING = { type: 'string', description: 'A JSON object, encoded as a string.' }

/**
 * Gemini's structured output returns {} for an object with no declared properties, which drops plan
 * step args. Such objects are sent as JSON-encoded strings and decoded again in decodeFreeObjects.
 */
export function geminiSafeSchema(schema: unknown, nested = false): unknown {
  if (nested && isFreeObject(schema)) return FREE_OBJECT_AS_STRING
  if (!isObj(schema)) return schema
  const out: Json = { ...schema }
  if (isObj(schema.properties)) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, geminiSafeSchema(v, true)]))
  if (schema.items !== undefined) out.items = geminiSafeSchema(schema.items, true)
  return out
}

/** Reverses geminiSafeSchema on a parsed value. A string that is not a JSON object is left as it is. */
export function decodeFreeObjects(schema: unknown, value: unknown, nested = false): unknown {
  if (nested && isFreeObject(schema)) {
    if (typeof value !== 'string') return value
    try {
      const v: unknown = JSON.parse(value)
      return isObj(v) ? v : value
    } catch {
      return value
    }
  }
  if (!isObj(schema)) return value
  if (isObj(schema.properties) && isObj(value)) {
    const props = schema.properties
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k in props ? decodeFreeObjects(props[k], v, true) : v]))
  }
  if (schema.items !== undefined && Array.isArray(value)) return value.map((v) => decodeFreeObjects(schema.items, v, true))
  return value
}

// Gemini counts thinking tokens against maxOutputTokens, while req.maxTokens budgets the answer itself.
// Without headroom a thinking model spends the whole budget thinking and the answer is cut off.
export const GEMINI_THINKING_HEADROOM = 8_192

export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high'

function buildBody(req: LlmRequest, thinkingLevel?: GeminiThinkingLevel): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxTokens + GEMINI_THINKING_HEADROOM }
  // Thinking is most of a thinking model's latency and output cost. Unset keeps the model's default.
  if (thinkingLevel) generationConfig.thinkingConfig = { thinkingLevel }
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: flattenSystem(req.system) }] },
    contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig,
  }
  if (req.schema) {
    generationConfig.responseMimeType = 'application/json'
    generationConfig.responseJsonSchema = geminiSafeSchema(req.schema.jsonSchema)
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
    const out = jsonOrText(text)
    return out.kind === 'json' ? { kind: 'json', value: decodeFreeObjects(req.schema.jsonSchema, out.value) } : out
  }
  const call = parts.find((p) => p.functionCall)?.functionCall
  if (call) return { kind: 'tool_call', name: call.name ?? '', input: call.args ?? {}, id: call.id ?? call.name ?? '' }
  return { kind: 'text', text }
}

export function createGeminiProvider(opts: { apiKey: string; model: string; thinkingLevel?: GeminiThinkingLevel; fetch?: FetchLike; baseUrl?: string }): LlmProvider {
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
        buildBody(req, opts.thinkingLevel),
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
