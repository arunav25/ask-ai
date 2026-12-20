import {
  type Interval,
  POLICY,
  type RepCandidate,
  pickRep,
  addDays,
  dayBounds,
  formatDate,
  localDateOf,
} from '../domain/policy.js'
import type { Invoice, Lead, Task } from '../domain/types.js'
import type { Db } from './db.js'
import { toRowCamel } from './rowMap.js'

export type OutreachState = 'replied' | 'no_reply' | 'never_contacted'

export interface DomainQueries {
  workspaceTimezone(): string
  /** Only status 'booked' counts. Cancelled and completed bookings do not. */
  hasActiveBooking(leadId: string): boolean
  /** created_at >= start AND < end. */
  leadsCreatedBetween(i: Interval, filter?: { campaignExternalId?: string }): Lead[]
  /**
   * Outreach = outbound messages in the lead's conversations. Replied means an inbound message
   * after the earliest outbound one. An inbound message before any outreach is not a reply.
   */
  lastInboundAfterOutreach(leadId: string): OutreachState
  /** Active user and membership, a working window on the local day of asOf, no time off that day. */
  eligibleReps(teamId: string | null, asOf: Date): RepCandidate[]
  openTaskCount(userId: string): number
  /**
   * Per member load and eligibility for J4 style assignment, using a fixed number of statements.
   * Eligible = rep role, active user and membership, working and not on time off on the local day
   * of asOf, team not archived, and open tasks under the overload threshold.
   */
  teamWorkload(teamId: string, asOf: Date): TeamWorkload
  /** Open invoices more than `moreThanDays` whole local days past due. */
  overdueInvoices(opts: { moreThanDays: number; now: Date }): Invoice[]
  /** A sent reminder email to the customer in the interval. Drafts do not count. */
  customerRemindedBetween(contactId: string, i: Interval): boolean
  tasksForLeads(leadIds: string[]): Task[]
}

export interface WorkloadRow {
  userId: string
  name: string
  role: string
  memberActive: boolean
  userActive: boolean
  availableToday: boolean
  onTimeOff: boolean
  openTasks: number
  upcomingAppointments: number
  overloaded: boolean
  eligible: boolean
  reason: string | null
}
export type WorkloadEmptyReason = 'team_archived' | 'no_active_members' | 'all_unavailable' | 'all_overloaded'
export interface TeamWorkload {
  teamArchived: boolean
  members: WorkloadRow[]
  /** Eligible user ids by (open tasks, user id). */
  pickOrder: string[]
  next: string | null
  emptyReason: WorkloadEmptyReason | null
}

