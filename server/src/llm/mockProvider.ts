import { MOCK_TRIGGERS } from './mockTriggers.js'
import { type LlmProvider, type LlmRequest, type LlmResponse, LlmError } from './types.js'

const MODEL = 'mock-1'
const MAX_ECHO = 200

/** Deterministic, offline provider. Output is a pure function of the messages. */
export function createMockProvider(opts: { honorTriggers?: boolean } = {}): LlmProvider {
  const honorTriggers = opts.honorTriggers ?? true
  return {
    name: 'mock',
    async complete(req: LlmRequest): Promise<LlmResponse> {
      const start = performance.now()
      const users = req.messages.filter((m) => m.role === 'user')
      const last = users[users.length - 1]?.content ?? ''
      if (honorTriggers) {
        if (last.includes(MOCK_TRIGGERS.timeout)) throw new LlmError('timeout', 'mock timeout', true)
        if (last.includes(MOCK_TRIGGERS.error)) throw new LlmError('provider_error', 'mock provider error', true)
        if (last.includes(MOCK_TRIGGERS.invalid)) throw new LlmError('invalid_output', 'mock invalid output', false)
      }
      const echo = last.length > MAX_ECHO ? `${last.slice(0, MAX_ECHO)}...` : last
      const text = `Mock reply #${users.length}: you said "${echo}"`
      const inChars = req.messages.reduce((n, m) => n + m.content.length, 0)
      return {
        text,
        model: MODEL,
        usage: {
          calls: 1,
          inputTokens: Math.ceil(inChars / 4),
          outputTokens: Math.ceil(text.length / 4),
          cachedInputTokens: 0,
        },
        latencyMs: Math.round(performance.now() - start),
      }
    },
  }
}
