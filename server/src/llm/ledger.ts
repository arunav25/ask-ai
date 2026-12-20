import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import type { Pricing } from './cost.js'
import type { AttemptRecord, AttemptSink, CapHit, LlmErrorCode, LlmUsage } from './types.js'

export interface LlmRequestSummary {
  requestId: string
  provider: string
  model: string
  calls: number
  retries: number
  repairs: number
  usage: LlmUsage
  costMicros: number
  latencyMs: number
  success: boolean
  errorCode?: LlmErrorCode
  capHit?: CapHit
  createdAt: string
}

export interface LlmLedger {
  /** Idempotent on (requestId, attempt). */
  recordAttempt(r: AttemptRecord): void
  /** Totals come from the stored attempts, so the summary equals their sum. */
  finishRequest(f: { requestId: string; success: boolean; errorCode?: LlmErrorCode; capHit?: CapHit; latencyMs: number }): void
  attempts(requestId: string): AttemptRecord[]
  request(requestId: string): LlmRequestSummary | undefined
  listRequests(opts?: { since?: string; limit?: number }): LlmRequestSummary[]
  totals(opts?: { since?: string }): { requests: number; calls: number; usage: LlmUsage; costMicros: number; failed: number }
}

interface AttemptRow {
  request_id: string
  attempt: number
  kind: AttemptRecord['kind']
  provider: string
  model: string
  purpose: string | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_micros: number
  latency_ms: number
  outcome: 'ok' | 'error'
  error_code: string | null
  http_status: number | null
  cap_hit: string | null
  pricing_json: string
}
interface RequestRow {
  request_id: string
  provider: string
  model: string
  calls: number
  retries: number
  repairs: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_micros: number
  latency_ms: number
  success: number
  error_code: string | null
  cap_hit: string | null
  created_at: string
}

const toAttempt = (r: AttemptRow): AttemptRecord => ({
  requestId: r.request_id,
  attempt: r.attempt,
  kind: r.kind,
  provider: r.provider,
  model: r.model,
  ...(r.purpose ? { purpose: r.purpose } : {}),
  usage: { input: r.input_tokens, output: r.output_tokens, cacheRead: r.cache_read_tokens, cacheWrite: r.cache_write_tokens },
  costMicros: r.cost_micros,
  latencyMs: r.latency_ms,
  outcome: r.outcome,
  ...(r.error_code ? { errorCode: r.error_code as LlmErrorCode } : {}),
  ...(r.http_status !== null ? { httpStatus: r.http_status } : {}),
  ...(r.cap_hit ? { capHit: r.cap_hit as CapHit } : {}),
  pricing: JSON.parse(r.pricing_json) as Pricing,
})

const toSummary = (r: RequestRow): LlmRequestSummary => ({
  requestId: r.request_id,
  provider: r.provider,
  model: r.model,
  calls: r.calls,
  retries: r.retries,
  repairs: r.repairs,
  usage: { input: r.input_tokens, output: r.output_tokens, cacheRead: r.cache_read_tokens, cacheWrite: r.cache_write_tokens },
  costMicros: r.cost_micros,
  latencyMs: r.latency_ms,
  success: r.success === 1,
  ...(r.error_code ? { errorCode: r.error_code as LlmErrorCode } : {}),
  ...(r.cap_hit ? { capHit: r.cap_hit as CapHit } : {}),
  createdAt: r.created_at,
})

