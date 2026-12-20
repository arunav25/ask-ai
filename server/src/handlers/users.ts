import { z } from 'zod'
import { BASELINE_ROLE, ROLE_PERMISSIONS } from '../domain/access.js'
import { pickRep } from '../domain/policy.js'
import { USER_ROLES, type User } from '../domain/types.js'
import { type HCtx, expectedVersion, fail, likeTerm, pageInput, requirePermission, safeJson, writeAudit } from './kit.js'

const role = z.enum(USER_ROLES)
const id = z.string().min(1).max(64)
const idem = z.string().min(1).max(100).optional()

export const userOut = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role,
  active: z.boolean(),
  title: z.string().nullable(),
  phone: z.string().nullable(),
  deactivatedAt: z.string().nullable(),
  version: z.number(),
})
const toUser = (u: User): z.infer<typeof userOut> => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  active: u.active,
  title: u.title,
  phone: u.phone,
  deactivatedAt: u.deactivatedAt,
  version: u.version,
})

function getUser(h: HCtx, userId: string): User {
  const u = h.repos.users.get(userId)
  if (!u) fail('not_found', `User ${userId} was not found.`, { entity: 'user', id: userId })
  return u
}

function activeAdmins(h: HCtx): number {
  return h.repos.users.count({ role: 'admin', active: true })
}
/** The workspace must keep one active admin. Counted inside the caller's transaction. */
function guardLastAdmin(h: HCtx, u: User, what: string): void {
  if (u.role === 'admin' && u.active && activeAdmins(h) <= 1) {
    fail('last_admin', `Cannot ${what} the last active admin.`, { userId: u.id })
  }
}

// M48.A01
export const inviteInput = z.object({ email: z.email(), name: z.string().trim().min(1).max(100), role, idempotencyKey: idem })
export const inviteOutput = z.object({ id: z.string(), email: z.string(), name: z.string(), role, status: z.enum(['simulated', 'accepted', 'revoked']), deduplicated: z.boolean() })
export function inviteUser(i: z.output<typeof inviteInput>, h: HCtx): z.infer<typeof inviteOutput> {
  requirePermission(h, 'users.manage')
  const email = i.email.toLowerCase()
  if (h.repos.users.list().some((u) => u.email.toLowerCase() === email)) {
    fail('duplicate', 'A user with this email already exists.', { path: 'email' })
  }
  const prior = h.repos.userInvites.list().find((v) => v.email.toLowerCase() === email)
  if (prior) {
    if (prior.status === 'accepted') fail('duplicate', 'This invite was already accepted.', { path: 'email' })
    return { id: prior.id, email: prior.email, name: prior.name, role: prior.role, status: prior.status, deduplicated: true }
  }
  // Simulated: a local record only. No message leaves the machine.
  const v = h.repos.userInvites.insert({ email, name: i.name, role: i.role, status: 'simulated', idempotencyKey: i.idempotencyKey ?? null })
  writeAudit(h, { entityType: 'user_invite', entityId: v.id, summary: { role: v.role } })
  return { id: v.id, email: v.email, name: v.name, role: v.role, status: v.status, deduplicated: false }
}

// M48.A02
export const getInput = z.object({ userId: id })
export const getOutput = userOut.extend({ teamIds: z.array(z.string()), permissions: z.array(z.string()) })
export function getProfile(i: z.output<typeof getInput>, h: HCtx): z.infer<typeof getOutput> {
  requirePermission(h, 'users.read')
  const u = getUser(h, i.userId)
  const teamIds = h.repos.teamMembers.list({ where: { userId: u.id, active: true } }).map((m) => m.teamId).sort()
  return { ...toUser(u), teamIds, permissions: [...ROLE_PERMISSIONS[u.role]] }
}

