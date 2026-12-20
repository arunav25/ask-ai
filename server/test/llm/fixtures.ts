import type { LlmRequest } from '../../src/llm/types.js'

export const req = (content = 'hi there', over: Partial<LlmRequest> = {}): LlmRequest => ({
  system: 'sys',
  messages: [{ role: 'user', content }],
  maxTokens: 100,
  timeoutMs: 1000,
  ...over,
})
