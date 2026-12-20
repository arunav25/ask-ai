import { addDays, formatDate, localDateOf, parseDate, startOfLocalDay } from '../../domain/policy.js'
import type { Channel, InvoiceStatus } from '../../domain/types.js'
import { fixedClock, sequentialIds } from '../../runtime.js'
import type { Db } from '../db.js'
import { createRepos } from '../repos/index.js'
import { COMMERCE_TABLES, seedCommerce } from './commerce.js'

/** A Monday, fixed forever so seeded rows never drift. The evaluation clock must equal it. */
export const SEED_CLOCK_ISO = '2026-01-05T09:00:00.000Z'
/** Monday 04:00 local, so local "today" is 2026-01-05. Last week is [2025-12-29T05:00Z, 2026-01-05T05:00Z). */
export const SEED_TIMEZONE = 'America/New_York'

const SEED = new Date(SEED_CLOCK_ISO)
const TODAY = localDateOf(SEED, SEED_TIMEZONE)
const WS = 'default'

/** ISO UTC instant of a local wall time (winter dates only, so the offset is fixed per day). */
function at(date: string, hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  return new Date(startOfLocalDay(parseDate(date), SEED_TIMEZONE).getTime() + ((h ?? 0) * 60 + (m ?? 0)) * 60_000).toISOString()
}
const plusHours = (iso: string, h: number): string => new Date(Date.parse(iso) + h * 3_600_000).toISOString()
/** Local due date that is `n` days before local today. */
const daysAgo = (n: number): string => formatDate(addDays(TODAY, -n))

type Comm = 'replied' | 'outbound' | 'inbound-before' | 'none'
type Booking = 'booked' | 'cancelled' | 'completed' | null
interface LeadFx {
  id: string
  who: [string, string]
  created: string
  campaign: string
  status?: 'new' | 'contacted'
  comm?: Comm
  booking?: Booking
}

/** Legacy J6 invoices carry only a total, no lines. */
const NO_LINES = { issuedAt: null, voidedAt: null, subtotalCents: 0, taxCents: 0, discountCents: 0, region: null, quoteId: null, notes: null }

const D = (date: string, hhmm = '10:00'): string => at(date, hhmm)
const LEADS: LeadFx[] = [
  // J3: new leads, created before last week.
  { id: 'lead-j3-unbooked-1', who: ['Iris', 'Vale'], created: D('2025-12-22'), campaign: 'camp-newsletter' },
  { id: 'lead-j3-unbooked-2', who: ['Jon', 'Marsh'], created: D('2025-12-23'), campaign: 'camp-google-brand' },
  { id: 'lead-j3-unbooked-3', who: ['Kira', 'Lund'], created: D('2025-12-24'), campaign: 'camp-newsletter' },
  { id: 'lead-j3-booked-1', who: ['Liam', 'Ortega'], created: D('2025-12-22', '11:00'), campaign: 'camp-google-brand', booking: 'booked' },
  { id: 'lead-j3-booked-2', who: ['Mona', 'Quist'], created: D('2025-12-23', '11:00'), campaign: 'camp-newsletter', booking: 'booked' },
  { id: 'lead-j3-cancelled-only-1', who: ['Nate', 'Rowe'], created: D('2025-12-24', '11:00'), campaign: 'camp-google-brand', booking: 'cancelled' },
  { id: 'lead-j3-cancelled-only-2', who: ['Opal', 'Serrano'], created: D('2025-12-26'), campaign: 'camp-newsletter', booking: 'cancelled' },
  { id: 'lead-j3-completed-1', who: ['Pia', 'Tran'], created: D('2025-12-26', '11:00'), campaign: 'camp-google-brand', booking: 'completed' },
  // J4 and J5: last week, with the window edges.
  { id: 'lead-j4-edge-start', who: ['Quinn', 'Ahmed'], created: '2025-12-29T05:00:00.000Z', campaign: 'camp-google-brand' },
  { id: 'lead-j4-replied-1', who: ['Rafa', 'Bell'], created: D('2025-12-29', '09:00'), campaign: 'camp-fb-spring', status: 'contacted', comm: 'replied' },
  { id: 'lead-j4-replied-2', who: ['Sofia', 'Cruz'], created: D('2025-12-30'), campaign: 'camp-google-brand', status: 'contacted', comm: 'replied' },
  { id: 'lead-j4-outbound-only-1', who: ['Theo', 'Dunn'], created: D('2025-12-30', '14:00'), campaign: 'camp-fb-spring', status: 'contacted', comm: 'outbound' },
  { id: 'lead-j4-outbound-only-2', who: ['Uma', 'Eze'], created: D('2025-12-31'), campaign: 'camp-newsletter', status: 'contacted', comm: 'outbound' },
  { id: 'lead-j4-inbound-before-1', who: ['Vic', 'Frost'], created: D('2025-12-31', '15:00'), campaign: 'camp-fb-spring', status: 'contacted', comm: 'inbound-before' },
  { id: 'lead-j4-never-1', who: ['Wren', 'Gale'], created: D('2026-01-01'), campaign: 'camp-google-brand' },
  { id: 'lead-j4-never-2', who: ['Xavi', 'Hart'], created: D('2026-01-02'), campaign: 'camp-newsletter' },
  { id: 'lead-j4-never-3-fb', who: ['Yara', 'Ito'], created: D('2026-01-02', '15:00'), campaign: 'camp-fb-spring' },
  { id: 'lead-j4-booked-fb', who: ['Zane', 'Jove'], created: D('2026-01-03'), campaign: 'camp-fb-spring', booking: 'booked' },
  { id: 'lead-j4-booked-replied', who: ['Abel', 'Knox'], created: D('2026-01-04'), campaign: 'camp-google-brand', status: 'contacted', comm: 'replied', booking: 'booked' },
  { id: 'lead-j4-edge-end', who: ['Bria', 'Lowe'], created: '2026-01-05T05:00:00.000Z', campaign: 'camp-fb-spring' },
  { id: 'lead-j4-before', who: ['Cole', 'Moss'], created: '2025-12-29T04:59:59.999Z', campaign: 'camp-fb-spring' },
  { id: 'lead-j4-after', who: ['Dara', 'Nash'], created: '2026-01-05T05:00:00.001Z', campaign: 'camp-fb-spring' },
  // J5: a Facebook lead from long before last week.
  { id: 'lead-j5-fb-old', who: ['Eben', 'Pike'], created: D('2025-12-15'), campaign: 'camp-fb-spring' },
]

