import { z } from 'zod'
import { REPORT_METRIC_IDS, EXPORT_FORMATS, SCHEDULE_CADENCES, type Report } from '../domain/types.js'
import {
  type FilterValue,
  type ReportDef,
  ReportDefError,
  type ReportResult,
  comparePeriods,
  precedingPeriod,
  runReport,
  validateDef,
  validateRange,
} from '../domain/reportEngine.js'
import { type HCtx, expectedVersion, fail, likeTerm, pageInput, requirePermission, safeJson, writeAudit } from './kit.js'

const id = z.string().min(1).max(64)
const metric = z.enum(REPORT_METRIC_IDS)
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.')
const filters = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
const groupBy = z.string().min(1).max(40)
const idem = z.string().min(1).max(100).optional()
const SNAPSHOT_ROWS = 200
const SNAPSHOT_BYTES = 64 * 1024

export const reportOut = z.object({ id: z.string(), name: z.string(), metric, filters, from: z.string(), to: z.string(), groupBy: z.string().nullable(), version: z.number() })
const toReport = (r: Report): z.infer<typeof reportOut> => ({
  id: r.id,
  name: r.name,
  metric: r.metric,
  filters: safeJson<Record<string, FilterValue>>(r.filters, {}),
  from: r.dateFrom,
  to: r.dateTo,
  groupBy: r.groupBy,
  version: r.version,
})

function getReport(h: HCtx, reportId: string): Report {
  const r = h.repos.reports.get(reportId)
  if (!r) fail('not_found', `Report ${reportId} was not found.`, { entity: 'report', id: reportId })
  return r
}
const defOf = (r: z.infer<typeof reportOut>): ReportDef => ({ metric: r.metric, filters: r.filters, from: r.from, to: r.to, groupBy: r.groupBy })

/** Maps engine errors to typed action errors with a field path. */
function check(def: ReportDef): void {
  try {
    validateDef(def)
  } catch (e) {
    if (e instanceof ReportDefError) fail(e.reason, e.message, { path: e.path })
    throw e
  }
}
function checkRange(from: string, to: string, path: string): void {
  try {
    validateRange(from, to)
  } catch (e) {
    if (e instanceof ReportDefError) fail(e.reason, e.message, { path: path || e.path })
    throw e
  }
}
const run = (h: HCtx, def: ReportDef): ReportResult => runReport(h.ctx.storage, h.ctx.workspace.id, h.tz, def)

// M50.A01
export const createInput = z.object({ name: z.string().trim().min(1).max(100), metric, filters: filters.default({}), from: date, to: date, groupBy: groupBy.optional() })
export function createReport(i: z.output<typeof createInput>, h: HCtx): z.infer<typeof reportOut> {
  requirePermission(h, 'reports.manage')
  check({ metric: i.metric, filters: i.filters, from: i.from, to: i.to, groupBy: i.groupBy ?? null })
  const r = h.repos.reports.insert({ name: i.name, metric: i.metric, filters: JSON.stringify(i.filters), dateFrom: i.from, dateTo: i.to, groupBy: i.groupBy ?? null })
  writeAudit(h, { entityType: 'report', entityId: r.id, summary: { metric: r.metric } })
  return toReport(r)
}

// M50.A02
export const getInput = z.object({ reportId: id })
export const getOutput = reportOut.extend({ exportCount: z.number(), scheduleCount: z.number(), lastExportId: z.string().nullable(), lastScheduleId: z.string().nullable() })
export function getReportDef(i: z.output<typeof getInput>, h: HCtx): z.infer<typeof getOutput> {
  requirePermission(h, 'reports.read')
  const r = getReport(h, i.reportId)
  const exports = h.repos.reportExports.list({ where: { reportId: r.id }, orderBy: 'createdAt' })
  const schedules = h.repos.reportSchedules.list({ where: { reportId: r.id }, orderBy: 'createdAt' })
  return { ...toReport(r), exportCount: exports.length, scheduleCount: schedules.length, lastExportId: exports.at(-1)?.id ?? null, lastScheduleId: schedules.at(-1)?.id ?? null }
}