// M48.A03
export const listInput = z.object({ role: role.optional(), active: z.boolean().optional(), teamId: id.optional(), q: z.string().trim().min(1).max(100).optional(), ...pageInput })
export const listOutput = z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), role, active: z.boolean() })), total: z.number() })
export function listUsers(i: z.output<typeof listInput>, h: HCtx): z.infer<typeof listOutput> {
  requirePermission(h, 'users.read')
  const where = ['u.workspace_id = ?']
  const params: (string | number)[] = [h.ctx.workspace.id]
  if (i.role) {
    where.push('u.role = ?')
    params.push(i.role)
  }
  if (i.active !== undefined) {
    where.push('u.active = ?')
    params.push(i.active ? 1 : 0)
  }
  if (i.teamId) {
    where.push('EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.team_id = ? AND tm.active = 1 AND tm.workspace_id = u.workspace_id)')
    params.push(i.teamId)
  }
  if (i.q) {
    where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')")
    params.push(likeTerm(i.q), likeTerm(i.q))
  }
  const w = where.join(' AND ')
  const total = h.ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM users u WHERE ${w}`, ...params)?.n ?? 0
  const rows = h.ctx.storage.all<{ id: string; name: string; email: string; role: User['role']; active: number }>(
    `SELECT u.id, u.name, u.email, u.role, u.active FROM users u WHERE ${w} ORDER BY u.name, u.id LIMIT ? OFFSET ?`,
    ...params,
    i.limit,
    i.offset,
  )
  return { total, items: rows.map((r) => ({ ...r, active: r.active === 1 })) }
}

// M48.A04
export const updateInput = z
  .object({ userId: id, name: z.string().trim().min(1).max(100).optional(), title: z.string().trim().max(100).nullable().optional(), phone: z.string().trim().max(40).nullable().optional(), expectedVersion })
  .refine((v) => v.name !== undefined || v.title !== undefined || v.phone !== undefined, { message: 'Give at least one of name, title, phone.', path: ['name'] })
export function updateProfile(i: z.output<typeof updateInput>, h: HCtx): z.infer<typeof userOut> {
  requirePermission(h, 'users.manage')
  const u = getUser(h, i.userId)
  const patch: Record<string, string | null> = {}
  for (const k of ['name', 'title', 'phone'] as const) if (i[k] !== undefined) patch[k] = i[k] as string | null
  const next = h.repos.users.update(u.id, i.expectedVersion, patch)
  writeAudit(h, { entityType: 'user', entityId: u.id, targetUserId: u.id, summary: { fields: Object.keys(patch).join(',') } })
  return toUser(next)
}

// M48.A05
export const assignRoleInput = z.object({ userId: id, role, expectedVersion })
export const assignRoleOutput = userOut.extend({ previousRole: role })
export function assignRole(i: z.output<typeof assignRoleInput>, h: HCtx): z.infer<typeof assignRoleOutput> {
  requirePermission(h, 'users.manage_roles')
  const u = getUser(h, i.userId)
  if (!u.active) fail('invalid_state', 'The user is inactive.', { userId: u.id })
  if (u.role === i.role) fail('invalid_state', `The user already has the role ${i.role}.`, { role: i.role })
  guardLastAdmin(h, u, 'remove the admin role from')
  const next = h.repos.users.update(u.id, i.expectedVersion, { role: i.role })
  writeAudit(h, { entityType: 'user', entityId: u.id, targetUserId: u.id, summary: { from: u.role, to: i.role } })
  return { ...toUser(next), previousRole: u.role }
}

// M48.A06
export const revokeRoleInput = z.object({ userId: id, role, expectedVersion })
export function revokeRole(i: z.output<typeof revokeRoleInput>, h: HCtx): z.infer<typeof userOut> {
  requirePermission(h, 'users.manage_roles')
  const u = getUser(h, i.userId)
  if (u.role !== i.role) fail('invalid_state', `The user does not hold the role ${i.role}.`, { held: u.role, requested: i.role })
  if (i.role === BASELINE_ROLE) fail('invalid_state', `The baseline role ${BASELINE_ROLE} cannot be revoked.`, { role: i.role })
  guardLastAdmin(h, u, 'revoke the admin role from')
  const next = h.repos.users.update(u.id, i.expectedVersion, { role: BASELINE_ROLE })
  writeAudit(h, { entityType: 'user', entityId: u.id, targetUserId: u.id, summary: { revoked: i.role, now: BASELINE_ROLE } })
  return toUser(next)
}

// M48.A07
export const deactivateInput = z.object({ userId: id, expectedVersion, openWork: z.enum(['report', 'reassign']).default('report').describe('report: only count open work. reassign: move open tasks to eligible reps and unassign open tickets.') })
export const deactivateOutput = userOut.extend({ openTasks: z.number(), openTickets: z.number(), reassignedTasks: z.number(), unassignedTickets: z.number() })
const OPEN_TICKET = ['open', 'pending', 'in_progress']
export function deactivateUser(i: z.output<typeof deactivateInput>, h: HCtx): z.infer<typeof deactivateOutput> {
  requirePermission(h, 'users.manage')
  const u = getUser(h, i.userId)
  if (!u.active) fail('invalid_state', 'The user is already inactive.', { userId: u.id })
  guardLastAdmin(h, u, 'deactivate')
  const tasks = h.repos.tasks.list({ where: { ownerId: u.id, status: 'open' } })
  const tickets = h.repos.tickets.list({ where: { ownerId: u.id } }).filter((t) => OPEN_TICKET.includes(t.status))
  const next = h.repos.users.update(u.id, i.expectedVersion, { active: false, deactivatedAt: h.now().toISOString() })
  let reassigned = 0
  let unassigned = 0
  if (i.openWork === 'reassign') {
    const cands = h.repos.queries.eligibleReps(null, h.now()).filter((c) => c.userId !== u.id)
    const assigned = new Map<string, number>()
    for (const t of tasks) {
      const to = pickRep(cands, assigned)
      if (!to) fail('invalid_state', 'No eligible rep can take the open tasks.', { reason: 'no_eligible_rep', userId: u.id })
      assigned.set(to, (assigned.get(to) ?? 0) + 1)
      h.repos.tasks.update(t.id, t.version, { ownerId: to })
      reassigned++
    }
    for (const t of tickets) {
      h.repos.tickets.update(t.id, t.version, { ownerId: null })
      unassigned++
    }
  }
  writeAudit(h, { entityType: 'user', entityId: u.id, targetUserId: u.id, summary: { openWork: i.openWork, openTasks: tasks.length, openTickets: tickets.length, reassigned, unassigned } })
  return { ...toUser(next), openTasks: tasks.length, openTickets: tickets.length, reassignedTasks: reassigned, unassignedTickets: unassigned }
}

// M48.A08
export const reactivateInput = z.object({ userId: id, expectedVersion })
export function reactivateUser(i: z.output<typeof reactivateInput>, h: HCtx): z.infer<typeof userOut> {
  requirePermission(h, 'users.manage')
  const u = getUser(h, i.userId)
  if (u.active) fail('invalid_state', 'The user is already active.', { userId: u.id })
  const next = h.repos.users.update(u.id, i.expectedVersion, { active: true, deactivatedAt: null })
  writeAudit(h, { entityType: 'user', entityId: u.id, targetUserId: u.id })
  return toUser(next)
}

// M48.A09
export const permissionsInput = z.object({ userId: id })
export const permissionsOutput = z.object({ userId: z.string(), role, active: z.boolean(), permissions: z.array(z.string()) })
export function listPermissions(i: z.output<typeof permissionsInput>, h: HCtx): z.infer<typeof permissionsOutput> {
  requirePermission(h, 'users.read')
  const u = getUser(h, i.userId)
  // An inactive user holds no permissions.
  return { userId: u.id, role: u.role, active: u.active, permissions: u.active ? [...ROLE_PERMISSIONS[u.role]] : [] }
}

// M48.A10
export const auditInput = z.object({ userId: id, from: z.iso.datetime().optional(), to: z.iso.datetime().optional().describe('Exclusive end.'), ...pageInput })
export const auditOutput = z.object({
  items: z.array(z.object({ id: z.string(), actionId: z.string(), actorId: z.string(), entityType: z.string(), entityId: z.string(), targetUserId: z.string().nullable(), createdAt: z.string(), summary: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) })),
  total: z.number(),
})
export function viewAudit(i: z.output<typeof auditInput>, h: HCtx): z.infer<typeof auditOutput> {
  requirePermission(h, 'users.read')
  const u = getUser(h, i.userId)
  if (i.from && i.to && i.from >= i.to) fail('invalid_range', 'from must be before to.', { path: 'from' })
  const where = ['workspace_id = ?', '(target_user_id = ? OR actor_id = ?)']
  const params: (string | number)[] = [h.ctx.workspace.id, u.id, u.id]
  if (i.from) {
    where.push('created_at >= ?')
    params.push(new Date(i.from).toISOString())
  }
  if (i.to) {
    where.push('created_at < ?')
    params.push(new Date(i.to).toISOString())
  }
  const w = where.join(' AND ')
  const total = h.ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_events WHERE ${w}`, ...params)?.n ?? 0
  const rows = h.ctx.storage.all<Record<string, string | null>>(`SELECT * FROM audit_events WHERE ${w} ORDER BY created_at, id LIMIT ? OFFSET ?`, ...params, i.limit, i.offset)
  return {
    total,
    items: rows.map((r) => ({
      id: r.id as string,
      actionId: r.action_id as string,
      actorId: r.actor_id as string,
      entityType: r.entity_type as string,
      entityId: r.entity_id as string,
      targetUserId: r.target_user_id ?? null,
      createdAt: r.created_at as string,
      summary: safeJson(r.summary as string, {}),
    })),
  }
}
