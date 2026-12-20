import { existsSync, readFileSync } from 'node:fs'
import type { Scenario } from '../../eval/schema.js'
import type { PathName } from '../types.js'
import type { Budget } from './budget.js'
import type { RunGuard, StopReason } from './guard.js'
import { type SpendRow, appendSpend, writeJsonAtomic } from './manifest.js'

export interface LiveJob {
  key: string
  path: PathName
  rep: number
  scenario: Scenario
  /** Where the finished record is written. */
  file: string
}
export interface JobOutcome {
  /** Written to the job file. Must have a `status` field. */
  record: { status: string }
  spendMicros: number
  calls: number
  infra: boolean
}
export interface LiveRunResult {
  partial?: { reason: StopReason }
  completed: number
  skipped: number
  infra: number
}

/** A job is finished when its file holds a record that is not an infra failure. Infra and interrupted jobs run again on --resume. */
export function isFinished(file: string): boolean {
  if (!existsSync(file)) return false
  try {
    const r = JSON.parse(readFileSync(file, 'utf8')) as { status?: string }
    return typeof r.status === 'string' && r.status !== 'infra'
  } catch {
    return false
  }
}

/**
 * Runs the jobs on `concurrency` workers, in order. Before each job the budget decides: start, wait for an in-flight job
 * to settle, or stop. A quota stop lets in-flight jobs end and starts nothing new. Each record is written atomically.
 */
export async function runLive(o: {
  dir: string
  jobs: LiveJob[]
  concurrency: number
  guard: RunGuard
  budget: Budget
  runOne: (job: LiveJob) => Promise<JobOutcome>
  onProgress?: (line: string, n: number, total: number) => void
}): Promise<LiveRunResult> {
  const pending = o.jobs.filter((j) => !isFinished(j.file))
  const result: LiveRunResult = { completed: 0, skipped: o.jobs.length - pending.length, infra: 0 }
  let next = 0
  let waiting: Array<() => void> = []
  const wake = () => {
    const w = waiting
    waiting = []
    for (const f of w) f()
  }
  const worker = async (): Promise<void> => {
    for (;;) {
      if (o.guard.stopped()) return
      const job = pending[next]
      if (!job) return
      const verdict = o.budget.tryReserve()
      if (verdict === 'stop') {
        o.guard.stop('budget')
        wake()
        return
      }
      if (verdict === 'wait') {
        await new Promise<void>((res) => waiting.push(res))
        continue
      }
      next++
      let outcome: JobOutcome | undefined
      try {
        outcome = await o.runOne(job)
        writeJsonAtomic(job.file, outcome.record)
        const row: SpendRow = { key: job.key, path: job.path, id: job.scenario.id, rep: job.rep, micros: outcome.spendMicros, calls: outcome.calls, infra: outcome.infra }
        appendSpend(o.dir, row)
      } finally {
        o.budget.settle(outcome?.spendMicros ?? 0)
        wake()
      }
      if (outcome.infra) result.infra++
      else result.completed++
      o.onProgress?.(`${job.path} ${job.scenario.id} ${outcome.infra ? 'infra' : outcome.record.status} spent=$${(o.budget.spentMicros / 1e6).toFixed(4)}`, result.completed + result.infra + result.skipped, o.jobs.length)
    }
  }
  const settled = await Promise.allSettled(Array.from({ length: Math.max(1, o.concurrency) }, worker))
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected')
  if (failed) throw failed.reason
  const reason = o.guard.stopped()
  if (reason) result.partial = { reason }
  return result
}
