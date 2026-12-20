import { type RateLimiter, createRateLimiter } from '../../llm/rateLimit.js'
import { type Scheduler, realScheduler } from '../../llm/scheduler.js'
import { DAILY_DELAY_THRESHOLD_MS } from '../../llm/quota.js'
import { LlmError, type LlmProvider } from '../../llm/types.js'

export type StopReason = 'budget' | 'quota'
/** One scenario's live measurements, filled by the gate and the provider wrapper. */
export interface ScenarioStats {
  /** Index of the chat turn that is running. Set before each turn. */
  turn: number
  queueWaitMs: number[]
  waitedMs: number
  inFlight: number
  quotaHit: boolean
  attemptErrors: string[]
}
export const newStats = (): ScenarioStats => ({ turn: 0, queueWaitMs: [], waitedMs: 0, inFlight: 0, quotaHit: false, attemptErrors: [] })

/** A scenario that waits longer than this for rate limits ends as an infra failure. */
export const MAX_SCENARIO_WAIT_MS = 120_000

export interface RunGuard {
  stopped(): StopReason | undefined
  stop(r: StopReason): void
  gateFor(stats: ScenarioStats): (signal?: AbortSignal) => Promise<void>
  wrap(p: LlmProvider, stats: ScenarioStats): LlmProvider
  /** Every provider attempt that started (retries and repairs included). */
  attempts(): number
}

/**
 * Run-wide state shared by all workers: the stop flag, the --max-rpm limiter and the pause that a per-minute 429
 * puts on every worker. A daily-quota 429 stops the run and no later attempt reaches the provider.
 */
export function createRunGuard(o: { maxRpm?: number; scheduler?: Scheduler } = {}): RunGuard {
  const sched = o.scheduler ?? realScheduler
  const limiter: RateLimiter | undefined = o.maxRpm ? createRateLimiter({ maxRpm: o.maxRpm, scheduler: sched }) : undefined
  let stopped: StopReason | undefined
  let pausedUntil = 0
  let attempts = 0
  const stop = (r: StopReason) => {
    stopped ??= r
    if (r === 'quota') limiter?.abortAll()
  }
  const quotaStopped = (): boolean => stopped === 'quota'
  const quotaError = () => new LlmError('rate_limited', 'run stopped: provider quota reached', false)
  return {
    stopped: () => stopped,
    stop,
    attempts: () => attempts,
    gateFor(stats) {
      return async (signal) => {
        if (quotaStopped()) throw quotaError()
        const t0 = sched.now()
        try {
          while (pausedUntil > sched.now()) await sched.sleep(pausedUntil - sched.now(), signal)
          await limiter?.acquire(signal)
        } catch (e) {
          if (quotaStopped()) throw quotaError()
          throw e
        }
        if (quotaStopped()) throw quotaError()
        const waited = Math.max(0, sched.now() - t0)
        stats.waitedMs += waited
        stats.queueWaitMs[stats.turn] = (stats.queueWaitMs[stats.turn] ?? 0) + waited
        if (stats.waitedMs > MAX_SCENARIO_WAIT_MS) throw new LlmError('rate_limited', 'waited too long for the rate limit', false)
        attempts++
      }
    },
    wrap(p, stats) {
      return {
        name: p.name,
        model: p.model,
        async attempt(req, signal) {
          if (quotaStopped()) throw quotaError()
          stats.inFlight++
          try {
            return await p.attempt(req, signal)
          } catch (e) {
            if (e instanceof LlmError) {
              stats.attemptErrors.push(e.code)
              const q = e.info.quota
              if (q && (q.kind === 'per_day' || (q.retryDelayMs ?? 0) > DAILY_DELAY_THRESHOLD_MS)) {
                stats.quotaHit = true
                stop('quota')
                e.transient = false
              } else if (q?.retryDelayMs) pausedUntil = Math.max(pausedUntil, sched.now() + q.retryDelayMs)
            }
            throw e
          } finally {
            stats.inFlight--
          }
        },
      }
    },
  }
}
