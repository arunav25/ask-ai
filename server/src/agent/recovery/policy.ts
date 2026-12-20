import type { DispatchFailure } from '../../registry/dispatcher.js'
import { type FailureClass, classifyFailure } from './classify.js'

export interface RetryLimits {
  /** Attempts per step, including the first. */
  maxAttempts: number
  /** Per attempt. 0 means no timeout. */
  timeoutMs: number
  backoffMs: number
  backoffCapMs: number
  /** Extra attempts left for the whole run. Shared by all steps. */
  runBudget: { left: number }
}
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>

export const realSleep: Sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    t.unref?.()
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })

export interface Attempt {
  n: number
  class?: FailureClass
  code?: string
}
export interface PolicyResult<T> {
  result: T
  attempts: Attempt[]
  aborted: boolean
  /** The last attempt timed out and the handler may still finish. */
  timedOut: boolean
  /** A write stayed unconfirmed after a reconcile. */
  unconfirmed: boolean
}
type Res = { ok: boolean; error?: DispatchFailure }

export const backoffDelay = (l: Pick<RetryLimits, 'backoffMs' | 'backoffCapMs'>, failedAttempts: number): number => Math.min(l.backoffMs * 2 ** (failedAttempts - 1), l.backoffCapMs)

/** Runs one call with a timeout. A late result after the timeout is dropped. */
function withTimeout<T extends Res>(call: () => Promise<T>, ms: number, timeout: () => T): Promise<T> {
  if (ms <= 0) return call()
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => resolve(timeout()), ms)
    t.unref?.()
    call().then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

/**
 * Bounded retry with exponential backoff. Only transient failures repeat. An uncertain write repeats only when
 * `reconcile` says the record is absent. Definite and conflict failures return at once.
 */
export async function runWithPolicy<T extends Res>(
  call: (attempt: number) => Promise<T>,
  o: {
    limits: RetryLimits
    mutating: boolean
    signal?: AbortSignal
    sleep?: Sleep
    timeoutResult: () => T
    reconcile?: () => Promise<'done' | 'absent' | 'unknown'>
  },
): Promise<PolicyResult<T> & { reconciled?: 'done' }> {
  const { limits, signal } = o
  const sleep = o.sleep ?? realSleep
  const attempts: Attempt[] = []
  let timedOut = false
  for (let n = 1; ; n++) {
    const r = await withTimeout(() => call(n), limits.timeoutMs, o.timeoutResult)
    timedOut = r.error?.code === 'handler_timeout'
    if (r.ok) {
      attempts.push({ n })
      return { result: r, attempts, aborted: false, timedOut: false, unconfirmed: false }
    }
    const cls = classifyFailure(r.error as DispatchFailure, o.mutating)
    attempts.push({ n, class: cls, code: r.error?.code })
    const out = (extra: Partial<PolicyResult<T>> = {}) => ({ result: r, attempts, aborted: !!signal?.aborted, timedOut, unconfirmed: false, ...extra })
    if (cls === 'definite' || cls === 'conflict') return out()
    if (n >= limits.maxAttempts || limits.runBudget.left <= 0 || signal?.aborted) return out()
    if (cls === 'uncertain') {
      const state = o.reconcile ? await o.reconcile() : 'unknown'
      if (state === 'done') return { ...out(), reconciled: 'done' as const }
      if (state === 'unknown') return out({ unconfirmed: true })
    }
    limits.runBudget.left--
    await sleep(backoffDelay(limits, n), signal)
    if (signal?.aborted) return out()
  }
}
