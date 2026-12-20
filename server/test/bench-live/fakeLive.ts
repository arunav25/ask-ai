import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Scenario } from '../../src/eval/schema.js'
import { createGeminiProvider } from '../../src/llm/geminiProvider.js'
import type { FetchLike } from '../../src/llm/httpProvider.js'
import type { Scheduler } from '../../src/llm/scheduler.js'
import type { LlmProvider } from '../../src/llm/types.js'

export type Step = 'ok' | { status: 429; retryAfter?: string; body?: unknown } | { status: 500 } | 'network' | 'hang'

/** Gemini-shaped 429 bodies, written from the documented shapes. */
export const perMinute429 = (delay = '21s'): unknown => ({
  error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay },
    ],
  },
})
export const perDay429 = (delay = '30s'): unknown => ({
  error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay },
    ],
  },
})

export interface FakeLive {
  provider: LlmProvider
  /** Requests that reached the "network". */
  calls(): number
  /** Steps still unused. */
  push(...s: Step[]): void
}

/**
 * A Gemini provider over a fake fetch: real error mapping, no network. It answers each turn with the scenario's own
 * scripted plan, so the real agent, validator and executor still run. Latency is real but small.
 */
export function fakeLive(o: { scenarios: Scenario[]; latencyMs?: number; tokens?: { prompt: number; out: number }; script?: Step[] }): FakeLive {
  const plans = o.scenarios.flatMap((s) => s.turns.map((t) => ({ user: t.user, plan: t.plan })))
  const script = [...(o.script ?? [])]
  let n = 0
  const fetchFn: FetchLike = async (_url, init) => {
    n++
    const step = script.shift() ?? 'ok'
    if (o.latencyMs) await new Promise((r) => setTimeout(r, o.latencyMs))
    const headers = (h: Record<string, string> = {}) => ({ get: (k: string) => h[k.toLowerCase()] ?? null })
    if (step === 'hang') return new Promise(() => {})
    if (step === 'network') throw new TypeError('fetch failed')
    if (typeof step === 'object' && step.status === 500) return { ok: false, status: 500, headers: headers(), json: async () => ({}) }
    if (typeof step === 'object') return { ok: false, status: 429, headers: headers(step.retryAfter ? { 'retry-after': step.retryAfter } : {}), json: async () => step.body ?? {} }
    const body = JSON.parse(init.body) as { contents: Array<{ role: string; parts: Array<{ text: string }> }> }
    const lastUser = [...body.contents].reverse().find((c) => c.role === 'user')!.parts[0]!.text
    const hit = plans.find((p) => lastUser.includes(p.user))
    return {
      ok: true,
      status: 200,
      headers: headers(),
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(hit?.plan ?? { kind: 'unsupported' }) }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: o.tokens?.prompt ?? 1000, candidatesTokenCount: o.tokens?.out ?? 100 },
        modelVersion: 'fake-model',
      }),
    }
  }
  return { provider: createGeminiProvider({ apiKey: 'test-key-123', model: 'fake-model', fetch: fetchFn }), calls: () => n, push: (...s) => void script.push(...s) }
}

/** Sleeping moves a virtual clock and returns at once, so backoff and rate-limit waits cost no real time. */
export function virtualScheduler(): Scheduler & { sleeps: number[]; elapsed(): number } {
  let t = 0
  const sleeps: number[] = []
  return {
    sleeps,
    elapsed: () => t,
    now: () => t,
    random: () => 0.5,
    setTimer: () => () => {},
    async sleep(ms) {
      sleeps.push(ms)
      t += ms
    },
  }
}

export const LIVE_ENV = {
  ASK_AI_BENCH_LIVE_AUTHORIZED: 'yes',
  GEMINI_API_KEY: 'test-key-123',
  GEMINI_MODEL: 'fake-model',
  ASK_AI_PRICE_INPUT_PER_MTOK: '1',
  ASK_AI_PRICE_OUTPUT_PER_MTOK: '2',
  ASK_AI_PRICE_CACHE_READ_PER_MTOK: '0.1',
  ASK_AI_PRICE_CACHE_WRITE_PER_MTOK: '1',
  ASK_AI_PRICE_SOURCE: 'https://example.test/prices',
  ASK_AI_PRICE_AS_OF: '2026-12-01',
} as const

export const tmpRoot = (): string => mkdtempSync(join(tmpdir(), 'askai-live-'))