// M50.A03
export const listInput = z.object({ q: z.string().trim().min(1).max(100).optional(), ...pageInput })
export const listOutput = z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), metric, from: z.string(), to: z.string(), groupBy: z.string().nullable() })), total: z.number() })
export function listReports(i: z.output<typeof listInput>, h: HCtx): z.infer<typeof listOutput> {
  requirePermission(h, 'reports.read')
  const where = ['workspace_id = ?']
  const params: (string | number)[] = [h.ctx.workspace.id]
  if (i.q) {
    where.push("name LIKE ? ESCAPE '\\'")
    params.push(likeTerm(i.q))
  }
  const w = where.join(' AND ')
  const total = h.ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM reports WHERE ${w}`, ...params)?.n ?? 0
  const rows = h.ctx.storage.all<{ id: string; name: string; metric: z.infer<typeof metric>; date_from: string; date_to: string; group_by: string | null }>(
    `SELECT id, name, metric, date_from, date_to, group_by FROM reports WHERE ${w} ORDER BY name, id LIMIT ? OFFSET ?`,
    ...params,
    i.limit,
    i.offset,
  )
  return { total, items: rows.map((r) => ({ id: r.id, name: r.name, metric: r.metric, from: r.date_from, to: r.date_to, groupBy: r.group_by })) }
}

// M50.A04 to A06
export const filtersInput = z.object({ reportId: id, filters, expectedVersion })
export function updateFilters(i: z.output<typeof filtersInput>, h: HCtx): z.infer<typeof reportOut> {
  requirePermission(h, 'reports.manage')
  const r = getReport(h, i.reportId)
  check({ ...defOf(toReport(r)), filters: i.filters })
  const next = h.repos.reports.update(r.id, i.expectedVersion, { filters: JSON.stringify(i.filters) })
  writeAudit(h, { entityType: 'report', entityId: r.id, summary: { change: 'filters' } })
  return toReport(next)
}
export const rangeInput = z.object({ reportId: id, from: date, to: date, expectedVersion })
export function setRange(i: z.output<typeof rangeInput>, h: HCtx): z.infer<typeof reportOut> {
  requirePermission(h, 'reports.manage')
  const r = getReport(h, i.reportId)
  checkRange(i.from, i.to, 'from')
  const next = h.repos.reports.update(r.id, i.expectedVersion, { dateFrom: i.from, dateTo: i.to })
  writeAudit(h, { entityType: 'report', entityId: r.id, summary: { from: i.from, to: i.to } })
  return toReport(next)
}
export const groupingInput = z.object({ reportId: id, groupBy: groupBy.nullable(), expectedVersion })
export function setGrouping(i: z.output<typeof groupingInput>, h: HCtx): z.infer<typeof reportOut> {
  requirePermission(h, 'reports.manage')
  const r = getReport(h, i.reportId)
  check({ ...defOf(toReport(r)), groupBy: i.groupBy })
  const next = h.repos.reports.update(r.id, i.expectedVersion, { groupBy: i.groupBy })
  writeAudit(h, { entityType: 'report', entityId: r.id, summary: { groupBy: i.groupBy } })
  return toReport(next)
}

// M50.A07
const resultOut = z.object({
  rows: z.array(z.object({ key: z.string().nullable(), value: z.number() })),
  total: z.number(),
  truncated: z.boolean(),
  range: z.object({ start: z.string(), end: z.string() }),
})
export const runInput = z.object({
  reportId: id.optional().describe('A saved report. Or give metric, from and to for an ad hoc run.'),
  metric: metric.optional(),
  filters: filters.optional(),
  from: date.optional(),
  to: date.optional(),
  groupBy: groupBy.optional(),
})
export const runOutput = resultOut.extend({ reportId: z.string().nullable(), metric, from: z.string(), to: z.string(), groupBy: z.string().nullable() })
export function runReportAction(i: z.output<typeof runInput>, h: HCtx): z.infer<typeof runOutput> {
  requirePermission(h, 'reports.read')
  let def: ReportDef
  if (i.reportId) {
    if (i.metric || i.filters || i.from || i.to || i.groupBy) fail('invalid_field', 'Give reportId or an inline definition, not both.', { path: 'reportId' })
    def = defOf(toReport(getReport(h, i.reportId)))
  } else {
    if (!i.metric) fail('invalid_field', 'Give reportId or metric.', { path: 'metric' })
    if (!i.from) fail('invalid_field', 'from is required for an inline run.', { path: 'from' })
    if (!i.to) fail('invalid_field', 'to is required for an inline run.', { path: 'to' })
    def = { metric: i.metric, filters: i.filters ?? {}, from: i.from, to: i.to, groupBy: i.groupBy ?? null }
  }
  check(def)
  return { reportId: i.reportId ?? null, metric: def.metric, from: def.from, to: def.to, groupBy: def.groupBy, ...run(h, def) }
}

// M50.A08
export const compareInput = z.object({ reportId: id, previous: z.object({ from: date, to: date }).optional().describe('Defaults to the equal-length period before the report range.') })
export const compareOutput = z.object({
  reportId: z.string(),
  current: resultOut,
  previous: resultOut.extend({ from: z.string(), to: z.string() }),
  delta: z.object({ absolute: z.number(), percent: z.number().nullable(), baselineZero: z.boolean() }),
})
export function compareReport(i: z.output<typeof compareInput>, h: HCtx): z.infer<typeof compareOutput> {
  requirePermission(h, 'reports.read')
  const rep = toReport(getReport(h, i.reportId))
  const def = defOf(rep)
  check(def)
  const prev = i.previous ?? precedingPeriod(def.from, def.to)
  checkRange(prev.from, prev.to, 'previous.from')
  const current = run(h, def)
  const before = run(h, { ...def, from: prev.from, to: prev.to })
  return { reportId: rep.id, current, previous: { ...before, from: prev.from, to: prev.to }, delta: comparePeriods(current, before) }
}

// M50.A09
export const exportInput = z.object({ reportId: id, format: z.enum(EXPORT_FORMATS), idempotencyKey: idem })
export const exportOutput = z.object({ id: z.string(), reportId: z.string(), format: z.enum(EXPORT_FORMATS), rowCount: z.number(), deduplicated: z.boolean() })
export function exportReport(i: z.output<typeof exportInput>, h: HCtx): z.infer<typeof exportOutput> {
  requirePermission(h, 'reports.manage')
  const r = getReport(h, i.reportId)
  if (i.idempotencyKey) {
    const prior = h.repos.reportExports.find({ reportId: r.id, idempotencyKey: i.idempotencyKey })
    if (prior) {
      if (prior.format !== i.format) fail('idempotency_mismatch', 'The idempotency key was used with another format.', { exportId: prior.id })
      return { id: prior.id, reportId: r.id, format: prior.format, rowCount: prior.rowCount, deduplicated: true }
    }
  }
  const def = defOf(toReport(r))
  const result = run(h, def)
  const rows = result.rows.slice(0, SNAPSHOT_ROWS)
  const text =
    i.format === 'json'
      ? JSON.stringify({ definition: def, total: result.total, rows })
      : ['key,value', ...rows.map((x) => `"${(x.key ?? 'total').replace(/"/g, '""')}",${x.value}`)].join('\n')
  // Simulated: a local snapshot record. No file or message leaves the machine.
  const e = h.repos.reportExports.insert({ reportId: r.id, format: i.format, rowCount: rows.length, snapshot: text.slice(0, SNAPSHOT_BYTES), idempotencyKey: i.idempotencyKey ?? null })
  writeAudit(h, { entityType: 'report_export', entityId: e.id, summary: { reportId: r.id, format: i.format, rows: rows.length } })
  return { id: e.id, reportId: r.id, format: e.format, rowCount: e.rowCount, deduplicated: false }
}

