import { beforeEach, describe, expect, it } from 'vitest'
import { pickRep } from '../../src/domain/policy.js'
import { fixedClock, sequentialIds } from '../../src/runtime.js'
import { createRepos } from '../../src/storage/repos/index.js'
import { type Harness, OTHER_WS, asUser, expectPath, expectReason, harness } from './support.js'

let h: Harness
beforeEach(async () => {
  h = await harness()
})
let seq = 0
const addTasks = (owner: string, n: number): void => {
  for (let i = 0; i < n; i++) h.db.run("INSERT INTO tasks (id, workspace_id, version, created_at, updated_at, title, owner_id, status) VALUES (?, 'default', 1, '2026-01-05T09:00:00.000Z', '2026-01-05T09:00:00.000Z', 't', ?, 'open')", `extra-${++seq}`, owner)
}

describe('M49 teams: smoke', () => {
  it('A01 creates a team and makes the manager a member', async () => {
    const out = await h.ok('M49.A01', { name: 'Success', assignmentStrategy: 'round_robin', managerId: 'u-mgr-fay' })
    expect(out).toMatchObject({ name: 'Success', managerId: 'u-mgr-fay', archived: false })
    expect(h.row('SELECT manager_id FROM teams WHERE id = ?', out.id)).toEqual({ manager_id: 'u-mgr-fay' })
    expect(h.row('SELECT active FROM team_members WHERE team_id = ? AND user_id = ?', out.id, 'u-mgr-fay')).toEqual({ active: 1 })
    expectReason(await h.err('M49.A01', { name: 'sales', assignmentStrategy: 'round_robin' }), 'duplicate')
    expectReason(await h.err('M49.A01', { name: 'X', assignmentStrategy: 'round_robin', managerId: 'u-rep-ana' }), 'invalid_state')
    expectReason(await h.err('M49.A01', { name: 'X', assignmentStrategy: 'round_robin', managerId: 'u-nobody' }), 'not_found')
  })
  it('A02 reads a team with members, including inactive ones', async () => {
    const out = await h.ok('M49.A02', { teamId: 'team-support' })
    expect(out.members.find((m: { userId: string }) => m.userId === 'u-rep-ben')).toMatchObject({ memberActive: false, userActive: true })
    expect(out.members.find((m: { userId: string }) => m.userId === 'u-rep-dev')).toMatchObject({ memberActive: true, userActive: false })
    expect((await h.ok('M49.A02', { teamId: 'team-sales' })).managerId).toBe('u-mgr-fay')
    expect((await h.ok('M49.A02', { teamId: 'team-archived' })).archived).toBe(true)
  })
  it('A03 lists teams without archived ones by default', async () => {
    const out = await h.ok('M49.A03', {})
    expect(out.total).toBe(h.count("SELECT COUNT(*) AS n FROM teams WHERE workspace_id = 'default' AND archived = 0"))
    expect(out.items.map((t: { id: string }) => t.id)).not.toContain('team-archived')
    expect(out.items.find((t: { id: string }) => t.id === 'team-empty').memberCount).toBe(0)
    expect((await h.ok('M49.A03', { includeArchived: true })).total).toBe(out.total + 1)
    expect((await h.ok('M49.A03', { offset: 50 })).items).toEqual([])
  })
  it('A04 renames a team', async () => {
    const out = await h.ok('M49.A04', { teamId: 'team-empty', name: 'Escalations', expectedVersion: 1 })
    expect(out.name).toBe('Escalations')
    expect(h.row('SELECT name FROM teams WHERE id = ?', 'team-empty')).toEqual({ name: 'Escalations' })
    expectReason(await h.err('M49.A04', { teamId: 'team-empty', name: 'Sales', expectedVersion: 2 }), 'duplicate')
    expectReason(await h.err('M49.A04', { teamId: 'team-archived', name: 'Back', expectedVersion: 1 }), 'invalid_state')
  })
  it('A05 adds a member, reactivates a removed one and is idempotent', async () => {
    const a = await h.ok('M49.A05', { teamId: 'team-support', userId: 'u-rep-ben' })
    expect(a).toMatchObject({ alreadyMember: false, active: true, membershipId: 'tm-support-u-rep-ben' })
    expect(h.row('SELECT active FROM team_members WHERE id = ?', 'tm-support-u-rep-ben')).toEqual({ active: 1 })
    expect((await h.ok('M49.A05', { teamId: 'team-support', userId: 'u-rep-ben' })).alreadyMember).toBe(true)
    const fresh = await h.ok('M49.A05', { teamId: 'team-empty', userId: 'u-rep-ana' })
    expect(h.count("SELECT COUNT(*) AS n FROM team_members WHERE team_id = 'team-empty'")).toBe(1)
    expect(fresh.alreadyMember).toBe(false)
    expectReason(await h.err('M49.A05', { teamId: 'team-empty', userId: 'u-rep-dev' }), 'invalid_state')
    expectReason(await h.err('M49.A05', { teamId: 'team-archived', userId: 'u-rep-ben' }), 'invalid_state')
  })
  it('A06 soft-removes a member, is idempotent and protects the manager', async () => {
    const a = await h.ok('M49.A06', { teamId: 'team-sales', userId: 'u-rep-ana' })
    expect(a).toMatchObject({ active: false, alreadyRemoved: false })
    expect(h.row('SELECT active FROM team_members WHERE id = ?', 'tm-sales-u-rep-ana')).toEqual({ active: 0 })
    expect((await h.ok('M49.A06', { teamId: 'team-sales', userId: 'u-rep-ana' })).alreadyRemoved).toBe(true)
    expectReason(await h.err('M49.A06', { teamId: 'team-sales', userId: 'u-mgr-fay' }), 'invalid_state')
    expectReason(await h.err('M49.A06', { teamId: 'team-empty', userId: 'u-rep-ana' }), 'not_found')
    // The removed member no longer counts for eligibility.
    expect((await h.ok('M49.A09', { teamId: 'team-sales' })).pickOrder).toEqual(['u-rep-ben'])
  })
  it('A07 assigns a manager who is an active manager or admin member', async () => {
    const out = await h.ok('M49.A07', { teamId: 'team-sales', managerId: 'u-admin-gus', expectedVersion: 2 })
    expect(out.managerId).toBe('u-admin-gus')
    expect(h.row('SELECT manager_id FROM teams WHERE id = ?', 'team-sales')).toEqual({ manager_id: 'u-admin-gus' })
    expectReason(await h.err('M49.A07', { teamId: 'team-sales', managerId: 'u-rep-ana', expectedVersion: 3 }), 'invalid_state')
    expectReason(await h.err('M49.A07', { teamId: 'team-sales', managerId: 'u-support-hal', expectedVersion: 3 }), 'invalid_state')
    expectReason(await h.err('M49.A07', { teamId: 'team-sales', managerId: 'u-nobody', expectedVersion: 3 }), 'not_found')
  })
  it('A08 sets the assignment strategy', async () => {
    const out = await h.ok('M49.A08', { teamId: 'team-support', strategy: 'least_loaded', expectedVersion: 1 })
    expect(out.assignmentStrategy).toBe('least_loaded')
    expect(h.row('SELECT assignment_strategy AS s FROM teams WHERE id = ?', 'team-support')).toEqual({ s: 'least_loaded' })
  })
  it('A09 reports workload and eligibility with a deterministic pick', async () => {
    const out = await h.ok('M49.A09', { teamId: 'team-sales' })
    const by = (id: string) => out.members.find((m: { userId: string }) => m.userId === id)
    expect(by('u-rep-ana')).toMatchObject({ eligible: true, openTasks: 1, reason: null })
    expect(by('u-rep-cleo')).toMatchObject({ eligible: false, openTasks: 5, overloaded: true, reason: 'overloaded' })
    expect(by('u-rep-dev')).toMatchObject({ eligible: false, userActive: false, reason: 'user_inactive' })
    expect(by('u-rep-eli')).toMatchObject({ eligible: false, onTimeOff: true, reason: 'time_off' })
    expect(by('u-mgr-fay')).toMatchObject({ eligible: false, reason: 'not_a_rep' })
    // Ana and Ben tie on one open task. Ana wins on user id.
    expect(out.pickOrder).toEqual(['u-rep-ana', 'u-rep-ben'])
    expect(out.next).toBe('u-rep-ana')
    expect(out.emptyReason).toBeNull()
  })
  it('A09 agrees with the J4 eligibility query and pickRep', async () => {
    const repos = createRepos(h.db, fixedClock('2026-01-05T09:00:00.000Z'), sequentialIds('x'))
    for (const team of ['team-sales', 'team-support', null]) {
      const eligible = repos.queries.eligibleReps(team, new Date('2026-01-05T09:00:00.000Z'))
      const direct = pickRep(eligible, new Map())
      if (team) expect((await h.ok('M49.A09', { teamId: team })).next).toBe(direct)
      else expect(direct).toBe('u-rep-ana')
    }
    addTasks('u-rep-ana', 4)
    expect((await h.ok('M49.A09', { teamId: 'team-sales' })).next).toBe('u-rep-ben')
    expect(pickRep(repos.queries.eligibleReps('team-sales', new Date('2026-01-05T09:00:00.000Z')), new Map())).toBe('u-rep-ben')
  })
  it('A09 treats threshold minus one as eligible and the threshold as overloaded', async () => {
    addTasks('u-rep-ben', 3) // 4 open
    const a = await h.ok('M49.A09', { teamId: 'team-sales' })
    expect(a.members.find((m: { userId: string }) => m.userId === 'u-rep-ben')).toMatchObject({ openTasks: 4, eligible: true })
    expect(a.pickOrder).toEqual(['u-rep-ana', 'u-rep-ben'])
    addTasks('u-rep-ben', 1) // 5 open
    expect((await h.ok('M49.A09', { teamId: 'team-sales' })).pickOrder).toEqual(['u-rep-ana'])
  })
  it('A09 gives an explicit empty reason', async () => {
    expect(await h.ok('M49.A09', { teamId: 'team-empty' })).toMatchObject({ next: null, pickOrder: [], emptyReason: 'no_active_members' })
    expect(await h.ok('M49.A09', { teamId: 'team-archived' })).toMatchObject({ next: null, emptyReason: 'team_archived', teamArchived: true })
    expect((await h.ok('M49.A09', { teamId: 'team-support' })).emptyReason).toBe('all_unavailable')
    addTasks('u-rep-ana', 4)
    addTasks('u-rep-ben', 4)
    expect(await h.ok('M49.A09', { teamId: 'team-sales' })).toMatchObject({ next: null, emptyReason: 'all_overloaded' })
  })
  it('A09 honours asOf: time off ends and weekends have no availability', async () => {
    const wed = await h.ok('M49.A09', { teamId: 'team-support', asOf: '2026-01-07T15:00:00.000Z' })
    expect(wed.members.find((m: { userId: string }) => m.userId === 'u-rep-eli')).toMatchObject({ onTimeOff: false, eligible: true })
    expect(wed.next).toBe('u-rep-eli')
    expect((await h.ok('M49.A09', { teamId: 'team-sales', asOf: '2026-01-10T15:00:00.000Z' })).emptyReason).toBe('all_unavailable')
  })
  it('A09 counts booked upcoming appointments', async () => {
    const out = await h.ok('M49.A09', { teamId: 'team-sales' })
    const expected = h.count("SELECT COUNT(*) AS n FROM appointments WHERE rep_id = 'u-rep-ana' AND status = 'booked' AND starts_at >= '2026-01-05T09:00:00.000Z'")
    expect(out.members.find((m: { userId: string }) => m.userId === 'u-rep-ana').upcomingAppointments).toBe(expected)
    expect(expected).toBeGreaterThan(0)
  })
  it('A10 blocks archiving while members own open work, then archives with force', async () => {
    const f = await h.err('M49.A10', { teamId: 'team-sales', expectedVersion: 2 })
    expectReason(f, 'has_open_work')
    expect(h.row('SELECT archived FROM teams WHERE id = ?', 'team-sales')).toEqual({ archived: 0 })
    const openTasks = h.count("SELECT COUNT(*) AS n FROM tasks WHERE status = 'open' AND owner_id IN (SELECT user_id FROM team_members WHERE team_id = 'team-sales' AND active = 1)")
    expect(openTasks).toBeGreaterThan(0)
    const out = await h.ok('M49.A10', { teamId: 'team-sales', expectedVersion: 2, force: true })
    expect(out).toMatchObject({ archived: true, openTasks, openTickets: 1, forced: true })
    expect(h.row('SELECT archived FROM teams WHERE id = ?', 'team-sales')).toEqual({ archived: 1 })
    expect(h.row("SELECT summary FROM audit_events WHERE action_id = 'M49.A10'")).toEqual({ summary: `{"openTasks":${openTasks},"openTickets":1,"force":true}` })
    // Archived teams drop out of J4 eligibility.
    const repos = createRepos(h.db, fixedClock('2026-01-05T09:00:00.000Z'), sequentialIds('x'))
    expect(repos.queries.eligibleReps('team-sales', new Date('2026-01-05T09:00:00.000Z'))).toEqual([])
    expectReason(await h.err('M49.A10', { teamId: 'team-sales', expectedVersion: 3 }), 'invalid_state')
  })
  it('A10 archives a team with no open work without force', async () => {
    expect(await h.ok('M49.A10', { teamId: 'team-empty', expectedVersion: 1 })).toMatchObject({ archived: true, forced: false })
  })
})

