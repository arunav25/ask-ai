import type { Db } from '../storage/db.js'
import type { SqlValue } from '../storage/db.js'
import { type Interval, formatDate, parseDate, startOfLocalDay, addDays, daysBetween } from './policy.js'
import type { MetricId } from './types.js'

export const MAX_GROUPS = 500
export const MAX_RANGE_DAYS = 366

interface MetricDef {
  table: string
  dateColumn: string
  value: 'count' | 'sum:amount_cents'
  /** filter key -> column */
  filters: Record<string, string>
  /** groupBy key -> column */
  groupings: Record<string, string>
}

/** Allowlist. Only these fragments ever reach SQL. Values are always bound parameters. */
export const REPORT_METRICS: Record<MetricId, MetricDef> = {
  tickets: {
    table: 'tickets',
    dateColumn: 'created_at',
    value: 'count',
    filters: { status: 'status', priority: 'priority', ownerId: 'owner_id', contactId: 'contact_id' },
    groupings: { status: 'status', priority: 'priority', ownerId: 'owner_id' },
  },
  leads: {
    table: 'leads',
    dateColumn: 'created_at',
    value: 'count',
    filters: { status: 'status', campaignId: 'campaign_id', ownerId: 'owner_id', source: 'source' },
    groupings: { status: 'status', campaignId: 'campaign_id', ownerId: 'owner_id', source: 'source' },
  },
  tasks: {
    table: 'tasks',
    dateColumn: 'created_at',
    value: 'count',
    filters: { status: 'status', ownerId: 'owner_id' },
    groupings: { status: 'status', ownerId: 'owner_id' },
  },
  invoices_amount: {
    table: 'invoices',
    dateColumn: 'created_at',
    value: 'sum:amount_cents',
    filters: { status: 'status', contactId: 'contact_id' },
    groupings: { status: 'status', contactId: 'contact_id' },
  },
  appointments: {
    table: 'appointments',
    dateColumn: 'starts_at',
    value: 'count',
    filters: { status: 'status', repId: 'rep_id' },
    groupings: { status: 'status', repId: 'rep_id' },
  },
}

export type FilterValue = string | number | boolean
export interface ReportDef {
  metric: MetricId
  filters: Record<string, FilterValue>
  /** Local dates, both inclusive. */
  from: string
  to: string
  groupBy: string | null
}
export interface ReportResult {
  rows: { key: string | null; value: number }[]
  total: number
  truncated: boolean
  range: Interval
}

export class ReportDefError extends Error {
  constructor(
    readonly reason: 'invalid_field' | 'invalid_range',
    message: string,
    readonly path: string,
  ) {
    super(message)
  }
}

/** Throws ReportDefError. Checks metric fields and the date range. */
export function validateDef(def: ReportDef): void {
  const m = REPORT_METRICS[def.metric]
  for (const k of Object.keys(def.filters)) {
    if (!(k in m.filters)) throw new ReportDefError('invalid_field', `filter "${k}" is not allowed for metric ${def.metric}`, `filters.${k}`)
  }
  if (def.groupBy !== null && !(def.groupBy in m.groupings)) {
    throw new ReportDefError('invalid_field', `groupBy "${def.groupBy}" is not allowed for metric ${def.metric}`, 'groupBy')
  }
  validateRange(def.from, def.to)
}

export function validateRange(from: string, to: string): void {
  const f = parseDateStrict(from, 'from')
  const t = parseDateStrict(to, 'to')
  const days = daysBetween(f, t)
  if (days < 0) throw new ReportDefError('invalid_range', 'from must not be after to', 'from')
  if (days + 1 > MAX_RANGE_DAYS) throw new ReportDefError('invalid_range', `range is longer than ${MAX_RANGE_DAYS} days`, 'to')
}

function parseDateStrict(s: string, path: string) {
  try {
    const d = parseDate(s)
    if (formatDate(addDays(d, 0)) !== s) throw new Error('bad')
    return d
  } catch {
    throw new ReportDefError('invalid_range', `${path} is not a valid date`, path)
  }
}

/** Local days [from, to] inclusive become [start of from, start of to+1) in the zone. */
export function rangeOf(from: string, to: string, tz: string): Interval {
  return {
    start: startOfLocalDay(parseDate(from), tz).toISOString(),
    end: startOfLocalDay(addDays(parseDate(to), 1), tz).toISOString(),
  }
}

export function runReport(db: Db, workspaceId: string, tz: string, def: ReportDef): ReportResult {
  validateDef(def)
  const m = REPORT_METRICS[def.metric]
  const range = rangeOf(def.from, def.to, tz)
  const valueSql = m.value === 'count' ? 'COUNT(*)' : 'COALESCE(SUM(amount_cents), 0)'
  const where = [`workspace_id = ?`, `${m.dateColumn} >= ?`, `${m.dateColumn} < ?`]
  const params: SqlValue[] = [workspaceId, range.start, range.end]
  for (const k of Object.keys(def.filters).sort()) {
    const v = def.filters[k] as FilterValue
    where.push(`${m.filters[k]} = ?`)
    params.push(typeof v === 'boolean' ? (v ? 1 : 0) : v)
  }
  const base = `FROM ${m.table} WHERE ${where.join(' AND ')}`
  const total = db.get<{ v: number }>(`SELECT ${valueSql} AS v ${base}`, ...params)?.v ?? 0
  if (def.groupBy === null) return { rows: [{ key: null, value: total }], total, truncated: false, range }
  const col = m.groupings[def.groupBy]
  const rows = db.all<{ k: string | null; v: number }>(
    `SELECT ${col} AS k, ${valueSql} AS v ${base} GROUP BY ${col} ORDER BY v DESC, k LIMIT ?`,
    ...params,
    MAX_GROUPS + 1,
  )
  const truncated = rows.length > MAX_GROUPS
  return { rows: rows.slice(0, MAX_GROUPS).map((r) => ({ key: r.k, value: r.v })), total, truncated, range }
}

export function comparePeriods(
  current: ReportResult,
  previous: ReportResult,
): { absolute: number; percent: number | null; baselineZero: boolean } {
  const absolute = current.total - previous.total
  if (previous.total === 0) return { absolute, percent: null, baselineZero: true }
  return { absolute, percent: Math.round((absolute / previous.total) * 10_000) / 100, baselineZero: false }
}

/** The equal-length period directly before [from, to]. */
export function precedingPeriod(from: string, to: string): { from: string; to: string } {
  const len = daysBetween(parseDate(from), parseDate(to)) + 1
  return { from: formatDate(addDays(parseDate(from), -len)), to: formatDate(addDays(parseDate(from), -1)) }
}
