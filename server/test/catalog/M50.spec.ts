import { beforeEach, describe, expect, it } from 'vitest'
import { BATCH_H_FIXTURES } from '../../src/storage/fixtures/batchH.js'
import { type Harness, OTHER_WS, asUser, expectPath, expectReason, harness } from './support.js'

let h: Harness
beforeEach(async () => {
  h = await harness()
})

// Local window for 2025-12-29..2026-01-04 in America/New_York, written by hand.
const WEEK = "created_at >= '2025-12-29T05:00:00.000Z' AND created_at < '2026-01-05T05:00:00.000Z'"
const byKey = (rows: Array<{ key: string | null; value: number }>) => Object.fromEntries(rows.map((r) => [r.key, r.value]))

describe('M50 reports: smoke', () => {
  it('A01 saves a report definition', async () => {
    const out = await h.ok('M50.A01', { name: 'High tickets', metric: 'tickets', filters: { priority: 'high' }, from: '2025-12-01', to: '2025-12-31', groupBy: 'status' })
    expect(out).toMatchObject({ metric: 'tickets', filters: { priority: 'high' }, groupBy: 'status', version: 1 })
    expect(h.row('SELECT metric, filters, date_from, date_to FROM reports WHERE id = ?', out.id)).toEqual({ metric: 'tickets', filters: '{"priority":"high"}', date_from: '2025-12-01', date_to: '2025-12-31' })
  })
  it('A02 reads a definition with export and schedule counts', async () => {
    expect(await h.ok('M50.A02', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus })).toMatchObject({ groupBy: 'status', from: '2025-12-29', exportCount: 1, scheduleCount: 0, lastExportId: 'rex-001', lastScheduleId: null })
  })
  it('A03 lists reports and filters by name', async () => {
    expect((await h.ok('M50.A03', {})).total).toBe(4)
    expect((await h.ok('M50.A03', { q: 'invoice' })).items.map((r: { id: string }) => r.id)).toEqual(['rpt-open-invoices'])
    expect(await h.ok('M50.A03', { q: 'nothing like this' })).toEqual({ items: [], total: 0 })
  })
  it('A04 replaces filters and the run follows', async () => {
    const id = BATCH_H_FIXTURES.reports.ticketsByStatus
    const out = await h.ok('M50.A04', { reportId: id, filters: { priority: 'high' }, expectedVersion: 1 })
    expect(out.filters).toEqual({ priority: 'high' })
    expect(h.row('SELECT filters FROM reports WHERE id = ?', id)).toEqual({ filters: '{"priority":"high"}' })
    const run = await h.ok('M50.A07', { reportId: id })
    expect(run.total).toBe(h.count(`SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = 'default' AND priority = 'high' AND ${WEEK}`))
    expectReason(await h.err('M50.A04', { reportId: id, filters: { ownerId: 'x', color: 'red' }, expectedVersion: 2 }), 'invalid_field')
  })
  it('A05 sets the date range and the run follows', async () => {
    const id = BATCH_H_FIXTURES.reports.ticketsByStatus
    await h.ok('M50.A05', { reportId: id, from: '2026-01-05', to: '2026-01-05', expectedVersion: 1 })
    expect(h.row('SELECT date_from AS f, date_to AS t FROM reports WHERE id = ?', id)).toEqual({ f: '2026-01-05', t: '2026-01-05' })
    // Local Monday 2026-01-05 is [05:00Z, next 05:00Z). tk-sla-breached sits exactly on the start edge.
    const run = await h.ok('M50.A07', { reportId: id })
    expect(run.total).toBe(h.count("SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = 'default' AND created_at >= '2026-01-05T05:00:00.000Z' AND created_at < '2026-01-06T05:00:00.000Z'"))
    expect(run.total).toBe(3)
    expectReason(await h.err('M50.A05', { reportId: id, from: '2026-01-06', to: '2026-01-05', expectedVersion: 2 }), 'invalid_range')
    expectReason(await h.err('M50.A05', { reportId: id, from: '2024-01-01', to: '2026-01-05', expectedVersion: 2 }), 'invalid_range')
    expectReason(await h.err('M50.A05', { reportId: id, from: '2026-02-30', to: '2026-03-05', expectedVersion: 2 }), 'invalid_range')
  })
  it('A06 sets and clears grouping', async () => {
    const id = BATCH_H_FIXTURES.reports.ticketsByStatus
    expect((await h.ok('M50.A06', { reportId: id, groupBy: 'priority', expectedVersion: 1 })).groupBy).toBe('priority')
    expect(h.row('SELECT group_by AS g FROM reports WHERE id = ?', id)).toEqual({ g: 'priority' })
    expect((await h.ok('M50.A06', { reportId: id, groupBy: null, expectedVersion: 2 })).groupBy).toBeNull()
    const f = await h.err('M50.A06', { reportId: id, groupBy: 'subject', expectedVersion: 3 })
    expectReason(f, 'invalid_field')
  })
  it('A07 tickets by status equal the stored records', async () => {
    const run = await h.ok('M50.A07', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus })
    const sql = h.rows<{ status: string; n: number }>(`SELECT status, COUNT(*) AS n FROM tickets WHERE workspace_id = 'default' AND ${WEEK} GROUP BY status`)
    expect(byKey(run.rows)).toEqual(Object.fromEntries(sql.map((r) => [r.status, r.n])))
    expect(byKey(run.rows)).toEqual({ open: 2, pending: 2, in_progress: 2, resolved: 1 })
    expect(run.total).toBe(7)
    expect(run.range).toEqual({ start: '2025-12-29T05:00:00.000Z', end: '2026-01-05T05:00:00.000Z' })
  })
  it('A07 leads by campaign respect the local week edges', async () => {
    const run = await h.ok('M50.A07', { reportId: BATCH_H_FIXTURES.reports.leadsByCampaign })
    const sql = h.rows<{ campaign_id: string; n: number }>(`SELECT campaign_id, COUNT(*) AS n FROM leads WHERE ${WEEK} GROUP BY campaign_id`)
    expect(byKey(run.rows)).toEqual(Object.fromEntries(sql.map((r) => [r.campaign_id, r.n])))
    // lead-j4-edge-start is in. lead-j4-edge-end (exactly 05:00Z on Monday) is out.
    expect(run.total).toBe(h.count("SELECT COUNT(*) AS n FROM leads WHERE id LIKE 'lead-j4-%' AND id NOT IN ('lead-j4-edge-end','lead-j4-before','lead-j4-after')"))
  })
  it('A07 sums invoice amounts and counts tasks by owner', async () => {
    const inv = await h.ok('M50.A07', { reportId: BATCH_H_FIXTURES.reports.openInvoices })
    expect(inv.total).toBe(h.count("SELECT SUM(amount_cents) AS n FROM invoices WHERE status = 'open' AND created_at >= '2025-11-01' AND created_at < '2025-12-01'"))
    expect(inv.total).toBeGreaterThan(0)
    const tasks = await h.ok('M50.A07', { reportId: BATCH_H_FIXTURES.reports.tasksByOwner })
    const sqlTasks = h.rows<{ owner_id: string; n: number }>("SELECT owner_id, COUNT(*) AS n FROM tasks WHERE created_at >= '2026-01-05' AND created_at < '2026-01-06' GROUP BY owner_id")
    expect(byKey(tasks.rows)).toEqual(Object.fromEntries(sqlTasks.map((r) => [r.owner_id, r.n])))
    expect(tasks.total).toBe(sqlTasks.reduce((a, r) => a + r.n, 0))
    expect(tasks.total).toBeGreaterThan(0)
  })
  it('A07 runs an ad hoc definition and returns empty results', async () => {
    const adhoc = await h.ok('M50.A07', { metric: 'appointments', from: '2025-12-01', to: '2026-01-31', groupBy: 'status' })
    expect(adhoc.reportId).toBeNull()
    expect(adhoc.total).toBe(h.count('SELECT COUNT(*) AS n FROM appointments'))
    expect(await h.ok('M50.A07', { metric: 'tickets', from: '2020-01-01', to: '2020-01-31', groupBy: 'status' })).toMatchObject({ rows: [], total: 0 })
    expect(await h.ok('M50.A07', { metric: 'tickets', from: '2020-01-01', to: '2020-01-31' })).toMatchObject({ rows: [{ key: null, value: 0 }], total: 0 })
  })
  it('A08 compares with the preceding period and with a zero baseline', async () => {
    const out = await h.ok('M50.A08', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus })
    expect(out.previous).toMatchObject({ from: '2025-12-22', to: '2025-12-28' })
    const prev = h.count("SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = 'default' AND created_at >= '2025-12-22T05:00:00.000Z' AND created_at < '2025-12-29T05:00:00.000Z'")
    expect(out.previous.total).toBe(prev)
    expect(out.current.total).toBe(7)
    expect(out.delta).toEqual({ absolute: 7 - prev, percent: Math.round(((7 - prev) / prev) * 10_000) / 100, baselineZero: false })
    const zero = await h.ok('M50.A08', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus, previous: { from: '2020-01-01', to: '2020-01-07' } })
    expect(zero.delta).toEqual({ absolute: 7, percent: null, baselineZero: true })
    expectReason(await h.err('M50.A08', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus, previous: { from: '2020-02-01', to: '2020-01-07' } }), 'invalid_range')
  })
  it('A09 stores a simulated export snapshot and writes no email', async () => {
    const emails = h.count('SELECT COUNT(*) AS n FROM emails')
    const json = await h.ok('M50.A09', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus, format: 'json', idempotencyKey: 'e1' })
    expect(json).toMatchObject({ rowCount: 4, format: 'json', deduplicated: false })
    const snap = JSON.parse(h.row<{ snapshot: string }>('SELECT snapshot FROM report_exports WHERE id = ?', json.id)!.snapshot)
    expect(snap.total).toBe(7)
    expect(snap.rows).toHaveLength(4)
    expect(await h.ok('M50.A09', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus, format: 'json', idempotencyKey: 'e1' })).toMatchObject({ id: json.id, deduplicated: true })
    expectReason(await h.err('M50.A09', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus, format: 'csv', idempotencyKey: 'e1' }), 'idempotency_mismatch')
    const csv = await h.ok('M50.A09', { reportId: BATCH_H_FIXTURES.reports.ticketsByStatus, format: 'csv' })
    expect(h.row<{ snapshot: string }>('SELECT snapshot FROM report_exports WHERE id = ?', csv.id)!.snapshot.startsWith('key,value\n')).toBe(true)
    expect(h.count("SELECT COUNT(*) AS n FROM report_exports WHERE report_id = 'rpt-tickets-by-status'")).toBe(3)
    expect(h.count('SELECT COUNT(*) AS n FROM emails')).toBe(emails)
  })
  it('A10 stores a simulated schedule with normalised recipients', async () => {
    const out = await h.ok('M50.A10', { reportId: BATCH_H_FIXTURES.reports.openInvoices, cadence: 'weekly', recipients: ['B@example.com', 'a@example.com', 'b@example.com'], idempotencyKey: 's1' })
    expect(out).toMatchObject({ status: 'simulated', recipients: ['a@example.com', 'b@example.com'], deduplicated: false })
    expect(h.row('SELECT cadence, recipients, status FROM report_schedules WHERE id = ?', out.id)).toEqual({ cadence: 'weekly', recipients: '["a@example.com","b@example.com"]', status: 'simulated' })
    expect(await h.ok('M50.A10', { reportId: BATCH_H_FIXTURES.reports.openInvoices, cadence: 'weekly', recipients: ['a@example.com', 'b@example.com'], idempotencyKey: 's1' })).toMatchObject({ id: out.id, deduplicated: true })
    expectReason(await h.err('M50.A10', { reportId: BATCH_H_FIXTURES.reports.openInvoices, cadence: 'daily', recipients: ['a@example.com'], idempotencyKey: 's1' }), 'idempotency_mismatch')
    expect(h.count("SELECT COUNT(*) AS n FROM report_schedules WHERE idempotency_key = 's1'")).toBe(1)
  })
})

