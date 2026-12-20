import { type Scheduler, realScheduler } from './scheduler.js'

export interface RateLimiter {
  /** Resolves once one more request may start. Returns the ms spent waiting. Rejects after abortAll(). */
  acquire(signal?: AbortSignal): Promise<number>
  abortAll(): void
}

/** Sliding 60 s window shared by every caller: at most maxRpm requests start in any window. */
export function createRateLimiter(o: { maxRpm: number; scheduler?: Scheduler }): RateLimiter {
  const sched = o.scheduler ?? realScheduler
  const starts: number[] = []
  const all = new AbortController()
  return {
    async acquire(signal) {
      let waited = 0
      for (;;) {
        if (all.signal.aborted) throw new Error('aborted')
        const now = sched.now()
        while (starts.length && starts[0]! <= now - 60_000) starts.shift()
        if (starts.length < o.maxRpm) {
          starts.push(now)
          return waited
        }
        const wait = starts[0]! + 60_000 - now
        const ctrl = new AbortController()
        const stop = () => ctrl.abort()
        all.signal.addEventListener('abort', stop, { once: true })
        signal?.addEventListener('abort', stop, { once: true })
        try {
          await sched.sleep(wait, ctrl.signal)
        } finally {
          all.signal.removeEventListener('abort', stop)
          signal?.removeEventListener('abort', stop)
        }
        waited += wait
      }
    },
    abortAll: () => all.abort(),
  }
}
