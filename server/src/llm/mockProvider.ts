import type { MockFixture } from './mockScript.js'
import { MOCK_TRIGGERS } from './mockTriggers.js'
import { type Scheduler, realScheduler } from './scheduler.js'
import { type AttemptResult, LlmError, type LlmProvider, type LlmRequest, type LlmUsage } from './types.js'

const MODEL = 'mock-1'
const MAX_ECHO = 200

export interface MockProvider extends LlmProvider {
  readonly calls: ReadonlyArray<LlmRequest>
  remaining(): number
}

const systemText = (r: LlmRequest) => (typeof r.system === 'string' ? r.system : r.system.map((b) => b.text).join('\n'))
const never = () => new Promise<never>(() => {})

/**
 * Deterministic offline provider. With a script, fixtures are consumed in order (or by predicate).
 * Without one it echoes the last user message. Usage derives from character counts.
 */
export function createMockProvider(
  opts: { script?: MockFixture[]; honorTriggers?: boolean; scheduler?: Scheduler; /** A request no fixture matches is echoed instead of failing. */ echoUnmatched?: boolean } = {},
): MockProvider {
  const honorTriggers = opts.honorTriggers ?? true
  const sched = opts.scheduler ?? realScheduler
  const script = opts.script ? [...opts.script] : undefined
  const calls: LlmRequest[] = []

  const usageFor = (req: LlmRequest, outChars: number, over?: Partial<LlmUsage>): LlmUsage => ({
    input: Math.ceil((systemText(req).length + req.messages.reduce((n, m) => n + m.content.length, 0)) / 4),
    output: Math.ceil(outChars / 4),
    cacheRead: 0,
    cacheWrite: 0,
    ...over,
  })
  const size = (o: AttemptResult['output']) =>
    o.kind === 'text' ? o.text.length : JSON.stringify(o.kind === 'json' ? o.value : o.input).length

  return {
    name: 'mock',
    model: MODEL,
    calls,
    remaining: () => script?.length ?? 0,
    async attempt(req, signal): Promise<AttemptResult> {
      calls.push(req)
      const matched = script ? script.findIndex((f) => !f.when || f.when(req)) : -1
      if (script && (matched >= 0 || !opts.echoUnmatched)) {
        const i = matched
        if (i < 0) throw new LlmError('provider_error', 'mock script exhausted', false)
        const f = script[i] as MockFixture
        if (!('repeat' in f && f.repeat)) script.splice(i, 1)
        if ('hang' in f) return never()
        if ('latencyMs' in f && f.latencyMs) await sched.sleep(f.latencyMs, signal)
        if ('error' in f) throw f.error
        const output = typeof f.output === 'function' ? f.output(req) : f.output
        return { output, usage: usageFor(req, size(output), f.usage), model: MODEL }
      }
      const users = req.messages.filter((m) => m.role === 'user')
      // Repair prompts are added by the resilience layer. Triggers and echo read the real user message.
      const real = users.filter((m) => !m.content.startsWith('Previous answer failed validation'))
      const last = real[real.length - 1]?.content ?? ''
      if (honorTriggers) {
        if (last.includes(MOCK_TRIGGERS.timeout)) return never()
        if (last.includes(MOCK_TRIGGERS.error)) throw new LlmError('provider_error', 'mock upstream 503', true, { status: 503 })
        if (last.includes(MOCK_TRIGGERS.invalid)) {
          return { output: { kind: 'text', text: '' }, usage: usageFor(req, 0), model: MODEL }
        }
      }
      const echo = last.length > MAX_ECHO ? `${last.slice(0, MAX_ECHO)}...` : last
      const text = `Mock reply #${real.length}: you said "${echo}"`
      return { output: { kind: 'text', text }, usage: usageFor(req, text.length), model: MODEL }
    },
  }
}
