/** Runs tasks for one key one after another. Different keys run in parallel. In-process only. */
export function createTurnLock() {
  const tails = new Map<string, Promise<unknown>>()
  return {
    async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const prev = tails.get(key) ?? Promise.resolve()
      const next = prev.then(fn, fn)
      const tail = next.catch(() => {})
      tails.set(key, tail)
      try {
        return await next
      } finally {
        if (tails.get(key) === tail) tails.delete(key)
      }
    },
  }
}
export type TurnLock = ReturnType<typeof createTurnLock>
