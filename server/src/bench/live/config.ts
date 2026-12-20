import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigError, loadConfig } from '../../config.js'
import type { Pricing } from '../../llm/cost.js'
import { createProvider, pricingFromConfig } from '../../llm/provider.js'
import type { LlmProvider } from '../../llm/types.js'
import { UsageError } from '../../eval/args.js'
import type { LiveProviderName } from '../gate.js'

export interface LiveConfig {
  /** Config env for each scenario app. Holds the provider, its key and model, pricing and limits. Never written to disk. */
  env: Record<string, string>
  provider: LlmProvider
  model: string
  pricing: Pricing
}

const PASS = /^(ASK_AI_PRICE_|ASK_AI_LLM_|GEMINI_|OPENAI_|ANTHROPIC_)/

/**
 * Reads the provider settings after the gate has passed. Refuses a missing key or model (by variable name only)
 * and unset pricing: cost and budget would mean nothing. The provider is built here, never at module load.
 */
export function buildLiveConfig(provider: LiveProviderName, env: NodeJS.ProcessEnv, injected?: LlmProvider): LiveConfig {
  const live: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (PASS.test(k) && k !== 'ASK_AI_LLM_PROVIDER' && v !== undefined) live[k] = v
  live.ASK_AI_LLM_PROVIDER = provider
  live.LOG_LEVEL = 'silent'
  // Real backoff, and a request deadline long enough for a legitimate 429 retry delay.
  live.ASK_AI_LLM_BACKOFF_MS ??= '250'
  live.ASK_AI_LLM_BACKOFF_CAP_MS ??= '2000'
  live.ASK_AI_LLM_TIMEOUT_MS ??= '30000'
  live.ASK_AI_LLM_TOTAL_TIMEOUT_MS ??= '300000'
  const probe = mkdtempSync(join(tmpdir(), 'askai-live-cfg-'))
  try {
    const config = loadConfig({ ...live, ASK_AI_DATA_DIR: probe })
    const pricing = pricingFromConfig(config)
    if (pricing.source.startsWith('unset:')) throw new UsageError(`pricing for ${provider} is not set: ${pricing.source}. Cost and budget need the list rates.`)
    const p = injected ?? createProvider(config)
    return { env: live, provider: p, model: p.model, pricing }
  } catch (e) {
    if (e instanceof ConfigError) throw new UsageError(`invalid configuration: ${e.issues.map((i) => `${i.variable}: ${i.message}`).join('; ')}`)
    throw e
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
}
