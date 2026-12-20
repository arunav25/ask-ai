import { type LocalDate, addDays, formatDate, localDateOf, startOfLocalDay } from '../../domain/policy.js'

/**
 * Wall-clock to instant conversion for a zone. DST safe: it never adds 24 hour offsets.
 * A nonexistent local time (spring forward gap) is reported. An ambiguous one (fall back) takes the first occurrence.
 */
export type LocalResolution = { ok: true; utc: Date; ambiguous: boolean } | { ok: false; reason: 'nonexistent_local_time' }

const fmt = new Map<string, Intl.DateTimeFormat>()
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmt.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    fmt.set(tz, f)
  }
  return f
}
/** Local wall time of an instant, expressed as ms of the same wall time read as UTC. */
function wallMsOf(instantMs: number, tz: string): number {
  const p: Record<string, number> = {}
  for (const x of formatter(tz).formatToParts(new Date(instantMs))) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day ?? 1, p.hour ?? 0, p.minute ?? 0, p.second ?? 0)
}
const offsetAt = (instantMs: number, tz: string): number => wallMsOf(instantMs, tz) - Math.floor(instantMs / 1000) * 1000

const tzOk = new Map<string, boolean>()
export function isValidTimezone(tz: string): boolean {
  let ok = tzOk.get(tz)
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
      ok = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(tz)
    } catch {
      ok = false
    }
    tzOk.set(tz, ok)
  }
  return ok
}

export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/
export const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

export function zonedToUtc(date: LocalDate, hhmm: string, tz: string): LocalResolution {
  const wall = Date.UTC(date.y, date.m - 1, date.d, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5)))
  const before = offsetAt(wall - 86_400_000, tz)
  const after = offsetAt(wall + 86_400_000, tz)
  const found = [...new Set([before, after])].map((o) => wall - o).filter((t) => wallMsOf(t, tz) === wall).sort((a, b) => a - b)
  const first = found[0]
  if (first === undefined) return { ok: false, reason: 'nonexistent_local_time' }
  return { ok: true, utc: new Date(first), ambiguous: found.length > 1 }
}

/** Lenient form for stored weekly rules: a time inside the gap lands after the gap. */
export function zonedToUtcLenient(date: LocalDate, hhmm: string, tz: string): Date {
  const r = zonedToUtc(date, hhmm, tz)
  if (r.ok) return r.utc
  const wall = Date.UTC(date.y, date.m - 1, date.d, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5)))
  return new Date(wall - offsetAt(wall - 86_400_000, tz))
}

export const weekdayOf = (d: LocalDate): number => new Date(Date.UTC(d.y, d.m - 1, d.d)).getUTCDay()

/** Local dates whose day overlaps the half-open range [startUtc, endUtc). */
export function localDaysBetween(startUtc: Date, endUtc: Date, tz: string): LocalDate[] {
  const out: LocalDate[] = []
  let d = localDateOf(startUtc, tz)
  while (startOfLocalDay(d, tz).getTime() < endUtc.getTime()) {
    out.push(d)
    d = addDays(d, 1)
    if (out.length > 400) break
  }
  return out
}

export { formatDate }