describe('M50 reports: invalid input and errors', () => {
  const id = 'rpt-open-invoices'
  const bad: Array<[string, unknown, string]> = [
    ['M50.A01', { name: 'X', metric: 'revenue', from: '2025-01-01', to: '2025-01-02' }, 'metric'],
    ['M50.A02', {}, 'reportId'],
    ['M50.A03', { offset: -1 }, 'offset'],
    ['M50.A04', { reportId: id, filters: { status: ['open'] }, expectedVersion: 1 }, 'filters.status'],
    ['M50.A05', { reportId: id, from: '01/02/2025', to: '2025-01-02', expectedVersion: 1 }, 'from'],
    ['M50.A06', { reportId: id, expectedVersion: 1 }, 'groupBy'],
    ['M50.A07', { metric: 'nope' }, 'metric'],
    ['M50.A08', { reportId: id, previous: { from: '2025-01-01' } }, 'previous.to'],
    ['M50.A09', { reportId: id, format: 'xlsx' }, 'format'],
    ['M50.A10', { reportId: id, cadence: 'daily', recipients: ['ok@example.com', 'broken'] }, 'recipients.1'],
  ]
  it.each(bad)('%s rejects bad input with a field path', async (action, input, path) => {
    expectPath(await h.err(action, input), path)
  })
  it('A10 limits recipients to 1..10', async () => {
    expectPath(await h.err('M50.A10', { reportId: id, cadence: 'daily', recipients: [] }), 'recipients')
    expectPath(await h.err('M50.A10', { reportId: id, cadence: 'daily', recipients: Array.from({ length: 11 }, (_, i) => `u${i}@example.com`) }), 'recipients')
  })
  it('A01 gives a field path for a disallowed filter, grouping and range', async () => {
    const base = { name: 'X', metric: 'tasks', from: '2026-01-01', to: '2026-01-31' }
    const f1 = await h.err('M50.A01', { ...base, filters: { priority: 'high' } })
    expectReason(f1, 'invalid_field')
    expect(h.count("SELECT COUNT(*) AS n FROM reports WHERE name = 'X'")).toBe(0)
    expectReason(await h.err('M50.A01', { ...base, groupBy: 'title' }), 'invalid_field')
    expectReason(await h.err('M50.A01', { ...base, from: '2026-02-01' }), 'invalid_range')
  })
  it('A07 needs exactly one of reportId or an inline definition', async () => {
    expectReason(await h.err('M50.A07', {}), 'invalid_field')
    expectReason(await h.err('M50.A07', { reportId: id, metric: 'tasks' }), 'invalid_field')
    expectReason(await h.err('M50.A07', { metric: 'tasks', from: '2026-01-01' }), 'invalid_field')
  })
  it.each(['M50.A02', 'M50.A07', 'M50.A08'])('%s gives not-found for an unknown report', async (action) => {
    expectReason(await h.err(action, { reportId: 'rpt-missing' }), 'not_found')
  })
  it.each([
    ['M50.A04', { filters: {}, expectedVersion: 1 }],
    ['M50.A05', { from: '2026-01-01', to: '2026-01-02', expectedVersion: 1 }],
    ['M50.A06', { groupBy: null, expectedVersion: 1 }],
    ['M50.A09', { format: 'csv' }],
    ['M50.A10', { cadence: 'daily', recipients: ['a@example.com'] }],
  ])('%s gives not-found for an unknown report', async (action, rest) => {
    expectReason(await h.err(action, { reportId: 'rpt-missing', ...rest }), 'not_found')
  })
  it('a stale version gives a version conflict', async () => {
    await h.ok('M50.A06', { reportId: id, groupBy: 'status', expectedVersion: 1 })
    expectReason(await h.err('M50.A04', { reportId: id, filters: {}, expectedVersion: 1 }), 'version_conflict')
  })
  it('keeps workspaces apart', async () => {
    expectReason(await h.err('M50.A02', { reportId: 'rpt-other-1' }), 'not_found')
    expect((await h.ok('M50.A03', {})).total).toBe(4)
    expect((await h.ok('M50.A03', {}, { workspace: OTHER_WS })).total).toBe(1)
    // The other workspace has one ticket, created before its report range.
    expect((await h.ok('M50.A07', { metric: 'tickets', from: '2025-12-01', to: '2026-01-31' }, { workspace: OTHER_WS })).total).toBe(1)
  })
  it('only managers and admins write reports, and any user can read them', async () => {
    const rep = { actor: asUser('u-rep-ana', 'rep') }
    expectReason(await h.err('M50.A09', { reportId: id, format: 'csv' }, rep), 'forbidden')
    expect((await h.ok('M50.A07', { reportId: id }, rep)).total).toBeGreaterThan(0)
    expect(h.count('SELECT COUNT(*) AS n FROM report_exports')).toBe(1)
  })
  it('filter values are bound, never concatenated', async () => {
    const out = await h.ok('M50.A07', { metric: 'tickets', filters: { status: "open' OR '1'='1" }, from: '2025-12-01', to: '2026-01-31' })
    expect(out.total).toBe(0)
  })
})
