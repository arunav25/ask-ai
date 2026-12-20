import type { Config } from '../../config.js'
import { type RetryLimits, type Sleep } from './policy.js'

/** Aborts the run that is executing in one conversation. State lives in memory: a restart ends every run anyway. */
export interface RunControl {
  /** Starts tracking a run. Call `end` when it finishes. */
  begin(conversationId: string, outer?: AbortSignal): { signal: AbortSignal; end(): void }
  /** True when a run was running and was told to stop. */
  abort(conversationId: string): boolean
}

export function createRunControl(): RunControl {
  const running = new Map<string, AbortController>()
  return {
    begin(conversationId, outer) {
      const c = new AbortController()
      running.set(conversationId, c)
      const signal = outer ? AbortSignal.any([outer, c.signal]) : c.signal
      return {
        signal,
        end() {
          if (running.get(conversationId) === c) running.delete(conversationId)
        },
      }
    },
    abort(conversationId) {
      const c = running.get(conversationId)
      if (!c) return false
      c.abort()
      return true
    },
  }
}

/** Retry and timeout settings. Each run gets a fresh extra-attempt budget. */
export interface RecoverySettings {
  limits(): RetryLimits
  sleep?: Sleep
}

export const recoveryFromConfig = (cfg: Pick<Config, 'ASK_AI_ACTION_TIMEOUT_MS' | 'ASK_AI_ACTION_MAX_ATTEMPTS' | 'ASK_AI_RETRY_BACKOFF_MS' | 'ASK_AI_RETRY_BACKOFF_CAP_MS' | 'ASK_AI_RUN_MAX_RETRIES'>, sleep?: Sleep): RecoverySettings => ({
  limits: () => ({
    maxAttempts: cfg.ASK_AI_ACTION_MAX_ATTEMPTS,
    timeoutMs: cfg.ASK_AI_ACTION_TIMEOUT_MS,
    backoffMs: cfg.ASK_AI_RETRY_BACKOFF_MS,
    backoffCapMs: cfg.ASK_AI_RETRY_BACKOFF_CAP_MS,
    runBudget: { left: cfg.ASK_AI_RUN_MAX_RETRIES },
  }),
  sleep,
})