// M50.A10
export const scheduleInput = z.object({ reportId: id, cadence: z.enum(SCHEDULE_CADENCES), recipients: z.array(z.email()).min(1).max(10), idempotencyKey: idem })
export const scheduleOutput = z.object({ id: z.string(), reportId: z.string(), cadence: z.enum(SCHEDULE_CADENCES), recipients: z.array(z.string()), status: z.literal('simulated'), deduplicated: z.boolean() })
export function scheduleReport(i: z.output<typeof scheduleInput>, h: HCtx): z.infer<typeof scheduleOutput> {
  requirePermission(h, 'reports.manage')
  const r = getReport(h, i.reportId)
  const recipients = [...new Set(i.recipients.map((x) => x.toLowerCase()))].sort()
  if (i.idempotencyKey) {
    const prior = h.repos.reportSchedules.find({ reportId: r.id, idempotencyKey: i.idempotencyKey })
    if (prior) {
      if (prior.cadence !== i.cadence || prior.recipients !== JSON.stringify(recipients)) fail('idempotency_mismatch', 'The idempotency key was used for another schedule.', { scheduleId: prior.id })
      return { id: prior.id, reportId: r.id, cadence: prior.cadence, recipients, status: 'simulated', deduplicated: true }
    }
  }
  // Simulated: a local schedule record. Nothing is delivered.
  const s = h.repos.reportSchedules.insert({ reportId: r.id, cadence: i.cadence, recipients: JSON.stringify(recipients), status: 'simulated', idempotencyKey: i.idempotencyKey ?? null })
  writeAudit(h, { entityType: 'report_schedule', entityId: s.id, summary: { reportId: r.id, cadence: i.cadence, recipients: recipients.length } })
  return { id: s.id, reportId: r.id, cadence: s.cadence, recipients, status: 'simulated', deduplicated: false }
}
