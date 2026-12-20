/** One redaction module for logs, traces, error bodies and provider errors. */
export const REDACTED = '[redacted]'

/** Field names whose values are never shown. Ids, counts and statuses are not matched. */
export const SENSITIVE_KEY =
  /password|passwd|secret|token|api[-_]?key|secret[-_]?key|private[-_]?key|access[-_]?key|authorization|cookie|card|cvv|ssn|phone|mobile/i

/** Values that look like credentials, wherever they appear. */
export const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
  // Base64url confirmation tokens (43 characters or more) with upper, lower and a digit, so long slugs and ids stay readable.
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{43,64}(?![A-Za-z0-9_-])/g,
]

const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g
const KEEP_KEY = /^(id|.*Id|.*Ids|count|total|actionId|status|revision)$/
const MIN_SECRET = 8

export interface RedactOptions {
  /** Known secret values, for example from the environment. Values shorter than 8 characters are ignored. */
  secrets?: readonly string[] | (() => readonly string[])
  maxString?: number
  /** Replacement text. Default `[redacted]`. */
  mask?: string
}

export interface Redactor {
  string(s: string): string
  value<T = unknown>(v: T): T
  error(e: unknown): { name: string; message: string; stack?: string; code?: string }
}

export function createRedactor(o: RedactOptions = {}): Redactor {
  const secretsOf = (): string[] => {
    const list = typeof o.secrets === 'function' ? o.secrets() : (o.secrets ?? [])
    return list.filter((s) => s.length >= MIN_SECRET)
  }
  const maxString = o.maxString ?? 2000
  const mask = o.mask ?? REDACTED

  const string = (s: string): string => {
    let out = s
    for (const secret of secretsOf()) if (out.includes(secret)) out = out.split(secret).join(mask)
    for (const p of SECRET_PATTERNS) out = out.replace(p, mask)
    return out.replace(EMAIL, '$1***@$2')
  }

  const walk = (v: unknown, key: string, depth: number, seen: WeakSet<object>): unknown => {
    if (typeof v === 'string') {
      if (SENSITIVE_KEY.test(key) && !KEEP_KEY.test(key)) return mask
      const s = string(v)
      return s.length > maxString ? `${s.slice(0, maxString)}…` : s
    }
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'number' && SENSITIVE_KEY.test(key) && !KEEP_KEY.test(key)) return mask
      return typeof v === 'number' || typeof v === 'boolean' || v === undefined ? v : typeof v === 'bigint' ? String(v) : undefined
    }
    if (SENSITIVE_KEY.test(key) && !KEEP_KEY.test(key)) return mask
    if (seen.has(v)) return '[circular]'
    if (depth >= 8) return '[truncated]'
    seen.add(v)
    try {
      if (v instanceof Error) return error(v)
      if (Array.isArray(v)) {
        const items = v.slice(0, 200).map((x) => walk(x, key, depth + 1, seen))
        return v.length > 200 ? [...items, `[${v.length - 200} more items]`] : items
      }
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k, depth + 1, seen)]))
    } finally {
      seen.delete(v)
    }
  }

  const error = (e: unknown) => {
    const err = (e instanceof Error ? e : new Error(String(e))) as Error & { code?: unknown }
    return {
      name: err.name,
      message: string(err.message),
      ...(err.stack ? { stack: string(err.stack) } : {}),
      ...(typeof err.code === 'string' ? { code: err.code } : {}),
    }
  }

  return { string, value: (v) => walk(v, '', 0, new WeakSet()) as never, error }
}

/** Secret values from the environment, read once. */
export function knownSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env)
    .filter(([k, v]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(k) && typeof v === 'string' && v.length >= MIN_SECRET)
    .map(([, v]) => v as string)
}

const defaultRedactor = createRedactor()

/** Removes known secrets and anything shaped like a credential. */
export const redactSecrets = (s: string, secrets: readonly string[] = []): string =>
  secrets.length ? createRedactor({ secrets }).string(s) : defaultRedactor.string(s)
