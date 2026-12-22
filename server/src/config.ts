import { z } from 'zod'
import { DataDirError, assertWritableDataDir } from './storage/dataDir.js'

const price = (def: number) => z.coerce.number().finite().min(0).default(def)
const nonEmpty = (name: string) => z.string().min(1, `${name} must not be empty`)

/** Strict boolean. z.coerce.boolean would turn "false" into true. */
const flag = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')

/** Source of the built-in (Anthropic) default rates. */
export const DEFAULT_PRICE_SOURCE = 'https://docs.claude.com/en/docs/about-claude/pricing'

export const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: nonEmpty('HOST').default('0.0.0.0'),
    ASK_AI_LLM_PROVIDER: z.enum(['mock', 'anthropic', 'gemini', 'openai']).default('mock'),
    ASK_AI_DATA_DIR: nonEmpty('ASK_AI_DATA_DIR').default('./data'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    ASK_AI_LLM_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(15_000),
    ASK_AI_MAX_MESSAGE_CHARS: z.coerce.number().int().min(1).max(20_000).default(4_000),
    ASK_AI_HISTORY_LIMIT: z.coerce.number().int().min(1).max(100).default(20),
    ASK_AI_RETRIEVAL_BUDGET: z.coerce.number().int().min(1).max(40).default(12),
    ASK_AI_AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(8),
    ASK_AI_BULK_THRESHOLD: z.coerce.number().int().min(1).max(50).default(5),
    ASK_AI_CONFIRMATION_TTL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(900_000),
    ASK_AI_MAX_CONFIRM_TARGETS: z.coerce.number().int().min(1).max(200).default(50),
    // Start the server clock at this instant (then run with real time), so a live demo matches the dated seed data. Unset: real time.
    ASK_AI_CLOCK_ANCHOR: z.iso.datetime({ offset: true }).optional(),
    // Improved path. Every flag is off unless set. See docs/AGENT.md.
    ASK_AI_IMPROVED: flag.optional(),
    ASK_AI_OPT_CONTEXT_RETRIEVAL: flag.optional(),
    ASK_AI_OPT_SELECTIVE_SCHEMAS: flag.optional(),
    ASK_AI_OPT_BOUNDED_WIDENING: flag.optional(),
    ASK_AI_OPT_CONCURRENT_READS: flag.optional(),
    ASK_AI_OPT_CACHE: flag.optional(),
    ASK_AI_OPT_DATA_CACHE: flag.optional(),
    ASK_AI_READ_CONCURRENCY: z.coerce.number().int().min(1).max(8).optional(),
    ASK_AI_FULL_SCHEMA_K: z.coerce.number().int().min(1).max(40).optional(),
    ASK_AI_WIDEN_ROUNDS: z.coerce.number().int().min(0).max(2).optional(),
    ASK_AI_CACHE_TTL_MS: z.coerce.number().int().min(0).max(3_600_000).optional(),
    ASK_AI_CACHE_MAX_ENTRIES: z.coerce.number().int().min(1).max(10_000).optional(),
    ASK_AI_SSE_HEARTBEAT_MS: z.coerce.number().int().min(10).max(120_000).default(15_000),
    ASK_AI_TURN_BUFFER_MAX: z.coerce.number().int().min(10).max(2_000).default(200),
    ASK_AI_TURN_TTL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(600_000),
    ASK_AI_MAX_STREAMS_PER_ACTOR: z.coerce.number().int().min(1).max(50).default(4),
    /** Test and e2e only. A JSON fixture list for the mock provider. Refused in production. */
    ASK_AI_MOCK_SCRIPT: z.string().min(1).optional(),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_MODEL: nonEmpty('ANTHROPIC_MODEL').default('claude-sonnet-5-5'),
    GEMINI_API_KEY: z.string().min(1).optional(),
    GEMINI_MODEL: nonEmpty('GEMINI_MODEL').optional(),
    /** Gemini thinking level. Unset leaves the model's default. Not every model accepts every level. */
    GEMINI_THINKING_LEVEL: z.enum(['minimal', 'low', 'medium', 'high']).optional(),
    OPENAI_API_KEY: z.string().min(1).optional(),
    OPENAI_MODEL: nonEmpty('OPENAI_MODEL').optional(),
    /** An OpenAI-compatible endpoint (for example https://api.x.ai/v1). Unset uses https://api.openai.com/v1. */
    OPENAI_BASE_URL: z.url({ protocol: /^https$/ }).optional(),
    ASK_AI_LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
    ASK_AI_LLM_BACKOFF_MS: z.coerce.number().int().min(0).max(5_000).default(250),
    ASK_AI_LLM_BACKOFF_CAP_MS: z.coerce.number().int().min(0).max(30_000).default(2_000),
    /** Handler recovery. Per attempt timeout, attempts per step, backoff and the extra attempts one run may use. */
    ASK_AI_ACTION_TIMEOUT_MS: z.coerce.number().int().min(50).max(60_000).default(5_000),
    ASK_AI_ACTION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(3),
    ASK_AI_RETRY_BACKOFF_MS: z.coerce.number().int().min(0).max(5_000).default(200),
    ASK_AI_RETRY_BACKOFF_CAP_MS: z.coerce.number().int().min(0).max(30_000).default(2_000),
    ASK_AI_RUN_MAX_RETRIES: z.coerce.number().int().min(0).max(200).default(20),
    ASK_AI_LLM_MAX_REPAIRS: z.coerce.number().int().min(0).max(3).default(1),
    ASK_AI_LLM_MAX_TOKENS: z.coerce.number().int().min(1).max(8_192).default(1_024),
    ASK_AI_LLM_TOTAL_TIMEOUT_MS: z.coerce.number().int().min(100).max(300_000).default(20_000),
    // Prices in USD per million tokens. Defaults are Anthropic's. Gemini and OpenAI need explicit rates. See docs/LLM.md.
    ASK_AI_PRICE_INPUT_PER_MTOK: price(3),
    ASK_AI_PRICE_OUTPUT_PER_MTOK: price(15),
    ASK_AI_PRICE_CACHE_READ_PER_MTOK: price(0.3),
    ASK_AI_PRICE_CACHE_WRITE_PER_MTOK: price(3.75),
    ASK_AI_PRICE_SOURCE: z.string().regex(/^https:\/\/\S+$/, 'must be an https URL').default(DEFAULT_PRICE_SOURCE),
    ASK_AI_PRICE_AS_OF: z.string().regex(/^(\d{4}-\d{2}-\d{2})$/, 'must be YYYY-MM-DD').default('2026-12-20'),
  })
  .superRefine((v, ctx) => {
    if (v.ASK_AI_LLM_TOTAL_TIMEOUT_MS < v.ASK_AI_LLM_TIMEOUT_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['ASK_AI_LLM_TOTAL_TIMEOUT_MS'],
        message: 'must be >= ASK_AI_LLM_TIMEOUT_MS',
      })
    }
    if (v.ASK_AI_LLM_PROVIDER === 'anthropic' && !v.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'required when ASK_AI_LLM_PROVIDER=anthropic',
      })
    }
    for (const [provider, key, model] of [
      ['gemini', 'GEMINI_API_KEY', 'GEMINI_MODEL'],
      ['openai', 'OPENAI_API_KEY', 'OPENAI_MODEL'],
    ] as const) {
      if (v.ASK_AI_LLM_PROVIDER !== provider) continue
      if (!v[key]) ctx.addIssue({ code: 'custom', path: [key], message: `not_configured: required when ASK_AI_LLM_PROVIDER=${provider}` })
      if (!v[model]) ctx.addIssue({ code: 'custom', path: [model], message: `not_configured: required when ASK_AI_LLM_PROVIDER=${provider}` })
    }
  })

