import { z } from 'zod'
import { ASSIGNMENT_STRATEGIES, USER_ROLES, type Team } from '../domain/types.js'
import { type HCtx, expectedVersion, fail, pageInput, requirePermission, writeAudit } from './kit.js'

const id = z.string().min(1).max(64)
const strategy = z.enum(ASSIGNMENT_STRATEGIES)
const name = z.string().trim().min(1).max(100)

export const teamOut = z.object({ id: z.string(), name: z.string(), assignmentStrategy: strategy, managerId: z.string().nullable(), archived: z.boolean(), version: z.number() })
const toTeam = (t: Team): z.infer<typeof teamOut> => ({ id: t.id, name: t.name, assignmentStrategy: t.assignmentStrategy, managerId: t.managerId, archived: t.archived, version: t.version })

function getTeam(h: HCtx, teamId: string, opts: { allowArchived?: boolean } = {}): Team {
  const t = h.repos.teams.get(teamId)
  if (!t) fail('not_found', `Team ${teamId} was not found.`, { entity: 'team', id: teamId })
  if (t.archived && !opts.allowArchived) fail('invalid_state', 'The team is archived.', { teamId })
  return t
}
function assertFreeName(h: HCtx, n: string, exceptId?: string): void {
  const clash = h.repos.teams.list().some((t) => !t.archived && t.id !== exceptId && t.name.toLowerCase() === n.toLowerCase())
  if (clash) fail('duplicate', 'A team with this name exists.', { path: 'name' })
}
function assertManagerCandidate(h: HCtx, teamId: string | null, userId: string): void {
  const u = h.repos.users.get(userId)
  if (!u) fail('not_found', `User ${userId} was not found.`, { entity: 'user', id: userId })
  if (!u.active) fail('invalid_state', 'The manager is inactive.', { userId })
  if (u.role !== 'manager' && u.role !== 'admin') fail('invalid_state', 'A manager needs the manager or admin role.', { userId, role: u.role })
  if (teamId) {
    const m = h.repos.teamMembers.find({ teamId, userId })
    if (!m || !m.active) fail('invalid_state', 'The manager must be an active member of the team.', { userId, teamId })
  }
}

// M49.A01
export const createInput = z.object({ name, assignmentStrategy: strategy, managerId: id.optional() })
export function createTeam(i: z.output<typeof createInput>, h: HCtx): z.infer<typeof teamOut> {
  requirePermission(h, 'teams.manage')
  assertFreeName(h, i.name)
  if (i.managerId) assertManagerCandidate(h, null, i.managerId)
  const t = h.repos.teams.insert({ name: i.name, assignmentStrategy: i.assignmentStrategy, managerId: i.managerId ?? null, archived: false })
  if (i.managerId) h.repos.teamMembers.insert({ teamId: t.id, userId: i.managerId, active: true })
  writeAudit(h, { entityType: 'team', entityId: t.id, summary: { name: t.name } })
  return toTeam(t)
}

// M49.A02
export const getInput = z.object({ teamId: id })
export const getOutput = teamOut.extend({
  members: z.array(z.object({ userId: z.string(), name: z.string(), role: z.enum(USER_ROLES), userActive: z.boolean(), memberActive: z.boolean() })),
})
export function getTeamDetails(i: z.output<typeof getInput>, h: HCtx): z.infer<typeof getOutput> {
  requirePermission(h, 'teams.read')
  const t = getTeam(h, i.teamId, { allowArchived: true })
  const members = h.repos.teamMembers.list({ where: { teamId: t.id } }).flatMap((m) => {
    const u = h.repos.users.get(m.userId)
    return u ? [{ userId: u.id, name: u.name, role: u.role, userActive: u.active, memberActive: m.active }] : []
  })
  members.sort((a, b) => (a.userId < b.userId ? -1 : 1))
  return { ...toTeam(t), members }
}

