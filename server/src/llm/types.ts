export interface LlmMessage {
  role: 'user' | 'assistant'
  content: string
}
/** cache=true marks the end of the stable prefix for provider prompt caching. */
export interface LlmSystemBlock {
  text: string
  cache?: boolean
}
export interface LlmToolDef {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}
export interface LlmSchemaSpec {
  name: string
  jsonSchema: Record<string, unknown>
}
/** Codes only. Never echo model output or user values. */
export interface LlmValidationIssue {
  code: string
  path?: string
}

export type LlmOutput =
  | { kind: 'text'; text: string }
  | { kind: 'json'; value: unknown }
  | { kind: 'tool_call'; name: string; input: unknown; id: string }

export interface LlmRequest {
  system: string | LlmSystemBlock[]
  messages: LlmMessage[]
  /** tools and schema are mutually exclusive. Neither means plain text. */
  tools?: LlmToolDef[]
  schema?: LlmSchemaSpec
  maxTokens: number
  /** Per attempt. */
  timeoutMs: number
  signal?: AbortSignal
  /** Groups the calls of one user request in the ledger. */
  requestId?: string
  /** Short label such as 'chat' or 'plan'. No user content. */
  purpose?: string
  /** Caller-supplied validation. Returns null or an empty list when valid. */
  validate?: (output: LlmOutput) => LlmValidationIssue[] | null
  /** Called before a repair call. Returns replacement system blocks, or undefined to keep the same prompt. Does not add calls. */
  onRepair?: (issues: LlmValidationIssue[]) => LlmSystemBlock[] | undefined
}

/** Disjoint buckets: input excludes cacheRead and cacheWrite. */
export interface LlmUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}
export interface LlmResponse {
  output: LlmOutput
  /** Summed over every attempt of this complete() call. */
  usage: LlmUsage
  /** Provider calls including retries and repairs. */
  calls: number
  latencyMs: number
  model: string
  costUsd: number
}

export type LlmErrorCode =
  | 'timeout'
  | 'provider_error'
  | 'rate_limited'
  | 'invalid_output'
  | 'validation'
  | 'permission'
  | 'not_configured'
  | 'aborted'
export type CapHit = 'max_retries' | 'max_repairs' | 'total_time'

/** Parsed from a 429 body and headers. Fields only, never the body. */
export interface QuotaInfo {
  kind: 'per_minute' | 'per_day' | 'unknown'
  retryDelayMs?: number
}

export interface LlmErrorInfo {
  status?: number
  quota?: QuotaInfo
  /** Server hint from Retry-After. The retry waits at least this long. */
  retryAfterMs?: number
  attempts?: number
  issues?: LlmValidationIssue[]
  capHit?: CapHit
  usage?: LlmUsage
  calls?: number
  costUsd?: number
}

export class LlmError extends Error {
  constructor(
    public code: LlmErrorCode,
    message: string,
    public transient: boolean,
    public info: LlmErrorInfo = {},
  ) {
    super(message)
    this.name = 'LlmError'
  }
}

export interface AttemptResult {
  output: LlmOutput
  usage: LlmUsage
  model: string
}
/** One raw attempt. No retries. Throws LlmError with transient set. */
export interface LlmProvider {
  readonly name: string
  readonly model: string
  attempt(req: LlmRequest, signal: AbortSignal): Promise<AttemptResult>
}

export interface AttemptRecord {
  requestId: string
  attempt: number
  kind: 'first' | 'retry' | 'repair'
  provider: string
  model: string
  purpose?: string
  usage: LlmUsage
  costMicros: number
  latencyMs: number
  outcome: 'ok' | 'error'
  errorCode?: LlmErrorCode
  httpStatus?: number
  capHit?: CapHit
  pricing: import('./cost.js').Pricing
}
export interface AttemptSink {
  onAttempt(r: AttemptRecord): void
}
export interface LlmCallContext {
  budget?: import('./resilience.js').RequestBudget
  sink?: AttemptSink
}
/** Resilient entry point used by services. */
export interface LlmClient {
  readonly providerName: string
  readonly model: string
  readonly pricing: import('./cost.js').Pricing
  complete(req: LlmRequest, ctx?: LlmCallContext): Promise<LlmResponse>
}