const REPS: Array<[string, string, string, boolean]> = [
  ['u-rep-ana', 'Ana Reyes', 'rep', true],
  ['u-rep-ben', 'Ben Fischer', 'rep', true],
  ['u-rep-cleo', 'Cleo Adams', 'rep', true],
  ['u-rep-dev', 'Dev Patel', 'rep', false],
  ['u-rep-eli', 'Eli Brooks', 'rep', true],
  ['u-mgr-fay', 'Fay Morgan', 'manager', true],
]

interface InvoiceFx {
  id: string
  status: InvoiceStatus
  overdue: number
  who: [string, string]
  customer?: string
}
const INVOICES: InvoiceFx[] = [
  { id: 'inv-j6-d14', status: 'open', overdue: 14, who: ['Gil', 'Archer'] },
  { id: 'inv-j6-d15', status: 'open', overdue: 15, who: ['Hana', 'Boyd'] },
  { id: 'inv-j6-d16', status: 'open', overdue: 16, who: ['Ivo', 'Clarke'] },
  { id: 'inv-j6-d16-reminded-week', status: 'open', overdue: 16, who: ['Jada', 'Doyle'], customer: 'reminded-week' },
  { id: 'inv-j6-d19-same-customer', status: 'open', overdue: 19, who: ['Jada', 'Doyle'], customer: 'reminded-week' },
  { id: 'inv-j6-d17-reminded-lastweek', status: 'open', overdue: 17, who: ['Kofi', 'Egan'] },
  { id: 'inv-j6-d18-draft-reminder-only', status: 'open', overdue: 18, who: ['Lena', 'Fox'] },
  { id: 'inv-j6-d20-never-reminded', status: 'open', overdue: 20, who: ['Milo', 'Grant'] },
  { id: 'inv-j6-d16-paid', status: 'paid', overdue: 16, who: ['Nia', 'Hale'] },
  { id: 'inv-j6-d16-void', status: 'void', overdue: 16, who: ['Orin', 'Ives'] },
  { id: 'inv-j6-d16-draft', status: 'draft', overdue: 16, who: ['Pam', 'Jett'] },
]

