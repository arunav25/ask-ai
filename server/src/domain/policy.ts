/**
 * Business rules from ENGINEERING.md in one place. Pure functions; the clock is always passed in.
 * Calendar math uses local dates in the workspace timezone, never 24 hour offsets.
 */
export const POLICY = {
  weekStart: 'monday',
  /** "More than 15 days overdue" means 16 or more whole local days. */
  overdueMoreThanDays: 15,
  reminderWindow: 'this_week',
  /** A rep with this many open tasks (or more) gets no new work. */
  overloadThreshold: 5,
  /** A plan that touches this many records (or more) needs confirmation. One place to change it. */
  bulkThreshold: 5,
  /** A confirmation is valid this long. */
  confirmationTtlMs: 900_000,
  /** A plan that touches more records than this is refused. */
  maxTargets: 50,
  /** If more than this share of the confirmed records is gone at approval, the preview is rebuilt. */
  scopeShrinkLimit: 0.5,
  /** A write whose arguments look like a filter has an unknown scope and needs confirmation. */
  unknownScopeArgPattern: /filter|query|all/i,
  previewExamples: 5,
  /** "Gone quiet" (J2) means no reply for at least this many whole local days after the first outreach. */
  quietDays: 3,
  /** J4: a lead that was never contacted has not replied, so it is included and reported as its own group. */
  neverContacted: 'include',
  /** J4: reps are picked from this team. */
  defaultAssignTeamId: 'team-sales',
  /** J4: one confirmed run assigns at most this many leads. Further leads are reported, not written. */
  maxFanOutLeads: 25,
} as const

/** Closed set of reasons a lead is left out or left unassigned. */
export const LEAD_REASONS = ['replied', 'booked', 'outside_window', 'wrong_campaign', 'not_quiet', 'no_eligible_rep', 'rep_overloaded'] as const
export type LeadReason = (typeof LEAD_REASONS)[number]
export const REASON_TEXT: Readonly<Record<LeadReason, string>> = {
  replied: 'The lead replied after our outreach.',
  booked: 'The lead has an active booking.',
  outside_window: 'The lead was created outside the requested time window.',
  wrong_campaign: 'The lead does not belong to the requested campaign.',
  not_quiet: 'The lead was contacted too recently to count as quiet.',
  no_eligible_rep: 'No rep is active and available, so the lead stays unassigned.',
  rep_overloaded: 'Every available rep is at the open-task limit, so the lead stays unassigned.',
}

/** Why a lead of a J4 fan-out got no owner. */
export type UnassignedReason = 'no_eligible_rep' | 'rep_overloaded' | 'over_cap' | 'skipped_by_guard'
export const UNASSIGNED_REASONS: readonly UnassignedReason[] = ['no_eligible_rep', 'rep_overloaded', 'over_cap', 'skipped_by_guard']
export const UNASSIGNED_TEXT: Readonly<Record<UnassignedReason, string>> = {
  no_eligible_rep: REASON_TEXT.no_eligible_rep,
  rep_overloaded: REASON_TEXT.rep_overloaded,
  over_cap: `One run assigns at most ${POLICY.maxFanOutLeads} leads, so the lead was not changed. Ask again for the rest.`,
  skipped_by_guard: 'A check stopped the change, so the lead was left unchanged.',
}

export type GateReason = 'destructive' | 'external' | 'bulk' | 'unknown_scope'
export interface ScopeStep {
  stepId: string
  actionId: string
  effects: readonly ('read' | 'write' | 'destructive' | 'external')[]
  /** Distinct "<module>:<id>" keys of the records this step changes. */
  targets: string[]
  /** The step changes records that cannot be listed before it runs. */
  unknownScope: boolean
  argNames: string[]
}
export interface ConfirmationPolicyCfg {
  bulkThreshold: number
  maxTargets: number
}
export interface Classification {
  needsConfirmation: boolean
  reasons: GateReason[]
  affectedCount: number
  overCap: boolean
}

/** Decides whether a plan needs confirmation. Pure. Repeated single-record steps count as one batch. */
export function classify(steps: readonly ScopeStep[], cfg: ConfirmationPolicyCfg = POLICY): Classification {
  const reasons = new Set<GateReason>()
  const affected = new Set<string>()
  let unknown = 0
  for (const s of steps) {
    if (s.effects.every((e) => e === 'read')) continue
    if (s.effects.includes('destructive')) reasons.add('destructive')
    if (s.effects.includes('external')) reasons.add('external')
    s.targets.forEach((t) => affected.add(t))
    if (s.targets.length === 0 || s.unknownScope) unknown++
    if (s.unknownScope) {
      const sensitive = s.effects.includes('destructive') || s.effects.includes('external')
      if (sensitive || s.argNames.some((n) => POLICY.unknownScopeArgPattern.test(n))) reasons.add('unknown_scope')
    }
  }
  const affectedCount = affected.size + unknown
  if (affectedCount >= cfg.bulkThreshold) reasons.add('bulk')
  return { needsConfirmation: reasons.size > 0, reasons: [...reasons], affectedCount, overCap: affectedCount > cfg.maxTargets }
}

