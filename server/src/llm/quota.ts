import type { QuotaInfo } from './types.js'

/** A retry delay above this is treated as a daily quota. Exactly this value is still retried. */
export const DAILY_DELAY_THRESHOLD_MS = 300_000

/** Retry-After as seconds or an HTTP date, in milliseconds. */
function retryAfterMs(value: string | null | undefined, now: number): number | undefined {
  if (!value) return undefined
  const v = value.trim()
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000)
  const at = Date.parse(v)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

/** Google duration string such as "21s" or "0.5s". */
function googleDelayMs(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined
  const m = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(v.trim())
  return m ? Math.round(Number(m[1]) * (m[2] === 's' ? 1000 : 1)) : undefined
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined)
const DAILY = /per.?day|daily/i
const BILLING = /insufficient_quota|billing|credit/i

/**
 * Tells a per-minute 429 from a daily or billing quota. Reads the Retry-After header, Gemini RetryInfo and
 * QuotaFailure details, and the OpenAI and Anthropic error codes. Only parsed fields leave this function.
 */
export function classify429(retryAfterHeader: string | null | undefined, body: unknown, now = Date.now()): QuotaInfo {
  const err = obj(obj(body)?.error)
  const details = Array.isArray(err?.details) ? err.details.map(obj) : []
  const ids: string[] = []
  let delay = retryAfterMs(retryAfterHeader, now)
  let sawViolation = false
  for (const d of details) {
    if (!d) continue
    const delayMs = googleDelayMs(d.retryDelay)
    if (delayMs !== undefined) delay = Math.max(delay ?? 0, delayMs)
    for (const v of Array.isArray(d.violations) ? d.violations : []) {
      sawViolation = true
      const o = obj(v)
      ids.push(String(o?.quotaId ?? ''), String(o?.quotaMetric ?? ''))
    }
  }
  const codes = [err?.code, err?.type, err?.status].map((x) => (typeof x === 'string' ? x : '')).join(' ')
  const daily = ids.some((i) => DAILY.test(i)) || BILLING.test(codes)
  const kind: QuotaInfo['kind'] = daily || (delay !== undefined && delay > DAILY_DELAY_THRESHOLD_MS) ? 'per_day' : sawViolation || /rate_limit|RESOURCE_EXHAUSTED/i.test(codes) ? 'per_minute' : 'unknown'
  return { kind, ...(delay === undefined ? {} : { retryDelayMs: delay }) }
}
