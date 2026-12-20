/** Clock, timers and randomness behind one seam so tests need no real waiting. */
export interface Scheduler {
  now(): number
  sleep(ms: number, signal?: AbortSignal): Promise<void>
  setTimer(ms: number, fn: () => void): () => void
  random(): number
}

export const realScheduler: Scheduler = {
  now: () => performance.now(),
  sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('aborted'))
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = () => {
        clearTimeout(t)
        reject(new Error('aborted'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  },
  setTimer(ms, fn) {
    const t = setTimeout(fn, ms)
    return () => clearTimeout(t)
  },
  random: () => Math.random(),
}

export interface ManualScheduler extends Scheduler {
  advance(ms: number): Promise<void>
  /** Delays passed to sleep(), in order. */
  readonly sleeps: number[]
}

/** Fake clock. Time moves only through advance(). random() returns a fixed value. */
export function manualScheduler(opts: { random?: number } = {}): ManualScheduler {
  let t = 0
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const sleeps: number[] = []
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  const sched: ManualScheduler = {
    sleeps,
    now: () => t,
    random: () => opts.random ?? 0.5,
    setTimer(ms, fn) {
      const id = ++seq
      timers.set(id, { at: t + ms, fn })
      return () => void timers.delete(id)
    },
    sleep(ms, signal) {
      sleeps.push(ms)
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('aborted'))
        const cancel = sched.setTimer(ms, () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        })
        const onAbort = () => {
          cancel()
          reject(new Error('aborted'))
        }
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
    async advance(ms) {
      const target = t + ms
      await flush()
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | undefined
        for (const e of timers) if (e[1].at <= target && (!next || e[1].at < next[1].at)) next = e
        if (!next) break
        timers.delete(next[0])
        t = Math.max(t, next[1].at)
        next[1].fn()
        await flush()
      }
      t = target
      await flush()
    },
  }
  return sched
}
