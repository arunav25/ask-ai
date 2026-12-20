import { LlmError, type LlmOutput, type LlmRequest, type LlmUsage } from './types.js'

export type MockFixture =
  | { when?: (req: LlmRequest) => boolean; output: LlmOutput | ((req: LlmRequest) => LlmOutput); usage?: Partial<LlmUsage>; latencyMs?: number; /** Not consumed when matched. */ repeat?: boolean }
  | { when?: (req: LlmRequest) => boolean; error: LlmError; latencyMs?: number }
  | { when?: (req: LlmRequest) => boolean; hang: true }

export const reply = (text: string, usage?: Partial<LlmUsage>): MockFixture => ({ output: { kind: 'text', text }, usage })
export const json = (value: unknown, usage?: Partial<LlmUsage>): MockFixture => ({ output: { kind: 'json', value }, usage })
export const toolCall = (name: string, input: unknown, usage?: Partial<LlmUsage>, id = 'tool-1'): MockFixture => ({
  output: { kind: 'tool_call', name, input, id },
  usage,
})
export const fail = (error: LlmError): MockFixture => ({ error })
export const transientError = (status = 503): MockFixture => ({
  error: new LlmError(status === 429 ? 'rate_limited' : 'provider_error', `mock upstream ${status}`, true, { status }),
})
export const hang = (): MockFixture => ({ hang: true })