export interface LocalDate {
  y: number
  m: number
  d: number
}
/** Half-open interval [start, end) of ISO UTC instants. */
export interface Interval {
  start: string
  end: string
}

const fmtCache = new Map<string, Intl.DateTimeFormat>()
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
    fmtCache.set(tz, f)
  }
  return f
}

function parts(instantMs: number, tz: string): { local: LocalDate; localMs: number } {
  const p: Record<string, number> = {}
  for (const x of formatter(tz).formatToParts(new Date(instantMs))) {
    if (x.type !== 'literal') p[x.type] = Number(x.value)
  }
  const local = { y: p.year ?? 0, m: p.month ?? 0, d: p.day ?? 0 }
  const localMs = Date.UTC(local.y, local.m - 1, local.d, p.hour ?? 0, p.minute ?? 0, p.second ?? 0)
  return { local, localMs }
}

export function localDateOf(instant: Date, tz: string): LocalDate {
  return parts(instant.getTime(), tz).local
}

export function addDays(d: LocalDate, n: number): LocalDate {
  const t = new Date(Date.UTC(d.y, d.m - 1, d.d + n))
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

export function daysBetween(from: LocalDate, to: LocalDate): number {
  return Math.round((Date.UTC(to.y, to.m - 1, to.d) - Date.UTC(from.y, from.m - 1, from.d)) / 86_400_000)
}

export function formatDate(d: LocalDate): string {
  return `${String(d.y).padStart(4, '0')}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`
}

export function parseDate(s: string): LocalDate {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) throw new Error(`invalid date: ${s}`)
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }
}

/** UTC instant of local 00:00 on the date (two pass offset solve, DST safe). */
export function startOfLocalDay(d: LocalDate, tz: string): Date {
  const wallMs = Date.UTC(d.y, d.m - 1, d.d)
  let guess = wallMs
  for (let i = 0; i < 3; i++) {
    const offset = parts(guess, tz).localMs - guess
    guess = wallMs - offset
  }
  return new Date(guess)
}

export function dayBounds(d: LocalDate, tz: string): Interval {
  return {
    start: startOfLocalDay(d, tz).toISOString(),
    end: startOfLocalDay(addDays(d, 1), tz).toISOString(),
  }
}

/** Monday-start week containing `now` in the zone, shifted by offsetWeeks. Half-open. */
export function weekBounds(now: Date, tz: string, offsetWeeks = 0): Interval {
  const today = localDateOf(now, tz)
  const dow = new Date(Date.UTC(today.y, today.m - 1, today.d)).getUTCDay() // 0 = Sunday
  const monday = addDays(today, -((dow + 6) % 7) + offsetWeeks * 7)
  return {
    start: startOfLocalDay(monday, tz).toISOString(),
    end: startOfLocalDay(addDays(monday, 7), tz).toISOString(),
  }
}

/** Whole local calendar days past the due date. Negative when not yet due. */
export function daysOverdue(dueDate: string, now: Date, tz: string): number {
  return daysBetween(parseDate(dueDate), localDateOf(now, tz))
}

export function isMoreThanDaysOverdue(
  dueDate: string,
  now: Date,
  tz: string,
  threshold: number = POLICY.overdueMoreThanDays,
): boolean {
  return daysOverdue(dueDate, now, tz) > threshold
}

export interface RepCandidate {
  userId: string
  active: boolean
  unavailable: boolean
  openTasks: number
}

/**
 * Least loaded eligible rep. Eligible = active, available and under the overload threshold.
 * Ties break on user id so the result is deterministic. Null when nobody is eligible.
 */
export function pickRep(cands: RepCandidate[], assignedThisRun: ReadonlyMap<string, number>): string | null {
  let best: { id: string; load: number } | null = null
  for (const c of cands) {
    if (!c.active || c.unavailable) continue
    const load = c.openTasks + (assignedThisRun.get(c.userId) ?? 0)
    if (load >= POLICY.overloadThreshold) continue
    if (!best || load < best.load || (load === best.load && c.userId < best.id)) best = { id: c.userId, load }
  }
  return best?.id ?? null
}
