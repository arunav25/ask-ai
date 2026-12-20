import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, asUser, expectPath, expectReason, harness } from './support.js'

let h: Harness
beforeEach(async () => {
  h = await harness()
})

describe('M48 users: smoke', () => {
  it('A01 stores a simulated invite and creates no user', async () => {
    const users = h.count('SELECT COUNT(*) AS n FROM users')
    const out = await h.ok('M48.A01', { email: 'New.Person@Example.com', name: 'New Person', role: 'support' })
    expect(out).toMatchObject({ email: 'new.person@example.com', status: 'simulated', deduplicated: false })
    expect(h.row('SELECT status, role FROM user_invites WHERE id = ?', out.id)).toEqual({ status: 'simulated', role: 'support' })
    expect(h.count('SELECT COUNT(*) AS n FROM users')).toBe(users)
    expect(await h.ok('M48.A01', { email: 'jo.new@example.com', name: 'Jo', role: 'rep' })).toMatchObject({ id: 'invite-jo', deduplicated: true })
    expectReason(await h.err('M48.A01', { email: 'admin-gus@example.com', name: 'Gus', role: 'admin' }), 'duplicate')
  })
  it('A02 reads a profile with teams and permissions', async () => {
    const out = await h.ok('M48.A02', { userId: 'u-mgr-fay' })
    expect(out).toMatchObject({ role: 'manager', active: true, teamIds: ['team-sales'] })
    expect(out.permissions).toContain('teams.manage')
    expect(out.permissions).not.toContain('users.manage')
  })
  it('A03 lists by filter and returns an empty result', async () => {
    const reps = await h.ok('M48.A03', { role: 'rep', active: true })
    expect(reps.total).toBe(h.count("SELECT COUNT(*) AS n FROM users WHERE workspace_id = 'default' AND role = 'rep' AND active = 1"))
    expect(reps.items.map((u: { id: string }) => u.id)).not.toContain('u-rep-dev')
    const support = await h.ok('M48.A03', { teamId: 'team-support' })
    expect(support.items.map((u: { id: string }) => u.id).sort()).toEqual(['u-rep-dev', 'u-rep-eli', 'u-support-hal', 'u-support-ida'])
    expect((await h.ok('M48.A03', { q: 'gus' })).items).toHaveLength(1)
    expect(await h.ok('M48.A03', { q: 'zzz' })).toEqual({ items: [], total: 0 })
  })
  it('A04 updates the profile', async () => {
    const out = await h.ok('M48.A04', { userId: 'u-rep-ana', title: 'Senior rep', phone: '+1-555-0100', expectedVersion: 1 })
    expect(out).toMatchObject({ title: 'Senior rep', name: 'Ana Reyes', version: 2 })
    expect(h.row('SELECT title, phone FROM users WHERE id = ?', 'u-rep-ana')).toEqual({ title: 'Senior rep', phone: '+1-555-0100' })
  })
  it('A05 assigns a role and keeps the last admin', async () => {
    const out = await h.ok('M48.A05', { userId: 'u-support-ida', role: 'manager', expectedVersion: 1 })
    expect(out).toMatchObject({ role: 'manager', previousRole: 'support' })
    expect(h.row('SELECT role FROM users WHERE id = ?', 'u-support-ida')).toEqual({ role: 'manager' })
    expectReason(await h.err('M48.A05', { userId: 'u-admin-gus', role: 'rep', expectedVersion: 1 }), 'last_admin')
    expectReason(await h.err('M48.A05', { userId: 'u-support-ida', role: 'manager', expectedVersion: 2 }), 'invalid_state')
    expectReason(await h.err('M48.A05', { userId: 'u-rep-dev', role: 'manager', expectedVersion: 1 }), 'invalid_state')
    // With a second admin the first can step down.
    await h.ok('M48.A05', { userId: 'u-mgr-fay', role: 'admin', expectedVersion: 1 })
    expect((await h.ok('M48.A05', { userId: 'u-admin-gus', role: 'rep', expectedVersion: 1 })).role).toBe('rep')
  })
  it('A06 revokes a held role back to the baseline', async () => {
    const out = await h.ok('M48.A06', { userId: 'u-mgr-fay', role: 'manager', expectedVersion: 1 })
    expect(out.role).toBe('rep')
    expect(h.row('SELECT role FROM users WHERE id = ?', 'u-mgr-fay')).toEqual({ role: 'rep' })
    expectReason(await h.err('M48.A06', { userId: 'u-support-hal', role: 'manager', expectedVersion: 1 }), 'invalid_state')
    expectReason(await h.err('M48.A06', { userId: 'u-admin-gus', role: 'admin', expectedVersion: 1 }), 'last_admin')
    expectReason(await h.err('M48.A06', { userId: 'u-rep-ana', role: 'rep', expectedVersion: 1 }), 'invalid_state')
  })
  it('A07 deactivates and reports open work without moving it', async () => {
    const out = await h.ok('M48.A07', { userId: 'u-rep-ana', expectedVersion: 1 })
    expect(out).toMatchObject({ active: false, openTasks: 1, openTickets: 1, reassignedTasks: 0, unassignedTickets: 0 })
    expect(h.row('SELECT active, deactivated_at AS d FROM users WHERE id = ?', 'u-rep-ana')).toEqual({ active: 0, d: '2026-01-05T09:00:00.000Z' })
    expect(h.count("SELECT COUNT(*) AS n FROM tasks WHERE owner_id = 'u-rep-ana' AND status = 'open'")).toBe(1)
    expectReason(await h.err('M48.A07', { userId: 'u-rep-dev', expectedVersion: 1 }), 'invalid_state')
    expectReason(await h.err('M48.A07', { userId: 'u-admin-gus', expectedVersion: 1 }), 'last_admin')
  })
  it('A07 reassigns open tasks to eligible reps by load, then user id', async () => {
    const out = await h.ok('M48.A07', { userId: 'u-rep-cleo', expectedVersion: 1, openWork: 'reassign' })
    expect(out.reassignedTasks).toBe(5)
    expect(h.count("SELECT COUNT(*) AS n FROM tasks WHERE owner_id = 'u-rep-cleo' AND status = 'open'")).toBe(0)
    // Ana and Ben each had 1. Five moved tasks alternate ana, ben, ana, ben, ana.
    expect(h.count("SELECT COUNT(*) AS n FROM tasks WHERE owner_id = 'u-rep-ana' AND status = 'open'")).toBe(4)
    expect(h.count("SELECT COUNT(*) AS n FROM tasks WHERE owner_id = 'u-rep-ben' AND status = 'open'")).toBe(3)
    // Dev is inactive and Eli is on time off. They received nothing.
    expect(h.count("SELECT COUNT(*) AS n FROM tasks WHERE owner_id IN ('u-rep-dev','u-rep-eli')")).toBe(0)
  })
  it('A07 reassign unassigns tickets and rolls back when nobody can take the tasks', async () => {
    const out = await h.ok('M48.A07', { userId: 'u-rep-ana', expectedVersion: 1, openWork: 'reassign' })
    expect(out).toMatchObject({ reassignedTasks: 1, unassignedTickets: 1 })
    expect(h.row("SELECT owner_id FROM tickets WHERE id = 'tk-004'")).toEqual({ owner_id: null })
    h.db.run("UPDATE users SET active = 0 WHERE id IN ('u-rep-ben')")
    const f = await h.err('M48.A07', { userId: 'u-rep-cleo', expectedVersion: 1, openWork: 'reassign' })
    expectReason(f, 'invalid_state')
    expect(h.row('SELECT active FROM users WHERE id = ?', 'u-rep-cleo')).toEqual({ active: 1 })
    expect(h.count("SELECT COUNT(*) AS n FROM tasks WHERE owner_id = 'u-rep-cleo' AND status = 'open'")).toBe(5)
  })
  it('A08 reactivates an inactive user', async () => {
    const out = await h.ok('M48.A08', { userId: 'u-rep-dev', expectedVersion: 1 })
    expect(out).toMatchObject({ active: true, deactivatedAt: null })
    expect(h.row('SELECT active FROM users WHERE id = ?', 'u-rep-dev')).toEqual({ active: 1 })
    expectReason(await h.err('M48.A08', { userId: 'u-rep-ana', expectedVersion: 1 }), 'invalid_state')
  })
  it('A09 lists permissions and none for an inactive user', async () => {
    const admin = await h.ok('M48.A09', { userId: 'u-admin-gus' })
    expect(admin.permissions).toHaveLength(9)
    expect((await h.ok('M48.A09', { userId: 'u-support-hal' })).permissions).toContain('tickets.write')
    expect(await h.ok('M48.A09', { userId: 'u-rep-dev' })).toMatchObject({ active: false, permissions: [] })
  })
  it('A10 shows audit events for the user as target or actor, in a time window', async () => {
    expect((await h.ok('M48.A10', { userId: 'u-support-hal' })).total).toBe(2)
    await h.ok('M48.A04', { userId: 'u-support-hal', title: 'Lead agent', expectedVersion: 1 })
    const all = await h.ok('M48.A10', { userId: 'u-support-hal' })
    expect(all.total).toBe(3)
    expect(all.total).toBe(h.count("SELECT COUNT(*) AS n FROM audit_events WHERE target_user_id = 'u-support-hal' OR actor_id = 'u-support-hal'"))
    expect(all.items.at(-1)).toMatchObject({ actionId: 'M48.A04', actorId: 'system', summary: { fields: 'title' } })
    const window = await h.ok('M48.A10', { userId: 'u-support-hal', from: '2026-01-04T09:00:00.000Z', to: '2026-01-05T08:59:59.000Z' })
    expect(window.items.map((e: { id: string }) => e.id)).toEqual(['audit-002'])
    expect(await h.ok('M48.A10', { userId: 'u-rep-ana' })).toEqual({ items: [], total: 0 })
    expectReason(await h.err('M48.A10', { userId: 'u-rep-ana', from: '2026-01-05T00:00:00Z', to: '2026-01-04T00:00:00Z' }), 'invalid_range')
  })
})

