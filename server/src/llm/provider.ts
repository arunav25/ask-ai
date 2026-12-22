import type { Config } from '../config.js'
import { createAnthropicProvider } from './anthropicProvider.js'
import { createGeminiProvider } from './geminiProvider.js'
import { createOpenAiProvider } from './openaiProvider.js'
import { DEFAULT_PRICE_SOURCE } from '../config.js'
import { type Pricing, zeroPricing } from './cost.js'
import { loadMockScript } from '../agent/mockScriptLoader.js'
import { createMockProvider } from './mockProvider.js'
import type { ResilienceConfig } from './resilience.js'
import { createLlmClient } from './resilience.js'
import type { Scheduler } from './scheduler.js'
import type { AttemptSink, LlmClient, LlmProvider } from './types.js'

type ProviderCfg = Pick<Config, 'ASK_AI_LLM_PROVIDER' | 'ANTHROPIC_API_KEY' | 'ANTHROPIC_MODEL'> &
  Partial<Pick<Config, 'GEMINI_API_KEY' | 'GEMINI_MODEL' | 'GEMINI_THINKING_LEVEL' | 'OPENAI_API_KEY' | 'OPENAI_MODEL' | 'OPENAI_BASE_URL'>> & { ASK_AI_MOCK_SCRIPT?: string }

/** Selects by ASK_AI_LLM_PROVIDER. A real provider without a key throws not_configured. */
export function createProvider(cfg: ProviderCfg): LlmProvider {
  if (cfg.ASK_AI_LLM_PROVIDER === 'anthropic') {
    return createAnthropicProvider({ apiKey: cfg.ANTHROPIC_API_KEY ?? '', model: cfg.ANTHROPIC_MODEL })
  }
  if (cfg.ASK_AI_LLM_PROVIDER === 'gemini') {
    return createGeminiProvider({
      apiKey: cfg.GEMINI_API_KEY ?? '',
      model: cfg.GEMINI_MODEL ?? '',
      ...(cfg.GEMINI_THINKING_LEVEL ? { thinkingLevel: cfg.GEMINI_THINKING_LEVEL } : {}),
    })
  }
  if (cfg.ASK_AI_LLM_PROVIDER === 'openai') {
    return createOpenAiProvider({
      apiKey: cfg.OPENAI_API_KEY ?? '',
      model: cfg.OPENAI_MODEL ?? '',
      ...(cfg.OPENAI_BASE_URL ? { baseUrl: cfg.OPENAI_BASE_URL.replace(/\/+$/, '') } : {}),
    })
  }
  return cfg.ASK_AI_MOCK_SCRIPT ? createMockProvider({ script: loadMockScript(cfg.ASK_AI_MOCK_SCRIPT), echoUnmatched: true }) : createMockProvider()
}

export function pricingFromConfig(cfg: Config): Pricing {
  if (cfg.ASK_AI_LLM_PROVIDER === 'mock') return zeroPricing
  // The built-in rates are Anthropic's. Gemini and OpenAI have no defaults: rates come from ASK_AI_PRICE_* only.
  if ((cfg.ASK_AI_LLM_PROVIDER === 'gemini' || cfg.ASK_AI_LLM_PROVIDER === 'openai') && cfg.ASK_AI_PRICE_SOURCE === DEFAULT_PRICE_SOURCE) {
    return { ...zeroPricing, source: 'unset: set ASK_AI_PRICE_* and ASK_AI_PRICE_SOURCE' }
  }
  return {
    currency: 'USD',
    inputPerMTok: cfg.ASK_AI_PRICE_INPUT_PER_MTOK,
    outputPerMTok: cfg.ASK_AI_PRICE_OUTPUT_PER_MTOK,
    cacheReadPerMTok: cfg.ASK_AI_PRICE_CACHE_READ_PER_MTOK,
    cacheWritePerMTok: cfg.ASK_AI_PRICE_CACHE_WRITE_PER_MTOK,
    source: cfg.ASK_AI_PRICE_SOURCE,
    asOf: cfg.ASK_AI_PRICE_AS_OF,
  }
}

export function resilienceFromConfig(cfg: Config): ResilienceConfig {
  return {
    maxRetries: cfg.ASK_AI_LLM_MAX_RETRIES,
    backoffBaseMs: cfg.ASK_AI_LLM_BACKOFF_MS,
    backoffCapMs: cfg.ASK_AI_LLM_BACKOFF_CAP_MS,
    maxRepairs: cfg.ASK_AI_LLM_MAX_REPAIRS,
    totalTimeoutMs: cfg.ASK_AI_LLM_TOTAL_TIMEOUT_MS,
    maxRepairIssueChars: 500,
  }
}

/** Resilient client over the configured (or injected raw) provider. */
export function createLlm(
  cfg: Config,
  deps: { provider?: LlmProvider; scheduler?: Scheduler; sink?: AttemptSink; beforeAttempt?: (signal?: AbortSignal) => Promise<void> } = {},
): LlmClient {
  return createLlmClient({
    provider: deps.provider ?? createProvider(cfg),
    cfg: resilienceFromConfig(cfg),
    pricing: pricingFromConfig(cfg),
    scheduler: deps.scheduler,
    sink: deps.sink,
    beforeAttempt: deps.beforeAttempt,
  })
}
