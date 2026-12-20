import { classify429 } from './quota.js'
import { redactSecrets } from './redact.js'
import { LlmError, type LlmOutput, type LlmRequest, type LlmSystemBlock } from './types.js'

/** The slice of fetch the REST providers need. Tests pass a fake. */
export type FetchLike = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}>

export const flattenSystem = (system: string | LlmSystemBlock[]): string => (typeof system === 'string' ? system : system.map((b) => b.text).join('\n\n'))

/** Retry-After as seconds or an HTTP date. Returns milliseconds, or undefined when absent or invalid. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined
  const v = value.trim()
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000)
  const at = Date.parse(v)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

/** Message from a fixed vocabulary. Never from the response body. */
export function mapHttpError(label: string, status: number, retryAfter?: string | null, body?: unknown): LlmError {
  if (status === 401 || status === 403) return new LlmError('not_configured', `${label} rejected the credentials (${status})`, false, { status })
  if (status === 429) {
    const quota = classify429(retryAfter, body)
    const retryAfterMs = quota.retryDelayMs
    return new LlmError('rate_limited', `${label} rate limit (429)`, true, { status, quota, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) })
  }
  if (status >= 500) return new LlmError('provider_error', `${label} server error (${status})`, true, { status })
  return new LlmError('validation', `${label} rejected the request (${status})`, false, { status })
}

export function mapNetworkError(label: string, e: unknown, secrets: string[]): LlmError {
  if (e instanceof LlmError) return e
  const name = redactSecrets(String((e as { name?: unknown } | null)?.name ?? ''), secrets)
  if (/Abort|Timeout|TypeError|Fetch|Error/i.test(name)) return new LlmError('provider_error', `${label} connection error`, true)
  return new LlmError('provider_error', `${label} call failed`, false)
}

/** One POST. Maps every failure to an LlmError and returns the parsed JSON body. */
export async function postJson(
  label: string,
  fetchFn: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  secrets: string[],
): Promise<Record<string, unknown>> {
  let res
  try {
    res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal })
  } catch (e) {
    throw mapNetworkError(label, e, secrets)
  }
  if (!res.ok) {
    let errBody: unknown
    if (res.status === 429) {
      try {
        errBody = await res.json()
      } catch {
        errBody = undefined
      }
    }
    throw mapHttpError(label, res.status, res.headers.get('retry-after'), errBody)
  }
  try {
    return (await res.json()) as Record<string, unknown>
  } catch {
    throw new LlmError('provider_error', `${label} returned an unreadable body`, true)
  }
}

/**
 * JSON mode output. A body that does not parse comes back as text, so the caller's validator
 * flags it and the existing repair loop asks for a corrected answer.
 */
export function jsonOrText(text: string): LlmOutput {
  try {
    return { kind: 'json', value: JSON.parse(text) }
  } catch {
    return { kind: 'text', text }
  }
}

export const hasSchema = (req: LlmRequest): req is LlmRequest & { schema: NonNullable<LlmRequest['schema']> } => !!req.schema

export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
