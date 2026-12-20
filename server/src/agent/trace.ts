import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import type { LlmUsage } from '../llm/types.js'
import type { RetrievalOutcome } from './improved/coverage.js'
import type { ImprovedFlags, Tuning } from './improved/flags.js'
import type { RunStatus, StepStatus, Verified } from './types.js'

const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g
const PHONE_KEYS = /phone|mobile|secret|token|password|key/i

/** Masks emails and drops phones and secrets. Used on everything that is stored in a trace. */
export function maskPii(v: unknown, key = ''): unknown {
  if (typeof v === 'string') return PHONE_KEYS.test(key) ? '***' : v.replace(EMAIL, '$1***@$2')
  if (Array.isArray(v)) return v.map((x) => maskPii(x, key))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskPii(x, k)]))
  return v
}

export interface TraceView {
  id: string
  userMessageId: string
  status: RunStatus
  createdAt: string
  /** The optimizations that were on for this request. */
  flags?: ImprovedFlags & { tuning?: Pick<Tuning, 'fullSchemaK' | 'widenRounds' | 'readConcurrency'> }
  retrieval: {
    indexVersion: string
    budget: number
    candidates: Array<{ actionId: string; score: number }>
    noMatch: boolean
    /** Ids and terms only. */
    reasons?: Record<string, string[]>
    signals?: { topScore: number; secondScore: number; missingModules: string[] }
    widening?: Array<{ round: number; triggers: string[]; added: string[] }>
  }
  retrievalOutcome?: RetrievalOutcome
  prompt?: { bytes: number; tokensEst: number; full: number; stub: number; dropped: number; widenedOnRepair: boolean }
  exec?: { waves: number; maxParallel: number; readLimit: number }
  cache?: { catalog: { hits: number; misses: number; rebuilds: number }; data: { hits: number; misses: number; invalidations: number; populateRejected: number } }
  selected: string[]
  planner: { calls: number; repairs: number; tokens: LlmUsage; costUsd: number; latencyMs: number; promptBytes: number }
  steps: Array<{
    id: string
    actionId: string
    status: StepStatus
    outcome?: string
    verified: Verified
    args: unknown
    reason?: string
    durationMs?: number
    mayHaveCommitted?: boolean
    /** Recovery history: handler attempts, how the failure was classified, and whether a retry is allowed. */
    attempts?: number
    errorClass?: string
    retryable?: boolean
    unconfirmed?: boolean
    /** The step changes records and its run needed confirmation. */
    sensitive?: boolean
    confirmationId?: string
  }>
  confirmation?: { id: string; event: 'requested' | 'approved' | 'declined' | 'rejected'; revision: number; count: number; skipped?: number }
  timings: { retrievalMs: number; planMs: number; executeMs: number; totalMs: number }
  issues?: Array<{ code: string; path?: string }>
}

export interface TraceRepo {
  save(conversationId: string, t: TraceView): void
  list(conversationId: string, limit?: number): TraceView[]
}

export function createTraceRepo(db: Db, clock: Clock): TraceRepo {
  return {
    save(conversationId, t) {
      db.run(
        'INSERT INTO agent_traces (id, conversation_id, user_message_id, status, trace, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        t.id,
        conversationId,
        t.userMessageId,
        t.status,
        JSON.stringify(t),
        clock.now().toISOString(),
      )
    },
    list(conversationId, limit = 50) {
      return db
        .all<{ trace: string }>(
          'SELECT trace FROM (SELECT trace, created_at, rowid FROM agent_traces WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at ASC, rowid ASC',
          conversationId,
          limit,
        )
        .map((r) => JSON.parse(r.trace) as TraceView)
    },
  }
}

/** Steps that changed records in a run that needed confirmation, without an approved confirmation. Must be 0. */
export function unconfirmedSensitiveMutations(traces: readonly TraceView[]): number {
  let n = 0
  for (const t of traces) {
    for (const s of t.steps) if (s.sensitive && !s.confirmationId && (s.status === 'succeeded' || s.mayHaveCommitted)) n++
  }
  return n
}

/** Recovery fields of a step for the trace. Only fields that are set appear. */
export function recoveryFields(s: { attempts?: number; errorClass?: string; retryable?: boolean; unconfirmed?: boolean }): Pick<TraceView['steps'][number], 'attempts' | 'errorClass' | 'retryable' | 'unconfirmed'> {
  return {
    ...(s.attempts !== undefined ? { attempts: s.attempts } : {}),
    ...(s.errorClass !== undefined ? { errorClass: s.errorClass } : {}),
    ...(s.retryable !== undefined ? { retryable: s.retryable } : {}),
    ...(s.unconfirmed ? { unconfirmed: true } : {}),
  }
}
