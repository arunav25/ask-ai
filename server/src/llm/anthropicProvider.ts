import { type LlmProvider, LlmError } from './types.js'

/** Stub behind the adapter interface. Real calls are not implemented in this build. */
export function createAnthropicProvider(opts: { apiKey?: string; model: string }): LlmProvider {
  return {
    name: 'anthropic',
    async complete() {
      if (!opts.apiKey) throw new LlmError('not_configured', 'ANTHROPIC_API_KEY is not set', false)
      throw new LlmError('not_configured', 'real Anthropic calls are not implemented in this build', false)
    },
  }
}
