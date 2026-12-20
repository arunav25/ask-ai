import { describe, expect, it } from 'vitest'
import { compareCatalog } from '../../src/registry/catalogCheck.js'
import { loadDescriptors } from '../../src/registry/loader.js'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'
import type { Effect } from '../../src/registry/index.js'
import { harness } from './support.js'

const IDS = ['M47', 'M48', 'M49', 'M50'].flatMap((m) => Array.from({ length: 10 }, (_, i) => `${m}.A${String(i + 1).padStart(2, '0')}`))
const DESTRUCTIVE = ['M48.A06', 'M48.A07', 'M49.A06', 'M49.A10']
const EXTERNAL = ['M47.A08', 'M48.A01', 'M50.A09', 'M50.A10']

describe('M47-M50 registration', () => {
  it('registers all 40 ids exactly once with TODO.md names', async () => {
    const descriptors = await loadDescriptors()
    const all = descriptors.flatMap((m) => m.actions.map((a) => a.id))
    for (const id of IDS) expect(all.filter((x) => x === id), id).toHaveLength(1)
    const report = compareCatalog(readTodoCatalog(), descriptors, 'partial')
    expect(report.ok).toBe(true)
    expect(report.duplicates).toEqual([])
    expect(report.nameMismatches.filter((n) => IDS.includes(n.id))).toEqual([])
    for (const m of report.modules.filter((x) => ['M47', 'M48', 'M49', 'M50'].includes(x.id))) expect(m.missing).toEqual([])
  })
  it('declares destructive and external effects so confirmation can trigger', async () => {
    const h = await harness()
    const effects = (id: string): readonly Effect[] => h.registry.get(id)?.summary.effects ?? []
    for (const id of DESTRUCTIVE) expect(effects(id), id).toEqual(['destructive'])
    for (const id of EXTERNAL) expect(effects(id), id).toEqual(['external'])
    const reads = ['M47.A02', 'M47.A03', 'M47.A10', 'M48.A02', 'M48.A03', 'M48.A09', 'M48.A10', 'M49.A02', 'M49.A03', 'M49.A09', 'M50.A02', 'M50.A03', 'M50.A07', 'M50.A08']
    for (const id of reads) expect(effects(id), id).toEqual(['read'])
    for (const id of IDS.filter((x) => ![...DESTRUCTIVE, ...EXTERNAL, ...reads].includes(x))) expect(effects(id), id).toEqual(['write'])
  })
  it('keeps every action schema under the size warning limit', async () => {
    const h = await harness()
    for (const id of IDS) expect(JSON.stringify(h.registry.describe([id]).found[0]?.inputSchema).length, id).toBeLessThan(1500)
  })
  it('read actions never write, audit rows included', async () => {
    const h = await harness()
    const before = h.db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM audit_events) + (SELECT SUM(version) FROM users) + (SELECT SUM(version) FROM tickets) + (SELECT SUM(version) FROM teams) + (SELECT SUM(version) FROM reports) AS n')
    await h.ok('M47.A02', { ticketId: 'tk-001' })
    await h.ok('M47.A03', {})
    await h.ok('M47.A10', { ticketId: 'tk-001' })
    await h.ok('M48.A02', { userId: 'u-rep-ana' })
    await h.ok('M48.A03', {})
    await h.ok('M48.A09', { userId: 'u-rep-ana' })
    await h.ok('M48.A10', { userId: 'u-rep-ana' })
    await h.ok('M49.A02', { teamId: 'team-sales' })
    await h.ok('M49.A03', {})
    await h.ok('M49.A09', { teamId: 'team-sales' })
    await h.ok('M50.A02', { reportId: 'rpt-open-invoices' })
    await h.ok('M50.A03', {})
    await h.ok('M50.A07', { reportId: 'rpt-open-invoices' })
    await h.ok('M50.A08', { reportId: 'rpt-open-invoices' })
    expect(h.db.get('SELECT (SELECT COUNT(*) FROM audit_events) + (SELECT SUM(version) FROM users) + (SELECT SUM(version) FROM tickets) + (SELECT SUM(version) FROM teams) + (SELECT SUM(version) FROM reports) AS n')).toEqual(before)
  })
  it('every write action leaves an audit row', async () => {
    const h = await harness()
    await h.ok('M47.A07', { ticketId: 'tk-001', body: 'n' })
    await h.ok('M49.A08', { teamId: 'team-support', strategy: 'least_loaded', expectedVersion: 1 })
    await h.ok('M50.A06', { reportId: 'rpt-open-invoices', groupBy: 'status', expectedVersion: 1 })
    expect(h.rows<{ action_id: string }>('SELECT action_id FROM audit_events WHERE request_id LIKE ?', 'req-%').map((r) => r.action_id)).toEqual(['M47.A07', 'M49.A08', 'M50.A06'])
  })
})