/** Named fixture groups. Tests and the README use these as the source of truth. */
export const SEED_FIXTURE_IDS = {
  j3Unbooked: ['lead-j3-unbooked-1', 'lead-j3-unbooked-2', 'lead-j3-unbooked-3'],
  j3Booked: ['lead-j3-booked-1', 'lead-j3-booked-2'],
  j3CancelledOnly: ['lead-j3-cancelled-only-1', 'lead-j3-cancelled-only-2'],
  j3Completed: ['lead-j3-completed-1'],
  j4Window: LEADS.filter((l) => l.id.startsWith('lead-j4-') && !['edge-end', 'before', 'after'].some((s) => l.id.endsWith(s))).map((l) => l.id),
  j4Outside: ['lead-j4-edge-end', 'lead-j4-before', 'lead-j4-after'],
  facebookCampaign: 'FB-2026-SPRING',
  reps: REPS.map((r) => r[0]),
} as const

export function seedDomain(db: Db): Record<string, number> {
  if (db.get('SELECT 1 AS x FROM workspace_settings LIMIT 1')) return {}
  const clock = fixedClock(SEED_CLOCK_ISO)
  const r = createRepos(db, clock, sequentialIds('unused'), WS)
  const phone = ((n) => () => `+1-555-01${String(++n).padStart(2, '0')}`)(0)
  const mail = (f: string, l: string): string => `${f}.${l}@example.com`.toLowerCase()

  db.transaction(() => {
    const now = SEED_CLOCK_ISO
    db.run(
      'INSERT INTO workspace_settings (id, timezone, week_start, reminder_template_id, version, created_at, updated_at) VALUES (?, ?, ?, NULL, 1, ?, ?)',
      WS,
      SEED_TIMEZONE,
      'monday',
      now,
      now,
    )
    for (const [id, name, role, active] of REPS) {
      r.users.insert({ id, name, email: `${id.replace(/^u-/, '')}@example.com`, role: role as 'rep' | 'manager', active, title: null, phone: null, deactivatedAt: null })
    }
    r.teams.insert({ id: 'team-sales', name: 'Sales', assignmentStrategy: 'least_loaded', managerId: null, archived: false })
    r.teams.insert({ id: 'team-support', name: 'Support', assignmentStrategy: 'round_robin', managerId: null, archived: false })
    for (const u of REPS.map((x) => x[0])) r.teamMembers.insert({ id: `tm-sales-${u}`, teamId: 'team-sales', userId: u, active: true })
    for (const u of ['u-rep-dev', 'u-rep-eli']) r.teamMembers.insert({ id: `tm-support-${u}`, teamId: 'team-support', userId: u, active: true })

    // Availability: Mon to Fri 09:00-17:00 local in the seed week. Eli has time off over the seed day.
    for (const u of ['u-rep-ana', 'u-rep-ben', 'u-rep-cleo', 'u-rep-dev', 'u-rep-eli']) {
      for (let i = 0; i < 5; i++) {
        const day = formatDate(addDays(TODAY, i))
        r.availability.insert({ id: `av-${u}-${day}`, userId: u, kind: 'working', startsAt: at(day, '09:00'), endsAt: at(day, '17:00') })
      }
    }
    r.availability.insert({ id: 'av-u-rep-eli-timeoff', userId: 'u-rep-eli', kind: 'time_off', startsAt: at('2026-01-05', '00:00'), endsAt: at('2026-01-07', '00:00') })

    for (const [id, name, domain, owner] of [
      ['co-acme', 'Acme Corp', 'acme.example.com', 'u-rep-ana'],
      ['co-northwind', 'Northwind Traders', 'northwind.example.com', 'u-rep-ben'],
      ['co-globex', 'Globex', 'globex.example.com', null],
      ['co-initech', 'Initech', 'initech.example.com', 'u-rep-cleo'],
    ] as const) {
      r.companies.insert({ id, name, domain, ownerId: owner })
    }

    // J7: two Sarahs with different companies, emails and owners, and one unique name.
    r.contacts.insert({ id: 'contact-sarah-chen', firstName: 'Sarah', lastName: 'Chen', email: 'sarah.chen@acme.example.com', phone: phone(), companyId: 'co-acme', ownerId: 'u-rep-ana', marketingOptIn: true, archived: false })
    r.contacts.insert({ id: 'contact-sarah-okafor', firstName: 'Sarah', lastName: 'Okafor', email: 'sarah.okafor@northwind.example.com', phone: phone(), companyId: 'co-northwind', ownerId: 'u-rep-ben', marketingOptIn: true, archived: false })
    r.contacts.insert({ id: 'contact-unique-omar', firstName: 'Omar', lastName: 'Haddad', email: 'omar.haddad@globex.example.com', phone: phone(), companyId: 'co-globex', ownerId: null, marketingOptIn: false, archived: false })

    for (const [id, name, channel, ext] of [
      ['camp-fb-spring', 'Facebook Spring Leads', 'facebook', 'FB-2026-SPRING'],
      ['camp-google-brand', 'Google Brand Search', 'email', 'GG-2026-BRAND'],
      ['camp-newsletter', 'Monthly Newsletter', 'email', 'NL-2026-JAN'],
    ] as const) {
      r.campaigns.insert({ id, name, channel, externalCampaignId: ext, status: 'active', goal: null, startsAt: null, endsAt: null, launchedAt: SEED_CLOCK_ISO })
    }

    r.templates.insert({
      id: 'tpl-invoice-reminder', name: 'Invoice reminder', kind: 'email',
      subject: 'Reminder: invoice {{invoice.number}} is overdue',
      body: 'Hi {{customer.firstName}}, invoice {{invoice.number}} for {{invoice.amount}} was due on {{invoice.dueDate}}. Please pay at your earliest convenience.',
    })
    r.templates.insert({ id: 'tpl-welcome', name: 'Welcome', kind: 'email', subject: 'Welcome, {{customer.firstName}}', body: 'Thanks for getting in touch. A rep will contact you soon.' })
    r.templates.insert({ id: 'tpl-followup-sms', name: 'Follow-up SMS', kind: 'sms', subject: null, body: 'Hi {{customer.firstName}}, can we book a call this week?' })
    db.run("UPDATE workspace_settings SET reminder_template_id = 'tpl-invoice-reminder' WHERE id = ?", WS)

    // Leads, their contacts, bookings and conversations.
    LEADS.forEach((l) => {
      const contactId = `contact-${l.id.replace(/^lead-/, '')}`
      const [first, last] = l.who
      r.contacts.insert({ id: contactId, createdAt: l.created, firstName: first, lastName: last, email: mail(first, last), phone: phone(), companyId: null, ownerId: null, marketingOptIn: true, archived: false })
      r.leads.insert({ id: l.id, createdAt: l.created, contactId, campaignId: l.campaign, status: l.status ?? 'new', ownerId: null, source: l.campaign === 'camp-fb-spring' ? 'facebook' : 'web' })
      if (l.booking) {
        const day = formatDate(addDays(localDateOf(new Date(l.created), SEED_TIMEZONE), 7))
        r.appointments.insert({
          id: `appt-${l.id.replace(/^lead-/, '')}`, createdAt: l.created, contactId, leadId: l.id, repId: 'u-rep-ana',
          status: l.booking, startsAt: at(day, '13:00'), endsAt: at(day, '13:30'),
        })
      }
      const comm = l.comm ?? 'none'
      if (comm === 'none') return
      const channel: Channel = l.campaign === 'camp-fb-spring' ? 'facebook' : 'email'
      const out = comm === 'inbound-before' ? plusHours(l.created, 2) : plusHours(l.created, 1)
      const inn = comm === 'inbound-before' ? plusHours(l.created, 1) : plusHours(l.created, 3)
      const msgs: Array<['outbound' | 'inbound', string]> = []
      if (comm === 'inbound-before') msgs.push(['inbound', inn], ['outbound', out])
      else {
        msgs.push(['outbound', out])
        if (comm === 'replied') msgs.push(['inbound', inn])
      }
      const convId = `conv-${l.id.replace(/^lead-/, '')}`
      r.crmConversations.insert({ id: convId, createdAt: l.created, contactId, leadId: l.id, channel, lastMessageAt: msgs[msgs.length - 1]?.[1] ?? null })
      msgs.forEach(([direction, sentAt], i) => {
        r.crmMessages.insert({ id: `msg-${convId.replace(/^conv-/, '')}-${i + 1}`, createdAt: sentAt, conversationId: convId, direction, channel, body: direction === 'outbound' ? 'Hi, thanks for your interest. Can we talk this week?' : 'Yes, that works for me.', sentAt })
      })
    })
    r.leads.insert({ id: 'lead-sarah-chen', createdAt: D('2025-12-20'), contactId: 'contact-sarah-chen', campaignId: 'camp-google-brand', status: 'qualified', ownerId: 'u-rep-ana', source: 'web' })

    // Tasks: Ana and Ben carry 1 open task each (a tie). Cleo carries 5 (overloaded).
    const prior: Array<[string, string, string]> = [
      ['task-prior-1', 'lead-j4-never-1', 'u-rep-ana'],
      ['task-prior-2', 'lead-j4-never-2', 'u-rep-ben'],
      ['task-prior-3', 'lead-j4-outbound-only-1', 'u-rep-cleo'],
    ]
    for (const [id, leadId, owner] of prior) {
      r.tasks.insert({ id, title: 'Follow up with lead', leadId, contactId: null, ownerId: owner, dueDate: '2026-01-06', status: 'open', idempotencyKey: `prior-run-1:${leadId}` })
    }
    for (let i = 1; i <= 4; i++) r.tasks.insert({ id: `task-cleo-${i}`, title: `Cleo backlog ${i}`, leadId: null, contactId: null, ownerId: 'u-rep-cleo', dueDate: '2026-01-09', status: 'open', idempotencyKey: null })
    r.tasks.insert({ id: 'task-ana-done', title: 'Send proposal', leadId: null, contactId: 'contact-sarah-chen', ownerId: 'u-rep-ana', dueDate: '2025-12-30', status: 'done', idempotencyKey: null })

    // J6 invoices, customers and reminder history.
    const customers = new Map<string, string>()
    for (const inv of INVOICES) {
      const key = inv.customer ?? inv.id
      let contactId = customers.get(key)
      if (!contactId) {
        contactId = `contact-cust-${key.replace(/^inv-j6-/, '')}`
        customers.set(key, contactId)
        const [first, last] = inv.who
        r.contacts.insert({ id: contactId, createdAt: '2025-11-03T15:00:00.000Z', firstName: first, lastName: last, email: mail(first, last), phone: phone(), companyId: null, ownerId: 'u-rep-ben', marketingOptIn: false, archived: false })
      }
      r.invoices.insert({
        id: inv.id, createdAt: '2025-11-10T15:00:00.000Z', number: `INV-${inv.id.replace(/^inv-j6-/, '').toUpperCase()}`,
        contactId, companyId: null, status: inv.status, dueDate: daysAgo(inv.overdue), amountCents: 120_000 + inv.overdue * 100, currency: 'USD', ...NO_LINES,
      })
    }
    const remind = (id: string, key: string, invoiceId: string, status: 'sent' | 'draft', sentAt: string | null): void => {
      r.emails.insert({
        id, createdAt: sentAt ?? '2026-01-02T15:00:00.000Z', contactId: customers.get(key) ?? '', templateId: 'tpl-invoice-reminder', invoiceId,
        kind: 'reminder', status, subject: 'Reminder: invoice overdue', body: 'Please pay your overdue invoice.', sentAt,
      })
    }
    remind('email-rem-week', 'reminded-week', 'inv-j6-d16-reminded-week', 'sent', at('2026-01-05', '00:30'))
    // The last-week customer has one reminder on Sunday 23:30 local (just before this week) and one earlier.
    remind('email-rem-lastweek-1', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d17-reminded-lastweek', 'sent', at('2025-12-30', '10:00'))
    remind('email-rem-lastweek-2', 'inv-j6-d17-reminded-lastweek', 'inv-j6-d17-reminded-lastweek', 'sent', at('2026-01-04', '23:30'))
    remind('email-rem-draft', 'inv-j6-d18-draft-reminder-only', 'inv-j6-d18-draft-reminder-only', 'draft', null)
    r.emails.insert({ id: 'email-hist-chen', createdAt: D('2025-12-28'), contactId: 'contact-sarah-chen', templateId: 'tpl-welcome', invoiceId: null, kind: 'general', status: 'sent', subject: 'Welcome, Sarah', body: 'Thanks for getting in touch.', sentAt: D('2025-12-28') })

    r.appointments.insert({ id: 'appt-hist-chen', createdAt: D('2025-12-18'), contactId: 'contact-sarah-chen', leadId: 'lead-sarah-chen', repId: 'u-rep-ana', status: 'completed', startsAt: at('2025-12-19', '10:00'), endsAt: at('2025-12-19', '10:30') })
    r.appointments.insert({ id: 'appt-hist-okafor', createdAt: D('2025-12-18'), contactId: 'contact-sarah-okafor', leadId: null, repId: 'u-rep-ben', status: 'completed', startsAt: at('2025-12-19', '14:00'), endsAt: at('2025-12-19', '14:30') })
    seedCommerce(r)
  })

  const counts: Record<string, number> = {}
  for (const t of ['users', 'teams', 'team_members', 'companies', 'contacts', 'campaigns', 'leads', 'message_templates', 'invoices', 'crm_conversations', 'crm_messages', 'emails', 'appointments', 'availability', 'tasks', ...COMMERCE_TABLES]) {
    counts[t] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n ?? 0
  }
  return counts
}