// M49.A03
export const listInput = z.object({ includeArchived: z.boolean().default(false), ...pageInput })
export const listOutput = z.object({ items: z.array(teamOut.extend({ memberCount: z.number() })), total: z.number() })
export function listTeams(i: z.output<typeof listInput>, h: HCtx): z.infer<typeof listOutput> {
  requirePermission(h, 'teams.read')
  const all = h.repos.teams.list({ orderBy: 'name' }).filter((t) => i.includeArchived || !t.archived)
  const items = all.slice(i.offset, i.offset + i.limit).map((t) => ({ ...toTeam(t), memberCount: h.repos.teamMembers.count({ teamId: t.id, active: true }) }))
  return { items, total: all.length }
}

// M49.A04
export const renameInput = z.object({ teamId: id, name, expectedVersion })
export function renameTeam(i: z.output<typeof renameInput>, h: HCtx): z.infer<typeof teamOut> {
  requirePermission(h, 'teams.manage')
  const t = getTeam(h, i.teamId)
  assertFreeName(h, i.name, t.id)
  const next = h.repos.teams.update(t.id, i.expectedVersion, { name: i.name })
  writeAudit(h, { entityType: 'team', entityId: t.id, summary: { from: t.name, to: i.name } })
  return toTeam(next)
}

// M49.A05 and A06
export const memberInput = z.object({ teamId: id, userId: id })
export const addMemberOutput = z.object({ membershipId: z.string(), teamId: z.string(), userId: z.string(), active: z.boolean(), alreadyMember: z.boolean() })
export function addMember(i: z.output<typeof memberInput>, h: HCtx): z.infer<typeof addMemberOutput> {
  requirePermission(h, 'teams.manage')
  const t = getTeam(h, i.teamId)
  const u = h.repos.users.get(i.userId)
  if (!u) fail('not_found', `User ${i.userId} was not found.`, { entity: 'user', id: i.userId })
  if (!u.active) fail('invalid_state', 'The user is inactive.', { userId: u.id })
  const m = h.repos.teamMembers.find({ teamId: t.id, userId: u.id })
  if (m?.active) return { membershipId: m.id, teamId: t.id, userId: u.id, active: true, alreadyMember: true }
  const next = m ? h.repos.teamMembers.update(m.id, m.version, { active: true }) : h.repos.teamMembers.insert({ teamId: t.id, userId: u.id, active: true })
  writeAudit(h, { entityType: 'team_member', entityId: next.id, targetUserId: u.id, summary: { teamId: t.id, action: 'add' } })
  return { membershipId: next.id, teamId: t.id, userId: u.id, active: true, alreadyMember: false }
}
export const removeMemberOutput = z.object({ membershipId: z.string(), teamId: z.string(), userId: z.string(), active: z.boolean(), alreadyRemoved: z.boolean() })
export function removeMember(i: z.output<typeof memberInput>, h: HCtx): z.infer<typeof removeMemberOutput> {
  requirePermission(h, 'teams.manage')
  const t = getTeam(h, i.teamId)
  const m = h.repos.teamMembers.find({ teamId: t.id, userId: i.userId })
  if (!m) fail('not_found', 'The user is not a member of this team.', { entity: 'team_member', teamId: t.id, userId: i.userId })
  if (!m.active) return { membershipId: m.id, teamId: t.id, userId: i.userId, active: false, alreadyRemoved: true }
  if (t.managerId === i.userId) fail('invalid_state', 'Assign another manager before removing the manager.', { userId: i.userId })
  const next = h.repos.teamMembers.update(m.id, m.version, { active: false })
  writeAudit(h, { entityType: 'team_member', entityId: next.id, targetUserId: i.userId, summary: { teamId: t.id, action: 'remove' } })
  return { membershipId: next.id, teamId: t.id, userId: i.userId, active: false, alreadyRemoved: false }
}

