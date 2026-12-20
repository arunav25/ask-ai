import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maskPii } from '../agent/trace.js'
import type { TraceView } from '../agent/trace.js'
import type { Invocation } from './matcher.js'
import { type AssertionResult, EVAL_LABEL, type Unmeasured } from './schema.js'

export interface StateDiff {
  hashBefore: string
  hashAfter: string
  changed: Array<{ table: string; added: number; removed: number; changed: number; ids: string[] }>
}
export interface EvalTrace {
  label: typeof EVAL_LABEL
  provider: 'mock'
  datasetVersion: string
  revision: number
  scenarioId: string
  runId: string
  startedAt: string
  finishedAt: string
  turns: Array<{
    index: number
    requestId: string
    conversationId: string
    status: string
    candidates: Array<{ actionId: string; score: number }>
    selected: string[]
    steps: TraceView['steps']
    confirmation?: TraceView['confirmation']
    planner: { calls: number; repairs: number }
    errors?: unknown
  }>
  invocations: Array<Pick<Invocation, 'seq' | 'actionId' | 'attempts' | 'injected' | 'turn'> & { args: unknown }>
  confirmationEvents: unknown[]
  stateDiff: StateDiff
  assertions: AssertionResult[]
  usage: { status: 'mock-derived'; calls: number; input: number; output: number }
  latency: Unmeasured
  cost: Unmeasured
  error?: string
}

/** Emails are masked and phones and secrets dropped by `maskPii`. No prompts or model reasoning are ever added. */
export function sanitizeTrace(t: EvalTrace): EvalTrace {
  return maskPii(t) as EvalTrace
}

const VOLATILE = new Set(['runId', 'startedAt', 'finishedAt', 'durationMs', 'latencyMs', 'timings', 'token', 'createdAt', 'expiresAt'])
/** Handlers and the confirmation service mint random ids. They are the only values that differ between two runs. */
const RANDOM_ID = /\b(?:[a-z]+-[0-9a-f]{12}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/g

/**
 * Removes only what changes from run to run: timestamps, durations, tokens, and the state hashes (they cover random ids).
 * Random ids become <id-N> by order of first appearance, so equal runs stay equal and everything else stays comparable.
 */
export function normalizeTrace(t: EvalTrace): unknown {
  const seen = new Map<string, string>()
  const alias = (m: string): string => seen.get(m) ?? (seen.set(m, `<id-${seen.size + 1}>`), seen.get(m)!)
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(RANDOM_ID, alias)
    if (Array.isArray(v)) return v.map((x) => walk(x))
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => !VOLATILE.has(k) && k !== 'hashBefore' && k !== 'hashAfter')
          .map(([k, x]) => [k, k === 'ids' && Array.isArray(x) ? x.map((id) => String(id).replace(RANDOM_ID, '<random-id>')).sort() : walk(x)]),
      )
    }
    return v
  }
  return walk(t)
}

export function writeTrace(dir: string, t: EvalTrace, compact: boolean): string {
  const tracesDir = join(dir, 'traces')
  mkdirSync(tracesDir, { recursive: true })
  const path = join(tracesDir, `${t.scenarioId}.json`)
  writeFileSync(path, `${JSON.stringify(t, null, compact ? undefined : 2)}\n`)
  return path
}
