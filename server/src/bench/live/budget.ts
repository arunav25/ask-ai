export interface Budget {
  /** `ok`: start a job. `wait`: in-flight jobs may free budget, retry after one settles. `stop`: the next job could exceed the budget. */
  tryReserve(): 'ok' | 'wait' | 'stop'
  settle(actualMicros: number): void
  readonly spentMicros: number
  readonly overshootMicros: number
}

/**
 * Spend is the ledger cost of finished jobs plus spend carried over from a resumed run. The estimate for the next job is the
 * largest cost seen so far (conservative). Until a job has finished, one job runs at a time. The first job always runs
 * unless the budget is already spent.
 */
export function createBudget(o: { budgetMicros: number; priorMicros: number; priorLargestMicros?: number }): Budget {
  let spent = o.priorMicros
  let inflight = 0
  let largest = o.priorLargestMicros ?? 0
  let settled = o.priorLargestMicros ? 1 : 0
  return {
    tryReserve() {
      if (spent >= o.budgetMicros) return 'stop'
      if (settled === 0 && inflight > 0) return 'wait'
      if (spent + (inflight + 1) * largest > o.budgetMicros) return inflight > 0 ? 'wait' : 'stop'
      inflight++
      return 'ok'
    },
    settle(actual) {
      inflight = Math.max(0, inflight - 1)
      spent += actual
      settled++
      largest = Math.max(largest, actual)
    },
    get spentMicros() {
      return spent
    },
    get overshootMicros() {
      return Math.max(0, spent - o.budgetMicros)
    },
  }
}