type Parsed = z.infer<typeof envSchema>
export type Config = Omit<Parsed, 'ASK_AI_DATA_DIR'> & { dataDir: string }

export class ConfigError extends Error {
  constructor(public issues: Array<{ variable: string; message: string }>) {
    super(formatIssues(issues))
    this.name = 'ConfigError'
  }
}

function formatIssues(issues: Array<{ variable: string; message: string }>): string {
  return issues.map((i) => `${i.variable}: ${i.message}`).join('; ')
}

export function formatConfigError(e: ConfigError): string {
  return `ask-ai: invalid configuration\n${e.issues.map((i) => `  - ${i.variable}: ${i.message}`).join('\n')}`
}

/** Validates env. Empty strings count as invalid, not as unset. Throws ConfigError. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const keys = Object.keys(envSchema.shape)
  const input: Record<string, string> = {}
  for (const k of keys) {
    const v = env[k]
    if (v !== undefined) input[k] = v
  }
  const parsed = envSchema.safeParse(input)
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => ({
        variable: String(i.path[0] ?? 'config'),
        message: i.message,
      })),
    )
  }
  const { ASK_AI_DATA_DIR, ...rest } = parsed.data
  let dataDir: string
  try {
    dataDir = assertWritableDataDir(ASK_AI_DATA_DIR)
  } catch (e) {
    if (e instanceof DataDirError) throw new ConfigError([{ variable: 'ASK_AI_DATA_DIR', message: e.message }])
    throw e
  }
  return { ...rest, dataDir }
}