export function createQueries(db: Db, workspaceId: string): DomainQueries {
  const tz = (): string =>
    db.get<{ timezone: string }>('SELECT timezone FROM workspace_settings WHERE id = ?', workspaceId)?.timezone ?? 'UTC'
  const overlaps = (userId: string, kind: string, day: Interval): boolean =>
    db.get(
      'SELECT 1 AS x FROM availability WHERE workspace_id = ? AND user_id = ? AND kind = ? AND starts_at < ? AND ends_at > ? LIMIT 1',
      workspaceId,
      userId,
      kind,
      day.end,
      day.start,
    ) !== undefined
  const q: DomainQueries = {
    workspaceTimezone: tz,
    hasActiveBooking(leadId) {
      return (
        db.get(
          "SELECT 1 AS x FROM appointments WHERE workspace_id = ? AND lead_id = ? AND status = 'booked' LIMIT 1",
          workspaceId,
          leadId,
        ) !== undefined
      )
    },
    leadsCreatedBetween(i, filter) {
      const base =
        'SELECT l.* FROM leads l' +
        (filter?.campaignExternalId ? ' JOIN campaigns c ON c.id = l.campaign_id' : '') +
        ' WHERE l.workspace_id = ? AND l.created_at >= ? AND l.created_at < ?'
      const params: (string | number)[] = [workspaceId, i.start, i.end]
      let sql = base
      if (filter?.campaignExternalId) {
        sql += ' AND c.external_campaign_id = ?'
        params.push(filter.campaignExternalId)
      }
      sql += ' ORDER BY l.created_at, l.id'
      return db.all<Record<string, unknown>>(sql, ...params).map((r) => toRowCamel<Lead>(r))
    },
    lastInboundAfterOutreach(leadId) {
      const first = db.get<{ t: string | null }>(
        `SELECT MIN(m.sent_at) AS t FROM crm_messages m JOIN crm_conversations c ON c.id = m.conversation_id
         WHERE c.workspace_id = ? AND c.lead_id = ? AND m.direction = 'outbound' AND m.kind = 'message'`,
        workspaceId,
        leadId,
      )?.t
      if (!first) return 'never_contacted'
      const reply = db.get(
        `SELECT 1 AS x FROM crm_messages m JOIN crm_conversations c ON c.id = m.conversation_id
         WHERE c.workspace_id = ? AND c.lead_id = ? AND m.direction = 'inbound' AND m.kind = 'message' AND m.sent_at > ? LIMIT 1`,
        workspaceId,
        leadId,
        first,
      )
      return reply ? 'replied' : 'no_reply'
    },
    eligibleReps(teamId, asOf) {
      const day = dayBounds(localDateOf(asOf, tz()), tz())
      const rows = db.all<{ id: string; active: number }>(
        `SELECT u.id, u.active FROM users u
         WHERE u.workspace_id = ? AND u.role = 'rep' AND u.active = 1
           AND (? IS NULL OR EXISTS (SELECT 1 FROM team_members tm
                JOIN teams t ON t.id = tm.team_id
                WHERE tm.user_id = u.id AND tm.team_id = ? AND tm.active = 1 AND t.archived = 0))
         ORDER BY u.id`,
        workspaceId,
        teamId,
        teamId,
      )
      return rows
        .filter((u) => overlaps(u.id, 'working', day) && !overlaps(u.id, 'time_off', day))
        .map((u) => ({ userId: u.id, active: true, unavailable: false, openTasks: q.openTaskCount(u.id) }))
    },
    teamWorkload(teamId, asOf) {
      const zone = tz()
      const day = dayBounds(localDateOf(asOf, zone), zone)
      const archived =
        db.get<{ a: number }>('SELECT archived AS a FROM teams WHERE id = ? AND workspace_id = ?', teamId, workspaceId)?.a === 1
      const people = db.all<{ id: string; name: string; role: string; uactive: number; mactive: number }>(
        `SELECT u.id, u.name, u.role, u.active AS uactive, tm.active AS mactive
         FROM team_members tm JOIN users u ON u.id = tm.user_id
         WHERE tm.workspace_id = ? AND tm.team_id = ? ORDER BY u.id`,
        workspaceId,
        teamId,
      )
      const avail = db.all<{ user_id: string; kind: string }>(
        `SELECT DISTINCT a.user_id, a.kind FROM availability a
         WHERE a.workspace_id = ? AND a.starts_at < ? AND a.ends_at > ?
           AND a.user_id IN (SELECT user_id FROM team_members WHERE workspace_id = ? AND team_id = ?)`,
        workspaceId,
        day.end,
        day.start,
        workspaceId,
        teamId,
      )
      const working = new Set(avail.filter((a) => a.kind === 'working').map((a) => a.user_id))
      const off = new Set(avail.filter((a) => a.kind === 'time_off').map((a) => a.user_id))
      const tasks = new Map(
        db
          .all<{ owner_id: string; n: number }>(
            `SELECT owner_id, COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND status = 'open'
             AND owner_id IN (SELECT user_id FROM team_members WHERE workspace_id = ? AND team_id = ?) GROUP BY owner_id`,
            workspaceId,
            workspaceId,
            teamId,
          )
          .map((r) => [r.owner_id, r.n]),
      )
      const appts = new Map(
        db
          .all<{ rep_id: string; n: number }>(
            `SELECT rep_id, COUNT(*) AS n FROM appointments WHERE workspace_id = ? AND status = 'booked' AND starts_at >= ?
             AND rep_id IN (SELECT user_id FROM team_members WHERE workspace_id = ? AND team_id = ?) GROUP BY rep_id`,
            workspaceId,
            asOf.toISOString(),
            workspaceId,
            teamId,
          )
          .map((r) => [r.rep_id, r.n]),
      )
      const members: WorkloadRow[] = people.map((p) => {
        const openTasks = tasks.get(p.id) ?? 0
        const onTimeOff = off.has(p.id)
        const availableToday = working.has(p.id) && !onTimeOff
        const overloaded = openTasks >= POLICY.overloadThreshold
        const reason = archived
          ? 'team_archived'
          : p.role !== 'rep'
            ? 'not_a_rep'
            : !p.uactive
              ? 'user_inactive'
              : !p.mactive
                ? 'membership_inactive'
                : onTimeOff
                  ? 'time_off'
                  : !availableToday
                    ? 'not_working'
                    : overloaded
                      ? 'overloaded'
                      : null
        return {
          userId: p.id,
          name: p.name,
          role: p.role,
          memberActive: p.mactive === 1,
          userActive: p.uactive === 1,
          availableToday,
          onTimeOff,
          openTasks,
          upcomingAppointments: appts.get(p.id) ?? 0,
          overloaded,
          eligible: reason === null,
          reason,
        }
      })
      const eligible = members.filter((m) => m.eligible)
      const pickOrder = [...eligible].sort((a, b) => a.openTasks - b.openTasks || (a.userId < b.userId ? -1 : 1)).map((m) => m.userId)
      const cands: RepCandidate[] = eligible.map((m) => ({ userId: m.userId, active: true, unavailable: false, openTasks: m.openTasks }))
      const next = pickRep(cands, new Map())
      let emptyReason: WorkloadEmptyReason | null = null
      if (next === null) {
        const live = members.filter((m) => m.role === 'rep' && m.userActive && m.memberActive)
        emptyReason = archived
          ? 'team_archived'
          : live.length === 0
            ? 'no_active_members'
            : live.every((m) => !m.availableToday)
              ? 'all_unavailable'
              : 'all_overloaded'
      }
      return { teamArchived: archived, members, pickOrder, next, emptyReason }
    },
    openTaskCount(userId) {
      return (
        db.get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND owner_id = ? AND status = 'open'",
          workspaceId,
          userId,
        )?.n ?? 0
      )
    },
    overdueInvoices({ moreThanDays, now }) {
      const cutoff = formatDate(addDays(localDateOf(now, tz()), -(moreThanDays + 1)))
      return db
        .all<Record<string, unknown>>(
          "SELECT * FROM invoices WHERE workspace_id = ? AND status = 'open' AND due_date <= ? ORDER BY due_date, id",
          workspaceId,
          cutoff,
        )
        .map((r) => toRowCamel<Invoice>(r))
    },
    customerRemindedBetween(contactId, i) {
      return (
        db.get(
          `SELECT 1 AS x FROM emails WHERE workspace_id = ? AND contact_id = ? AND kind = 'reminder'
           AND status = 'sent' AND sent_at >= ? AND sent_at < ? LIMIT 1`,
          workspaceId,
          contactId,
          i.start,
          i.end,
        ) !== undefined
      )
    },
    tasksForLeads(leadIds) {
      if (leadIds.length === 0) return []
      return db
        .all<Record<string, unknown>>(
          `SELECT * FROM tasks WHERE workspace_id = ? AND lead_id IN (${leadIds.map(() => '?').join(',')}) ORDER BY id`,
          workspaceId,
          ...leadIds,
        )
        .map((r) => toRowCamel<Task>(r))
    },
  }
  return q
}