// M49.A07
export const managerInput = z.object({ teamId: id, managerId: id, expectedVersion })
export function assignManager(i: z.output<typeof managerInput>, h: HCtx): z.infer<typeof teamOut> {
  requirePermission(h, 'teams.manage')
  const t = getTeam(h, i.teamId)
  assertManagerCandidate(h, t.id, i.managerId)
  const next = h.repos.teams.update(t.id, i.expectedVersion, { managerId: i.managerId })
  writeAudit(h, { entityType: 'team', entityId: t.id, targetUserId: i.managerId, summary: { from: t.managerId, to: i.managerId } })
  return toTeam(next)
}

// M49.A08
export const strategyInput = z.object({ teamId: id, strategy, expectedVersion })
export function setStrategy(i: z.output<typeof strategyInput>, h: HCtx): z.infer<typeof teamOut> {
  requirePermission(h, 'teams.manage')
  const t = getTeam(h, i.teamId)
  const next = h.repos.teams.update(t.id, i.expectedVersion, { assignmentStrategy: i.strategy })
  writeAudit(h, { entityType: 'team', entityId: t.id, summary: { from: t.assignmentStrategy, to: i.strategy } })
  return toTeam(next)
}

// M49.A09
export const workloadInput = z.object({ teamId: id, asOf: z.iso.datetime().optional().describe('Defaults to now.') })
export const workloadOutput = z.object({
  teamId: z.string(),
  asOf: z.string(),
  teamArchived: z.boolean(),
  members: z.array(
    z.object({
      userId: z.string(), name: z.string(), role: z.string(), memberActive: z.boolean(), userActive: z.boolean(),
      availableToday: z.boolean(), onTimeOff: z.boolean(), openTasks: z.number(), upcomingAppointments: z.number(),
      overloaded: z.boolean(), eligible: z.boolean(), reason: z.string().nullable(),
    }),
  ),
  pickOrder: z.array(z.string()),
  next: z.string().nullable(),
  emptyReason: z.enum(['team_archived', 'no_active_members', 'all_unavailable', 'all_overloaded']).nullable(),
})
export function getWorkload(i: z.output<typeof workloadInput>, h: HCtx): z.infer<typeof workloadOutput> {
  requirePermission(h, 'teams.read')
  const t = getTeam(h, i.teamId, { allowArchived: true })
  const asOf = i.asOf ? new Date(i.asOf) : h.now()
  return { teamId: t.id, asOf: asOf.toISOString(), ...h.repos.queries.teamWorkload(t.id, asOf) }
}

// M49.A10
export const archiveInput = z.object({ teamId: id, expectedVersion, force: z.boolean().default(false).describe('Archive even when members own open work.') })
export const archiveOutput = teamOut.extend({ openTasks: z.number(), openTickets: z.number(), forced: z.boolean() })
export function archiveTeam(i: z.output<typeof archiveInput>, h: HCtx): z.infer<typeof archiveOutput> {
  requirePermission(h, 'teams.manage')
  const t = getTeam(h, i.teamId)
  const memberIds = h.repos.teamMembers.list({ where: { teamId: t.id, active: true } }).map((m) => m.userId)
  const openTasks = memberIds.reduce((n, u) => n + h.repos.queries.openTaskCount(u), 0)
  const openTickets = memberIds.reduce(
    (n, u) => n + h.repos.tickets.list({ where: { ownerId: u } }).filter((x) => ['open', 'pending', 'in_progress'].includes(x.status)).length,
    0,
  )
  const hasWork = openTasks + openTickets > 0
  if (hasWork && !i.force) fail('has_open_work', 'Team members own open work. Reassign it or archive with force.', { openTasks, openTickets })
  const next = h.repos.teams.update(t.id, i.expectedVersion, { archived: true })
  writeAudit(h, { entityType: 'team', entityId: t.id, summary: { openTasks, openTickets, force: i.force && hasWork } })
  return { ...toTeam(next), openTasks, openTickets, forced: i.force && hasWork }
}