/** Stores counts, codes and prices only. Never prompts, outputs, keys or raw error text. */
export function createLlmLedger(db: Db, clock: Clock): LlmLedger {
  return {
    recordAttempt(r) {
      db.run(
        `INSERT INTO llm_attempts (request_id, attempt, kind, provider, model, purpose, input_tokens, output_tokens,
           cache_read_tokens, cache_write_tokens, cost_micros, latency_ms, outcome, error_code, http_status, cap_hit,
           pricing_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(request_id, attempt) DO NOTHING`,
        r.requestId,
        r.attempt,
        r.kind,
        r.provider,
        r.model,
        r.purpose ?? null,
        r.usage.input,
        r.usage.output,
        r.usage.cacheRead,
        r.usage.cacheWrite,
        r.costMicros,
        r.latencyMs,
        r.outcome,
        r.errorCode ?? null,
        r.httpStatus ?? null,
        r.capHit ?? null,
        JSON.stringify(r.pricing),
        clock.now().toISOString(),
      )
    },
    finishRequest(f) {
      db.transaction(() => {
        const t = db.get<{
          calls: number
          retries: number
          repairs: number
          i: number
          o: number
          cr: number
          cw: number
          c: number
          provider: string | null
          model: string | null
        }>(
          `SELECT COUNT(*) AS calls, COALESCE(SUM(kind='retry'),0) AS retries, COALESCE(SUM(kind='repair'),0) AS repairs,
             COALESCE(SUM(input_tokens),0) AS i, COALESCE(SUM(output_tokens),0) AS o,
             COALESCE(SUM(cache_read_tokens),0) AS cr, COALESCE(SUM(cache_write_tokens),0) AS cw,
             COALESCE(SUM(cost_micros),0) AS c, MAX(provider) AS provider, MAX(model) AS model
           FROM llm_attempts WHERE request_id = ?`,
          f.requestId,
        )
        if (!t || t.calls === 0) return
        db.run(
          `INSERT INTO llm_requests (request_id, provider, model, calls, retries, repairs, input_tokens, output_tokens,
             cache_read_tokens, cache_write_tokens, cost_micros, latency_ms, success, error_code, cap_hit, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(request_id) DO UPDATE SET calls=excluded.calls, retries=excluded.retries, repairs=excluded.repairs,
             input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
             cache_read_tokens=excluded.cache_read_tokens, cache_write_tokens=excluded.cache_write_tokens,
             cost_micros=excluded.cost_micros, latency_ms=excluded.latency_ms, success=excluded.success,
             error_code=excluded.error_code, cap_hit=excluded.cap_hit`,
          f.requestId,
          t.provider ?? '',
          t.model ?? '',
          t.calls,
          t.retries,
          t.repairs,
          t.i,
          t.o,
          t.cr,
          t.cw,
          t.c,
          Math.round(f.latencyMs),
          f.success ? 1 : 0,
          f.errorCode ?? null,
          f.capHit ?? null,
          clock.now().toISOString(),
        )
      })
    },
    attempts: (id) =>
      db.all<AttemptRow>('SELECT * FROM llm_attempts WHERE request_id = ? ORDER BY attempt', id).map(toAttempt),
    request(id) {
      const r = db.get<RequestRow>('SELECT * FROM llm_requests WHERE request_id = ?', id)
      return r ? toSummary(r) : undefined
    },
    listRequests(opts = {}) {
      return db
        .all<RequestRow>(
          'SELECT * FROM llm_requests WHERE created_at >= ? ORDER BY created_at, request_id LIMIT ?',
          opts.since ?? '',
          opts.limit ?? 1000,
        )
        .map(toSummary)
    },
    totals(opts = {}) {
      const r = db.get<{ n: number; calls: number; i: number; o: number; cr: number; cw: number; c: number; failed: number }>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(calls),0) AS calls, COALESCE(SUM(input_tokens),0) AS i,
           COALESCE(SUM(output_tokens),0) AS o, COALESCE(SUM(cache_read_tokens),0) AS cr,
           COALESCE(SUM(cache_write_tokens),0) AS cw, COALESCE(SUM(cost_micros),0) AS c,
           COALESCE(SUM(success=0),0) AS failed
         FROM llm_requests WHERE created_at >= ?`,
        opts.since ?? '',
      )!
      return {
        requests: r.n,
        calls: r.calls,
        usage: { input: r.i, output: r.o, cacheRead: r.cr, cacheWrite: r.cw },
        costMicros: r.c,
        failed: r.failed,
      }
    },
  }
}

/** Ledger failures are logged and swallowed so they never break a chat turn. */
export function createLedgerSink(ledger: LlmLedger, log: (e: object) => void): AttemptSink {
  return {
    onAttempt(r) {
      try {
        ledger.recordAttempt(r)
      } catch {
        log({ event: 'ledger_write_failed', kind: 'attempt' })
      }
    },
  }
}
