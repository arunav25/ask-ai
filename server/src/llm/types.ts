export interface LlmMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}
export interface LlmRequest {
  messages: LlmMessage[]
  /** JSON schema for structured output. Unused in this build, kept in the interface. */
  responseSchema?: unknown
  timeoutMs?: number
  signal?: AbortSignal
}
export interface LlmUsage {
  calls: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
}
export interface LlmResponse {
  text: string
  structured?: unknown
  usage: LlmUsage
  latencyMs: number
  model: string
}
export type LlmErrorCode = 'timeout' | 'provider_error' | 'invalid_output' | 'not_configured'

export class LlmError extends Error {
  constructor(
    public code: LlmErrorCode,
    message: string,
    public retryable: boolean,
  ) {
    super(message)
    this.name = 'LlmError'
  }
}
export interface LlmProvider {
  readonly name: string
  complete(req: LlmRequest): Promise<LlmResponse>
}
