import { readFileSync, statSync } from 'node:fs'
import { z } from 'zod'
import type { MockFixture } from '../llm/mockScript.js'
import { LlmError, type LlmRequest } from '../llm/types.js'

const MAX_BYTES = 256 * 1024

const fixtureSchema = z
  .object({
    match: z
      .object({
        purpose: z.string().optional(),
        lastUserIncludes: z.string().optional(),
        lastUserNotIncludes: z.string().optional(),
      })
      .strict()
      .default({}),
    repeat: z.boolean().default(false),
    usage: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() }).partial().optional(),
    plan: z.unknown().optional(),
    text: z.string().optional(),
    /** A provider failure instead of an answer. Not consumed twice unless `repeat` is set. */
    error: z.object({ code: z.enum(['provider_error', 'rate_limited', 'timeout']), retryable: z.boolean().default(false) }).strict().optional(),
  })
  .strict()
  .refine((f) => [f.plan, f.text, f.error].filter((x) => x !== undefined).length === 1, 'exactly one of plan, text or error')

const lastUser = (req: LlmRequest): string => {
  const real = req.messages.filter((m) => m.role === 'user' && !m.content.startsWith('Previous answer failed validation'))
  return real[real.length - 1]?.content ?? ''
}

/**
 * Loads a JSON list of fixtures for the mock provider (tests and e2e only).
 * It holds data and generic matching only. It has no knowledge of any request.
 */
export function loadMockScript(path: string): MockFixture[] {
  if (process.env.NODE_ENV === 'production') throw new Error('ASK_AI_MOCK_SCRIPT is not allowed in production')
  const st = statSync(path)
  if (!st.isFile() || st.size > MAX_BYTES) throw new Error('ASK_AI_MOCK_SCRIPT must be a JSON file of at most 256 KiB')
  const list = z.array(fixtureSchema).parse(JSON.parse(readFileSync(path, 'utf8')))
  return list.map((f): MockFixture => {
    const when = (req: LlmRequest): boolean => {
      const m = f.match
      const last = lastUser(req)
      if (m.purpose !== undefined && req.purpose !== m.purpose) return false
      if (m.lastUserIncludes !== undefined && !last.includes(m.lastUserIncludes)) return false
      if (m.lastUserNotIncludes !== undefined && last.includes(m.lastUserNotIncludes)) return false
      return true
    }
    if (f.error) return { when, error: new LlmError(f.error.code, 'mock fixture failure', f.error.retryable) }
    return {
      when,
      repeat: f.repeat,
      usage: f.usage,
      output: f.plan !== undefined ? { kind: 'json', value: f.plan } : { kind: 'text', text: f.text as string },
    }
  })
}