describe('M48 users: invalid input and errors', () => {
  const bad: Array<[string, unknown, string]> = [
    ['M48.A01', { email: 'not-an-email', name: 'X', role: 'rep' }, 'email'],
    ['M48.A02', {}, 'userId'],
    ['M48.A03', { limit: 500 }, 'limit'],
    ['M48.A04', { userId: 'u-rep-ana', expectedVersion: 1 }, 'name'],
    ['M48.A05', { userId: 'u-rep-ana', role: 'owner', expectedVersion: 1 }, 'role'],
    ['M48.A06', { userId: 'u-rep-ana', role: 'admin', expectedVersion: 0 }, 'expectedVersion'],
    ['M48.A07', { userId: 'u-rep-ana', expectedVersion: 1, openWork: 'delete' }, 'openWork'],
    ['M48.A08', { userId: 7, expectedVersion: 1 }, 'userId'],
    ['M48.A09', {}, 'userId'],
    ['M48.A10', { userId: 'u-rep-ana', from: 'yesterday' }, 'from'],
  ]
  it.each(bad)('%s rejects bad input with a field path', async (id, input, path) => {
    expectPath(await h.err(id, input), path)
  })
  it.each([
    ['M48.A02', {}],
    ['M48.A04', { name: 'X', expectedVersion: 1 }],
    ['M48.A05', { role: 'rep', expectedVersion: 1 }],
    ['M48.A06', { role: 'manager', expectedVersion: 1 }],
    ['M48.A07', { expectedVersion: 1 }],
    ['M48.A08', { expectedVersion: 1 }],
    ['M48.A09', {}],
    ['M48.A10', {}],
  ])('%s gives not-found for an unknown user', async (id, rest) => {
    expectReason(await h.err(id, { userId: 'u-missing', ...rest }), 'not_found')
  })
  it('a stale version gives a version conflict and changes nothing', async () => {
    await h.ok('M48.A04', { userId: 'u-rep-ana', name: 'Ana R.', expectedVersion: 1 })
    expectReason(await h.err('M48.A04', { userId: 'u-rep-ana', name: 'Ana Q.', expectedVersion: 1 }), 'version_conflict')
    expect(h.row('SELECT name FROM users WHERE id = ?', 'u-rep-ana')).toEqual({ name: 'Ana R.' })
  })
  it('only admins manage roles and users', async () => {
    const rep = { actor: asUser('u-rep-ana', 'rep') }
    expectReason(await h.err('M48.A05', { userId: 'u-rep-ben', role: 'admin', expectedVersion: 1 }, rep), 'forbidden')
    expectReason(await h.err('M48.A07', { userId: 'u-rep-ben', expectedVersion: 1 }, rep), 'forbidden')
    expect(h.row('SELECT role FROM users WHERE id = ?', 'u-rep-ben')).toEqual({ role: 'rep' })
    const admin = { actor: asUser('u-admin-gus', 'admin') }
    expect((await h.ok('M48.A05', { userId: 'u-rep-ben', role: 'support', expectedVersion: 1 }, admin)).role).toBe('support')
    expect(h.row("SELECT actor_id FROM audit_events WHERE action_id = 'M48.A05' AND entity_id = 'u-rep-ben'")).toEqual({ actor_id: 'u-admin-gus' })
  })
  it('an inactive actor loses permissions', async () => {
    expectReason(await h.err('M48.A03', {}, { actor: asUser('u-rep-dev', 'admin') }), 'forbidden')
  })
})
