import type { TicketPriority, TicketStatus } from '../../domain/types.js'
import { fixedClock, sequentialIds } from '../../runtime.js'
import type { Db } from '../db.js'
import { createRepos } from '../repos/index.js'
import { SEED_CLOCK_ISO } from './index.js'

const NOW = Date.parse(SEED_CLOCK_ISO)
const HOUR = 3_600_000
/** ISO instant `h` hours before the seed clock. */
const ago = (h: number): string => new Date(NOW - h * HOUR).toISOString()
const after = (iso: string, h: number): string => new Date(Date.parse(iso) + h * HOUR).toISOString()

interface TicketFx {
  id: string
  subject: string
  priority: TicketPriority
  status: TicketStatus
  createdHoursAgo: number
  contactId?: string
  email?: string
  ownerId?: string
  firstResponseAfterH?: number
  resolvedAfterH?: number
}

const TICKETS: TicketFx[] = [
  { id: 'tk-001', subject: 'Cannot log in to the portal', priority: 'normal', status: 'open', createdHoursAgo: 2, contactId: 'contact-sarah-chen' },
  { id: 'tk-002', subject: 'Question about invoice layout', priority: 'low', status: 'open', createdHoursAgo: 30, contactId: 'contact-sarah-okafor' },
  { id: 'tk-003', subject: 'Export is missing columns', priority: 'high', status: 'pending', createdHoursAgo: 60, contactId: 'contact-sarah-chen', ownerId: 'u-support-hal', firstResponseAfterH: 1 },
  { id: 'tk-004', subject: 'Site outage reported by phone', priority: 'urgent', status: 'in_progress', createdHoursAgo: 300, email: 'walkin.caller@example.com', ownerId: 'u-rep-ana', firstResponseAfterH: 0.5 },
  { id: 'tk-005', subject: 'Password reset did not arrive', priority: 'normal', status: 'resolved', createdHoursAgo: 200, contactId: 'contact-unique-omar', ownerId: 'u-support-ida', firstResponseAfterH: 2, resolvedAfterH: 30 },
  { id: 'tk-006', subject: 'Change billing address', priority: 'low', status: 'closed', createdHoursAgo: 400, contactId: 'contact-sarah-okafor', ownerId: 'u-support-ida', firstResponseAfterH: 5, resolvedAfterH: 48 },
  { id: 'tk-007', subject: 'Contact without email asks for a callback', priority: 'high', status: 'open', createdHoursAgo: 3, contactId: 'contact-no-email' },
  // SLA boundaries. Windows: high 4h / 24h, urgent 1h / 4h.
  { id: 'tk-sla-atrisk', subject: 'SLA at risk: exactly 0.75 of resolution window', priority: 'high', status: 'in_progress', createdHoursAgo: 18, contactId: 'contact-sarah-chen', ownerId: 'u-support-hal', firstResponseAfterH: 1 },
  { id: 'tk-sla-breached', subject: 'SLA breached: exactly one window old', priority: 'urgent', status: 'open', createdHoursAgo: 4, email: 'urgent.caller@example.com' },
  { id: 'tk-sla-ontrack', subject: 'SLA on track: just under 0.75', priority: 'high', status: 'in_progress', createdHoursAgo: 17.98, contactId: 'contact-unique-omar', firstResponseAfterH: 1 },
  { id: 'tk-008', subject: 'Feature request: dark mode', priority: 'low', status: 'pending', createdHoursAgo: 100, contactId: 'contact-unique-omar' },
  { id: 'tk-009', subject: 'Duplicate charge question', priority: 'high', status: 'open', createdHoursAgo: 70, contactId: 'contact-sarah-okafor', ownerId: 'u-support-hal' },
  { id: 'tk-010', subject: 'Import failed for CSV file', priority: 'normal', status: 'resolved', createdHoursAgo: 150, contactId: 'contact-sarah-chen', ownerId: 'u-rep-ben', firstResponseAfterH: 3, resolvedAfterH: 20 },
  { id: 'tk-011', subject: 'Old ticket from last year', priority: 'normal', status: 'closed', createdHoursAgo: 2000, email: 'old.customer@example.com', firstResponseAfterH: 4, resolvedAfterH: 50 },
]

