import {
  type Interval,
  type RepCandidate,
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
  /** Open invoices more than `moreThanDays` whole local days past due. */
  overdueInvoices(opts: { moreThanDays: number; now: Date }): Invoice[]
  /** A sent reminder email to the customer in the interval. Drafts do not count. */
  customerRemindedBetween(contactId: string, i: Interval): boolean
  tasksForLeads(leadIds: string[]): Task[]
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
         WHERE c.workspace_id = ? AND c.lead_id = ? AND m.direction = 'outbound'`,
        workspaceId,
        leadId,
      )?.t
      if (!first) return 'never_contacted'
      const reply = db.get(
        `SELECT 1 AS x FROM crm_messages m JOIN crm_conversations c ON c.id = m.conversation_id
         WHERE c.workspace_id = ? AND c.lead_id = ? AND m.direction = 'inbound' AND m.sent_at > ? LIMIT 1`,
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
                WHERE tm.user_id = u.id AND tm.team_id = ? AND tm.active = 1))
         ORDER BY u.id`,
        workspaceId,
        teamId,
        teamId,
      )
      return rows
        .filter((u) => overlaps(u.id, 'working', day) && !overlaps(u.id, 'time_off', day))
        .map((u) => ({ userId: u.id, active: true, unavailable: false, openTasks: q.openTaskCount(u.id) }))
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