describe('M49 teams: invalid input and errors', () => {
  const bad: Array<[string, unknown, string]> = [
    ['M49.A01', { name: 'X', assignmentStrategy: 'random' }, 'assignmentStrategy'],
    ['M49.A02', {}, 'teamId'],
    ['M49.A03', { includeArchived: 'yes' }, 'includeArchived'],
    ['M49.A04', { teamId: 'team-sales', name: '', expectedVersion: 1 }, 'name'],
    ['M49.A05', { teamId: 'team-sales' }, 'userId'],
    ['M49.A06', { userId: 'u-rep-ana' }, 'teamId'],
    ['M49.A07', { teamId: 'team-sales', expectedVersion: 1 }, 'managerId'],
    ['M49.A08', { teamId: 'team-sales', strategy: 'fifo', expectedVersion: 1 }, 'strategy'],
    ['M49.A09', { teamId: 'team-sales', asOf: 'today' }, 'asOf'],
    ['M49.A10', { teamId: 'team-sales' }, 'expectedVersion'],
  ]
  it.each(bad)('%s rejects bad input with a field path', async (id, input, path) => {
    expectPath(await h.err(id, input), path)
  })
  it.each([
    ['M49.A02', {}],
    ['M49.A04', { name: 'X', expectedVersion: 1 }],
    ['M49.A05', { userId: 'u-rep-ana' }],
    ['M49.A06', { userId: 'u-rep-ana' }],
    ['M49.A07', { managerId: 'u-mgr-fay', expectedVersion: 1 }],
    ['M49.A08', { strategy: 'round_robin', expectedVersion: 1 }],
    ['M49.A09', {}],
    ['M49.A10', { expectedVersion: 1 }],
  ])('%s gives not-found for an unknown team', async (id, rest) => {
    expectReason(await h.err(id, { teamId: 'team-missing', ...rest }), 'not_found')
  })
  it('a stale version gives a version conflict', async () => {
    await h.ok('M49.A08', { teamId: 'team-support', strategy: 'least_loaded', expectedVersion: 1 })
    expectReason(await h.err('M49.A08', { teamId: 'team-support', strategy: 'round_robin', expectedVersion: 1 }), 'version_conflict')
  })
  it('keeps workspaces apart', async () => {
    expectReason(await h.err('M49.A02', { teamId: 'team-other' }), 'not_found')
    expect((await h.ok('M49.A02', { teamId: 'team-other' }, { workspace: OTHER_WS })).name).toBe('Other team')
    expectReason(await h.err('M49.A05', { teamId: 'team-sales', userId: 'u-other-zed' }), 'not_found')
    expect((await h.ok('M49.A03', {}, { workspace: OTHER_WS })).total).toBe(1)
  })
  it('only managers and admins change teams', async () => {
    expectReason(await h.err('M49.A08', { teamId: 'team-support', strategy: 'least_loaded', expectedVersion: 1 }, { actor: asUser('u-rep-ana', 'rep') }), 'forbidden')
    expect((await h.ok('M49.A08', { teamId: 'team-support', strategy: 'least_loaded', expectedVersion: 1 }, { actor: asUser('u-mgr-fay', 'manager') })).assignmentStrategy).toBe('least_loaded')
  })
})