/** Literal expected figures. Tests check them against hand written SQL, never against handlers. */
export const BATCH_H_FIXTURES = {
  tickets: TICKETS.length,
  ticketsByStatus: { open: 5, pending: 2, in_progress: 3, resolved: 2, closed: 2 } as Record<TicketStatus, number>,
  users: { admin: 'u-admin-gus', support: ['u-support-hal', 'u-support-ida'], pendingInviteEmail: 'jo.new@example.com' },
  teams: { sales: 'team-sales', support: 'team-support', empty: 'team-empty', archived: 'team-archived' },
  otherWorkspace: { id: 'ws-other', ticket: 'tk-other-1', team: 'team-other', report: 'rpt-other-1', user: 'u-other-zed' },
  reports: {
    ticketsByStatus: 'rpt-tickets-by-status',
    leadsByCampaign: 'rpt-leads-by-campaign',
    openInvoices: 'rpt-open-invoices',
    tasksByOwner: 'rpt-tasks-by-owner',
  },
  sla: { atRisk: 'tk-sla-atrisk', breached: 'tk-sla-breached', onTrack: 'tk-sla-ontrack', met: 'tk-005' },
} as const

/** Own guard, so it also applies on top of a database seeded before migration 007. Deterministic: fixed ids and times. */
export function seedBatchH(db: Db): Record<string, number> {
  if (db.get('SELECT 1 AS x FROM tickets LIMIT 1')) return {}
  if (!db.get("SELECT 1 AS x FROM workspace_settings WHERE id = 'default'")) return {}
  const clock = fixedClock(SEED_CLOCK_ISO)
  const r = createRepos(db, clock, sequentialIds('unused'), 'default')

  db.transaction(() => {
    r.users.insert({ id: 'u-admin-gus', name: 'Gus Hartmann', email: 'admin-gus@example.com', role: 'admin', active: true, title: 'Workspace admin', phone: null, deactivatedAt: null })
    r.users.insert({ id: 'u-support-hal', name: 'Hal Jensen', email: 'support-hal@example.com', role: 'support', active: true, title: 'Support agent', phone: null, deactivatedAt: null })
    r.users.insert({ id: 'u-support-ida', name: 'Ida Novak', email: 'support-ida@example.com', role: 'support', active: true, title: 'Support agent', phone: null, deactivatedAt: null })
    r.userInvites.insert({ id: 'invite-jo', email: 'jo.new@example.com', name: 'Jo New', role: 'rep', status: 'simulated', idempotencyKey: null })

    r.contacts.insert({ id: 'contact-no-email', firstName: 'Pat', lastName: 'Quiet', email: null, phone: '+1-555-0190', companyId: null, ownerId: null, marketingOptIn: false, archived: false })

    r.teams.update('team-sales', 1, { managerId: 'u-mgr-fay' })
    r.teams.insert({ id: 'team-empty', name: 'Empty team', assignmentStrategy: 'round_robin', managerId: null, archived: false })
    r.teams.insert({ id: 'team-archived', name: 'Retired team', assignmentStrategy: 'least_loaded', managerId: null, archived: true })
    r.teamMembers.insert({ id: 'tm-archived-u-rep-ana', teamId: 'team-archived', userId: 'u-rep-ana', active: true })
    // An inactive membership: Ben left the support team.
    r.teamMembers.insert({ id: 'tm-support-u-rep-ben', teamId: 'team-support', userId: 'u-rep-ben', active: false })
    for (const u of ['u-support-hal', 'u-support-ida']) r.teamMembers.insert({ id: `tm-support-${u}`, teamId: 'team-support', userId: u, active: true })
    r.teamMembers.insert({ id: 'tm-sales-u-admin-gus', teamId: 'team-sales', userId: 'u-admin-gus', active: true })

    TICKETS.forEach((t, i) => {
      const createdAt = ago(t.createdHoursAgo)
      r.tickets.insert({
        id: t.id,
        createdAt,
        number: `TCK-${String(i + 1).padStart(4, '0')}`,
        subject: t.subject,
        description: `${t.subject}. Reported by the requester.`,
        contactId: t.contactId ?? null,
        requesterEmail: t.email ?? null,
        ownerId: t.ownerId ?? null,
        priority: t.priority,
        status: t.status,
        firstResponseAt: t.firstResponseAfterH === undefined ? null : after(createdAt, t.firstResponseAfterH),
        resolvedAt: t.resolvedAfterH === undefined ? null : after(createdAt, t.resolvedAfterH),
        idempotencyKey: null,
      })
    })
    r.ticketNotes.insert({ id: 'tkn-001', createdAt: ago(1), ticketId: 'tk-003', authorId: 'u-support-hal', body: 'Asked engineering about the export columns.' })
    r.ticketReplies.insert({ id: 'tkr-001', createdAt: after(ago(60), 1), ticketId: 'tk-003', toEmail: 'sarah.chen@acme.example.com', body: 'We are looking into it.', status: 'simulated', idempotencyKey: null })

    r.auditEvents.insert({ id: 'audit-001', createdAt: ago(48), actorId: 'u-admin-gus', actionId: 'M48.A05', entityType: 'user', entityId: 'u-support-hal', targetUserId: 'u-support-hal', requestId: 'seed-1', summary: '{"from":"rep","to":"support"}' })
    r.auditEvents.insert({ id: 'audit-002', createdAt: ago(24), actorId: 'u-support-hal', actionId: 'M47.A04', entityType: 'ticket', entityId: 'tk-003', targetUserId: 'u-support-hal', requestId: 'seed-2', summary: '{"from":null,"to":"u-support-hal"}' })

    const rep = (id: string, name: string, metric: 'tickets' | 'leads' | 'invoices_amount' | 'tasks', filters: object, from: string, to: string, groupBy: string | null): void => {
      r.reports.insert({ id, name, metric, filters: JSON.stringify(filters), dateFrom: from, dateTo: to, groupBy })
    }
    rep('rpt-tickets-by-status', 'Tickets by status, last week', 'tickets', {}, '2025-12-29', '2026-01-04', 'status')
    rep('rpt-leads-by-campaign', 'Leads by campaign, last week', 'leads', {}, '2025-12-29', '2026-01-04', 'campaignId')
    rep('rpt-open-invoices', 'Open invoice total, November', 'invoices_amount', { status: 'open' }, '2025-11-01', '2025-11-30', null)
    rep('rpt-tasks-by-owner', 'Tasks created today by owner', 'tasks', {}, '2026-01-05', '2026-01-05', 'ownerId')
    r.reportExports.insert({ id: 'rex-001', createdAt: ago(5), reportId: 'rpt-tickets-by-status', format: 'json', rowCount: 0, snapshot: '{}', idempotencyKey: null })

    // A second workspace, for isolation tests.
    db.run(
      'INSERT INTO workspace_settings (id, timezone, week_start, reminder_template_id, version, created_at, updated_at) VALUES (?, ?, ?, NULL, 1, ?, ?)',
      'ws-other', 'UTC', 'monday', SEED_CLOCK_ISO, SEED_CLOCK_ISO,
    )
    const o = createRepos(db, clock, sequentialIds('unused'), 'ws-other')
    o.users.insert({ id: 'u-other-zed', name: 'Zed Other', email: 'zed@other.example.com', role: 'admin', active: true, title: null, phone: null, deactivatedAt: null })
    o.teams.insert({ id: 'team-other', name: 'Other team', assignmentStrategy: 'round_robin', managerId: null, archived: false })
    o.tickets.insert({ id: 'tk-other-1', number: 'TCK-0001', subject: 'Other workspace ticket', description: 'Must never be visible in default.', contactId: null, requesterEmail: 'someone@other.example.com', ownerId: null, priority: 'normal', status: 'open', firstResponseAt: null, resolvedAt: null, idempotencyKey: null })
    o.reports.insert({ id: 'rpt-other-1', name: 'Other report', metric: 'tickets', filters: '{}', dateFrom: '2025-12-01', dateTo: '2025-12-31', groupBy: null })
  })

  const counts: Record<string, number> = {}
  for (const t of ['tickets', 'ticket_notes', 'ticket_replies', 'user_invites', 'audit_events', 'reports', 'report_exports', 'report_schedules']) {
    counts[t] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n ?? 0
  }
  return counts
}
