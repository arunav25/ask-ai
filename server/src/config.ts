import { z } from 'zod'
import { DataDirError, assertWritableDataDir } from './storage/dataDir.js'

const nonEmpty = (name: string) => z.string().min(1, `${name} must not be empty`)

export const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: nonEmpty('HOST').default('0.0.0.0'),
    ASK_AI_LLM_PROVIDER: z.enum(['mock', 'anthropic']).default('mock'),
    ASK_AI_DATA_DIR: nonEmpty('ASK_AI_DATA_DIR').default('./data'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    ASK_AI_LLM_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(15_000),
    ASK_AI_MAX_MESSAGE_CHARS: z.coerce.number().int().min(1).max(20_000).default(4_000),
    ASK_AI_HISTORY_LIMIT: z.coerce.number().int().min(1).max(100).default(20),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_MODEL: nonEmpty('ANTHROPIC_MODEL').default('claude-sonnet-5-5'),
  })
  .superRefine((v, ctx) => {
    if (v.ASK_AI_LLM_PROVIDER === 'anthropic' && !v.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'required when ASK_AI_LLM_PROVIDER=anthropic',
      })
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
