import { describe, expect, it } from 'vitest'
import { BASELINE_ROLE, PERMISSIONS, ROLE_PERMISSIONS, can } from '../src/domain/access.js'
import { comparePeriods, precedingPeriod, rangeOf, runReport, validateDef } from '../src/domain/reportEngine.js'
import { SLA_POLICY, TICKET_TRANSITIONS, slaStatus } from '../src/domain/support.js'
import { TICKET_STATUSES, USER_ROLES } from '../src/domain/types.js'
import { fixedClock, sequentialIds } from '../src/runtime.js'
import type { Db } from '../src/storage/db.js'
import { createRepos } from '../src/storage/repos/index.js'
import { seededDb } from './helpers.js'

const created = '2026-01-01T00:00:00.000Z'
const at = (h: number): Date => new Date(Date.parse(created) + h * 3_600_000)
const t = (over: Partial<Parameters<typeof slaStatus>[0]> = {}) => ({ priority: 'normal' as const, status: 'open' as const, createdAt: created, firstResponseAt: null, resolvedAt: null, ...over })

describe('ticket SLA', () => {
  it('switches state exactly at 0.75 and at 1.0 of the window', () => {
    const w = SLA_POLICY.normal.firstResponseHours
    expect(slaStatus(t(), at(w * 0.75 - 0.001)).firstResponse.state).toBe('on_track')
    expect(slaStatus(t(), at(w * 0.75)).firstResponse.state).toBe('at_risk')
    expect(slaStatus(t(), at(w - 0.001)).firstResponse.state).toBe('at_risk')
    expect(slaStatus(t(), at(w)).firstResponse.state).toBe('breached')
  })
  it('a response in time is met, a late one is breached', () => {
    expect(slaStatus(t({ firstResponseAt: at(8).toISOString() }), at(100)).firstResponse.state).toBe('met')
    expect(slaStatus(t({ firstResponseAt: at(8.01).toISOString() }), at(100)).firstResponse.state).toBe('breached')
  })
  it('resolution stops the clock', () => {
    const r = slaStatus(t({ status: 'resolved', firstResponseAt: at(1).toISOString(), resolvedAt: at(70).toISOString() }), at(1000))
    expect(r).toMatchObject({ resolution: { state: 'met' }, firstResponse: { state: 'met' }, overall: 'met' })
    expect(slaStatus(t({ status: 'closed', firstResponseAt: at(1).toISOString(), resolvedAt: at(73).toISOString() }), at(74)).overall).toBe('breached')
  })
  it('higher priority has shorter windows', () => {
    expect(SLA_POLICY.urgent.resolutionHours).toBeLessThan(SLA_POLICY.high.resolutionHours)
    expect(SLA_POLICY.high.resolutionHours).toBeLessThan(SLA_POLICY.normal.resolutionHours)
    expect(SLA_POLICY.normal.resolutionHours).toBeLessThan(SLA_POLICY.low.resolutionHours)
  })
})

describe('ticket transitions and permissions', () => {
  it('closed is final and every target is a known status', () => {
    expect(TICKET_TRANSITIONS.closed).toEqual([])
    for (const s of TICKET_STATUSES) for (const to of TICKET_TRANSITIONS[s]) expect(TICKET_STATUSES).toContain(to)
    for (const s of TICKET_STATUSES) expect(TICKET_TRANSITIONS[s]).not.toContain(s)
  })
  it('admin holds everything. Only admin manages users and roles', () => {
    expect(ROLE_PERMISSIONS.admin).toEqual(PERMISSIONS)
    for (const r of USER_ROLES.filter((x) => x !== 'admin')) {
      expect(can(r, 'users.manage')).toBe(false)
      expect(can(r, 'users.manage_roles')).toBe(false)
      expect(can(r, 'tickets.read')).toBe(true)
    }
    expect(can('manager', 'teams.manage')).toBe(true)
    expect(can('rep', 'reports.manage')).toBe(false)
    expect(USER_ROLES).toContain(BASELINE_ROLE)
  })
})

describe('report engine', () => {
  it('turns inclusive local dates into a half-open instant range in the zone', () => {
    expect(rangeOf('2025-12-29', '2026-01-04', 'America/New_York')).toEqual({ start: '2025-12-29T05:00:00.000Z', end: '2026-01-05T05:00:00.000Z' })
    expect(rangeOf('2026-03-08', '2026-03-08', 'America/New_York')).toEqual({ start: '2026-03-08T05:00:00.000Z', end: '2026-03-09T04:00:00.000Z' })
  })
  it('computes the preceding equal-length period', () => {
    expect(precedingPeriod('2025-12-29', '2026-01-04')).toEqual({ from: '2025-12-22', to: '2025-12-28' })
    expect(precedingPeriod('2026-01-05', '2026-01-05')).toEqual({ from: '2026-01-04', to: '2026-01-04' })
  })
  it('compares with a zero baseline and rounds percent', () => {
    const r = (total: number) => ({ rows: [], total, truncated: false, range: { start: '', end: '' } })
    expect(comparePeriods(r(5), r(0))).toEqual({ absolute: 5, percent: null, baselineZero: true })
    expect(comparePeriods(r(0), r(0))).toEqual({ absolute: 0, percent: null, baselineZero: true })
    expect(comparePeriods(r(1), r(3))).toEqual({ absolute: -2, percent: -66.67, baselineZero: false })
  })
  it('rejects fields outside the allowlist', () => {
    const base = { metric: 'tasks' as const, filters: {}, from: '2026-01-01', to: '2026-01-02', groupBy: null }
    expect(() => validateDef({ ...base, filters: { 'status; DROP TABLE tasks': 'x' } })).toThrow(/not allowed/)
    expect(() => validateDef({ ...base, groupBy: 'title' })).toThrow(/not allowed/)
    expect(() => validateDef(base)).not.toThrow()
  })
  it('groups deterministically: by value descending, then key', () => {
    const { db } = seededDb()
    const out = runReport(db, 'default', 'America/New_York', { metric: 'tasks', filters: {}, from: '2026-01-05', to: '2026-01-05', groupBy: 'status' })
    expect(out.rows).toEqual([{ key: 'open', value: 7 }, { key: 'done', value: 1 }])
  })
})

describe('team workload statement count', () => {
  function counting(db: Db): { db: Db; calls: () => number } {
    let n = 0
    return {
      db: { ...db, get: (s, ...p) => (n++, db.get(s, ...p)), all: (s, ...p) => (n++, db.all(s, ...p)) } as Db,
      calls: () => n,
    }
  }
  it('does not grow with the number of members', () => {
    const { db } = seededDb()
    const repos = createRepos(db, fixedClock('2026-01-05T09:00:00.000Z'), sequentialIds('m'))
    const measure = (team: string): number => {
      const c = counting(db)
      createRepos(c.db, fixedClock('2026-01-05T09:00:00.000Z'), sequentialIds('m')).queries.teamWorkload(team, new Date('2026-01-05T09:00:00.000Z'))
      return c.calls()
    }
    const small = measure('team-empty')
    for (let i = 0; i < 30; i++) {
      const u = repos.users.insert({ id: `u-bulk-${i}`, name: `Bulk ${i}`, email: `bulk${i}@example.com`, role: 'rep', active: true, title: null, phone: null, deactivatedAt: null })
      repos.teamMembers.insert({ teamId: 'team-empty', userId: u.id, active: true })
    }
    expect(measure('team-empty')).toBe(small)
    expect(repos.queries.teamWorkload('team-empty', new Date('2026-01-05T09:00:00.000Z')).members).toHaveLength(30)
  })
})
