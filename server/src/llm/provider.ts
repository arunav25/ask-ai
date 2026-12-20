import type { Config } from '../config.js'
import { createAnthropicProvider } from './anthropicProvider.js'
import { createMockProvider } from './mockProvider.js'
import type { LlmProvider } from './types.js'

export function createProvider(
  cfg: Pick<Config, 'ASK_AI_LLM_PROVIDER' | 'ANTHROPIC_API_KEY' | 'ANTHROPIC_MODEL'>,
): LlmProvider {
  if (cfg.ASK_AI_LLM_PROVIDER === 'anthropic') {
    return createAnthropicProvider({ apiKey: cfg.ANTHROPIC_API_KEY, model: cfg.ANTHROPIC_MODEL })
  }
  return createMockProvider()
}
