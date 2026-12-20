import type { ImprovedFlags } from '../agent/improved/flags.js'
import type { ScenarioScores } from '../eval/scoring.js'
import type { EvalTrace } from '../eval/trace.js'

export const BENCH_LABEL = 'MOCK-LLM CHECK, NOT A LIVE BENCHMARK'
export const LIVE_LABEL = 'LIVE BENCHMARK'
export type PathName = 'baseline' | 'improved'
export type Group = 'direct' | 'complex'

export type Measured<T> = { status: 'measured'; value: T }
export type Undefined = { status: 'undefined'; reason: string }
export type Unmeasured = { status: 'unmeasured' }
export type Maybe<T> = Measured<T> | Undefined | Unmeasured

export const measured = <T>(value: T): Measured<T> => ({ status: 'measured', value })
export const undef = (reason: string): Undefined => ({ status: 'undefined', reason })
export const unmeasured: Unmeasured = { status: 'unmeasured' }

export interface TurnTiming {
  /** null = the turn never produced a first useful result. */
  firstUsefulMs: number | null
  /** Request received to terminal response. The scripted confirmation wait is not included. */
  completionMs: number
  confirmWaitMs: number
  timedOut: boolean
}

/** `infra` is a quota, timeout or provider outage: not a task failure, and left out of quality rates. */
export type BenchStatus = 'pass' | 'fail' | 'error' | 'timeout' | 'infra'
export type InfraKind = 'quota' | 'rate_limited' | 'timeout' | 'provider_down'
export type BenchProvider = 'mock' | 'gemini' | 'openai' | 'anthropic'

/** Present in live traces only. */
export interface LiveTraceExtras {
  model: string
  /** Time spent waiting for --max-rpm or a run-wide pause. Already removed from the timings. */
  queueWaitMs: number
  llmCalls: number
  failedRequests: number
}

/** One file per scenario, path and repetition. */
export interface BenchTrace {
  label: string
  provider: BenchProvider
  path: PathName
  rep: number
  scenarioId: string
  group: Group
  caseType: string
  /** User messages in the scenario. A request is one chat message. */
  requests: number
  flags: ImprovedFlags
  eval: EvalTrace
  timing: { turns: TurnTiming[]; workflowMs: number; firstUsefulMs: number | null; completionMs: number; timedOut: boolean }
  usage: { status: 'mock-derived' | 'measured'; calls: number; retries: number; input: number; cacheRead: number; cacheWrite: number; output: number }
  costMicros: number
  status: BenchStatus
  scores: ScenarioScores
  failureReason?: string
  infraKind?: InfraKind
  live?: LiveTraceExtras
}
