import { fixedClock, sequentialIds } from '../../runtime.js'
import type { Db } from '../db.js'
import { createRepos } from '../repos/index.js'
import { SEED_CLOCK_ISO } from './index.js'

const WS = 'default'
/** A fixed instant `n` days before the seed clock, at 10:00 UTC. */
const day = (n: number): string => new Date(Date.parse('2026-01-05T10:00:00.000Z') - n * 86_400_000).toISOString()

/** Named fixtures of the CRM core catalog. Tests treat these ids as the source of truth. */
export const CATALOG_FIXTURE_IDS = {
  defaultPipeline: 'pipe-default',
  legacyPipeline: 'pipe-legacy',
  stages: ['stage-prospecting', 'stage-qualified', 'stage-proposal', 'stage-negotiation', 'stage-contract'],
  legacyStages: ['stage-legacy-1', 'stage-legacy-2'],
  openOpportunities: ['opp-chen-acme', 'opp-okafor-northwind', 'opp-omar-globex', 'opp-initech-renewal', 'opp-omar-small'],
  wonOpportunity: 'opp-okafor-won',
  lostOpportunity: 'opp-initech-lost',
  dupContacts: ['contact-dup-whitfield-a', 'contact-dup-whitfield-b'],
  dupLeads: ['lead-dup-whitfield-a', 'lead-dup-whitfield-b'],
  dupCompanies: ['co-dup-globex-a', 'co-dup-globex-b'],
  dupCompanyContacts: ['contact-dupco-a1', 'contact-dupco-a2', 'contact-dupco-b1', 'contact-dupco-b2'],
  dupCompanyOpportunities: ['opp-dupco-a', 'opp-dupco-b'],
  convertedLead: 'lead-okafor',
  unqualifiedLead: 'lead-omar-unqualified',
  qualifiedLead: 'lead-sarah-chen',
  tasks: ['task-chen-proposal', 'task-chen-call', 'task-okafor-contract', 'task-okafor-done', 'task-okafor-cancelled', 'task-omar-intro'],
  dupTasks: ['task-dup-a', 'task-dup-b'],
  notes: ['note-chen-kickoff', 'note-chen-pricing', 'note-okafor-renewal', 'note-omar-intro', 'note-acme-account', 'note-dup-a', 'note-dup-b'],
  tags: { vip: 'tag-vip', atRisk: 'tag-at-risk', renewal: 'tag-renewal', webinar: 'tag-webinar', unused: 'tag-unused' },
  smartLists: ['sl-acme-contacts', 'sl-open-opps-5k', 'sl-overdue-tasks'],
  fields: { lifecycle: 'cf-contact-lifecycle', linkedin: 'cf-contact-linkedin', employees: 'cf-company-employees', renewal: 'cf-opp-renewal' },
} as const

type Opp = [id: string, name: string, contact: string | null, company: string | null, lead: string | null, stage: string, owner: string | null, value: number, status: 'open' | 'won' | 'lost']
const OPPS: Opp[] = [
  ['opp-chen-acme', 'Acme platform rollout', 'contact-sarah-chen', 'co-acme', 'lead-sarah-chen', 'stage-prospecting', 'u-rep-ana', 1_200_000, 'open'],
  ['opp-okafor-northwind', 'Northwind expansion', 'contact-sarah-okafor', 'co-northwind', 'lead-okafor', 'stage-qualified', 'u-rep-ben', 800_000, 'open'],
  ['opp-omar-globex', 'Globex pilot', 'contact-unique-omar', 'co-globex', null, 'stage-proposal', 'u-rep-ana', 450_000, 'open'],
  ['opp-initech-renewal', 'Initech renewal', null, 'co-initech', null, 'stage-negotiation', 'u-rep-cleo', 600_000, 'open'],
  ['opp-omar-small', 'Globex add-on seats', 'contact-unique-omar', 'co-globex', null, 'stage-prospecting', null, 250_000, 'open'],
  ['opp-okafor-won', 'Northwind starter', 'contact-sarah-okafor', 'co-northwind', null, 'stage-contract', 'u-rep-ben', 300_000, 'won'],
  ['opp-initech-lost', 'Initech upsell', null, 'co-initech', null, 'stage-qualified', 'u-rep-cleo', 900_000, 'lost'],
  ['opp-dupco-a', 'Globex Industries support', 'contact-dupco-a1', 'co-dup-globex-a', null, 'stage-prospecting', 'u-rep-ben', 100_000, 'open'],
  ['opp-dupco-b', 'Globex Industries training', 'contact-dupco-b1', 'co-dup-globex-b', null, 'stage-qualified', 'u-rep-ben', 150_000, 'open'],
]

/** Linked fixtures for modules M01 to M10. Idempotent on its own: it does nothing once the default pipeline exists. */
export function seedCatalog(db: Db): void {
  if (!db.get('SELECT 1 AS x FROM workspace_settings LIMIT 1')) return
  if (db.get('SELECT 1 AS x FROM pipelines LIMIT 1')) return
  const r = createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('unused'), WS)

  db.transaction(() => {
    // Pipelines.
    r.pipelines.insert({ id: 'pipe-default', name: 'Sales pipeline', archived: false, isDefault: true })
    ;[['prospecting', 'Prospecting', 10], ['qualified', 'Qualified', 25], ['proposal', 'Proposal', 50], ['negotiation', 'Negotiation', 75], ['contract', 'Contract', 90]].forEach(([k, name, p], i) => {
      r.pipelineStages.insert({ id: `stage-${k}`, pipelineId: 'pipe-default', name: name as string, position: i + 1, winProbability: p as number })
    })
    r.pipelines.insert({ id: 'pipe-legacy', name: 'Legacy pipeline', archived: true, isDefault: false })
    r.pipelineStages.insert({ id: 'stage-legacy-1', pipelineId: 'pipe-legacy', name: 'Open', position: 1, winProbability: 20 })
    r.pipelineStages.insert({ id: 'stage-legacy-2', pipelineId: 'pipe-legacy', name: 'Closed', position: 2, winProbability: 100 })

    // People: preferences on the J7 contacts, duplicates for the merge tests.
    const prefs = '{"email":true,"sms":false,"phone":true}'
    db.run("UPDATE contacts SET communication_preferences = ? WHERE id IN ('contact-sarah-chen','contact-sarah-okafor')", prefs)
    r.contacts.insert({ id: 'contact-dup-whitfield-a', createdAt: day(30), firstName: 'Dana', lastName: 'Whitfield', email: 'dana.whitfield@acme.example.com', phone: '+1-555-0198', companyId: 'co-acme', ownerId: 'u-rep-ana', marketingOptIn: true, archived: false })
    r.contacts.insert({ id: 'contact-dup-whitfield-b', createdAt: day(20), firstName: 'Dana', lastName: 'Whitfield', email: 'dana.w@mail.example.com', phone: '+1-555-0198', companyId: null, ownerId: null, marketingOptIn: false, archived: false })
    r.companies.insert({ id: 'co-dup-globex-a', createdAt: day(40), name: 'Globex Industries', domain: 'globex-industries.example.com', ownerId: 'u-rep-ben' })
    r.companies.insert({ id: 'co-dup-globex-b', createdAt: day(35), name: 'Globex Industries Inc', domain: null, ownerId: null })
    ;[['a1', 'Rae', 'Lin', 'co-dup-globex-a'], ['a2', 'Sol', 'Mura', 'co-dup-globex-a'], ['b1', 'Tess', 'Noor', 'co-dup-globex-b'], ['b2', 'Uri', 'Pace', 'co-dup-globex-b']].forEach(([k, f, l, co], i) => {
      r.contacts.insert({ id: `contact-dupco-${k}`, createdAt: day(25 - i), firstName: f as string, lastName: l as string, email: `${f}.${l}@globex-industries.example.com`.toLowerCase(), phone: null, companyId: co as string, ownerId: null, marketingOptIn: false, archived: false })
    })
    r.contactRelationships.insert({ id: 'rel-chen-okafor', contactId: 'contact-sarah-chen', relatedContactId: 'contact-sarah-okafor', type: 'colleague' })
    r.contactRelationships.insert({ id: 'rel-dup-a-chen', contactId: 'contact-dup-whitfield-a', relatedContactId: 'contact-sarah-chen', type: 'colleague' })
    r.contactRelationships.insert({ id: 'rel-dup-b-chen', contactId: 'contact-dup-whitfield-b', relatedContactId: 'contact-sarah-chen', type: 'colleague' })
    r.contactRelationships.insert({ id: 'rel-dup-b-omar', contactId: 'contact-dup-whitfield-b', relatedContactId: 'contact-unique-omar', type: 'referrer' })
    r.companies.insert({ id: 'co-archived-oldco', createdAt: day(90), name: 'Oldco', domain: 'oldco.example.com', ownerId: null, archived: true })

    // Leads.
    db.run("UPDATE leads SET score = 72, qualification_json = ? WHERE id = 'lead-sarah-chen'", '{"budget":"approved","timeline":"Q1"}')
    r.leads.insert({ id: 'lead-okafor', createdAt: day(45), contactId: 'contact-sarah-okafor', campaignId: null, status: 'converted', ownerId: 'u-rep-ben', source: 'referral', score: 90, convertedOpportunityId: 'opp-okafor-northwind' })
    r.leads.insert({ id: 'lead-omar-unqualified', createdAt: day(28), contactId: 'contact-unique-omar', campaignId: 'camp-newsletter', status: 'unqualified', ownerId: null, source: 'web', score: 15, disqualifiedReason: 'No budget this year' })
    r.leads.insert({ id: 'lead-dup-whitfield-a', createdAt: day(30), contactId: 'contact-dup-whitfield-a', campaignId: 'camp-google-brand', status: 'contacted', ownerId: 'u-rep-ana', source: 'web', score: 40 })
    r.leads.insert({ id: 'lead-dup-whitfield-b', createdAt: day(20), contactId: 'contact-dup-whitfield-b', campaignId: 'camp-newsletter', status: 'new', ownerId: null, source: 'web', score: 10 })

    // Opportunities.
    for (const [id, name, contactId, companyId, leadId, stageId, ownerId, valueCents, status] of OPPS) {
      r.opportunities.insert({
        id, createdAt: day(15), name, contactId, companyId, leadId, pipelineId: 'pipe-default', stageId, ownerId, valueCents, currency: 'USD',
        expectedClose: status === 'open' ? '2026-03-31' : null, status,
        lostReason: status === 'lost' ? 'Chose a competitor on price' : null,
        closedAt: status === 'open' ? null : day(5),
      })
    }

    // Tasks.
    type Task = [string, string, string | null, string | null, 'low' | 'normal' | 'high' | 'urgent', string | null, 'open' | 'done' | 'cancelled', string | null]
    const tasks: Task[] = [
      ['task-chen-proposal', 'Send revised proposal', 'contact-sarah-chen', 'u-mgr-fay', 'high', '2026-01-08', 'open', 'Include the volume discount.'],
      ['task-chen-call', 'Call about contract terms', 'contact-sarah-chen', 'u-mgr-fay', 'normal', '2026-01-02', 'open', null],
      ['task-okafor-contract', 'Prepare renewal contract', 'contact-sarah-okafor', 'u-mgr-fay', 'urgent', '2026-01-10', 'open', 'Legal review needed.'],
      ['task-okafor-done', 'Kickoff call', 'contact-sarah-okafor', 'u-rep-ben', 'normal', '2025-12-20', 'done', null],
      ['task-okafor-cancelled', 'Send brochure', 'contact-sarah-okafor', 'u-rep-ben', 'low', '2025-12-22', 'cancelled', null],
      ['task-omar-intro', 'Intro call', 'contact-unique-omar', null, 'low', null, 'open', null],
      ['task-dup-a', 'Confirm Dana details', 'contact-dup-whitfield-a', 'u-mgr-fay', 'normal', '2026-01-12', 'open', null],
      ['task-dup-b', 'Send Dana a quote', 'contact-dup-whitfield-b', null, 'normal', '2026-01-14', 'open', null],
    ]
    tasks.forEach(([id, title, contactId, ownerId, priority, dueDate, status, description], i) => {
      r.tasks.insert({ id, createdAt: day(14 - i), title, leadId: null, contactId, ownerId, dueDate, status, idempotencyKey: `seed:${id}`, description, priority, completedAt: status === 'done' ? day(10) : null })
    })

    // Notes with revisions, and links.
    type Note = [string, string | null, string, boolean, string | null, Array<[string, string]>, string?]
    const notes: Note[] = [
      ['note-chen-kickoff', 'Kickoff summary', 'Sarah wants a phased rollout starting with the sales team.', true, 'u-rep-ana', [['contact', 'contact-sarah-chen'], ['opportunity', 'opp-chen-acme']], 'Sarah wants a rollout.'],
      ['note-chen-pricing', null, 'Pricing discussed. She asked for an annual discount.', false, 'u-rep-ana', [['contact', 'contact-sarah-chen']]],
      ['note-okafor-renewal', 'Renewal plan', 'Renewal is due in June. Budget is confirmed.', false, 'u-rep-ben', [['contact', 'contact-sarah-okafor'], ['company', 'co-northwind']], 'Renewal is due in June.'],
      ['note-omar-intro', 'Intro', 'Omar is evaluating three vendors.', false, null, [['contact', 'contact-unique-omar']]],
      ['note-acme-account', 'Account overview', 'Acme has 250 staff and two offices.', false, 'u-rep-ana', [['company', 'co-acme']]],
      ['note-dup-a', 'Dana first call', 'Dana prefers email.', false, 'u-rep-ana', [['contact', 'contact-dup-whitfield-a']]],
      ['note-dup-b', 'Dana second form', 'Dana filled in the web form again.', false, null, [['contact', 'contact-dup-whitfield-b']]],
    ]
    notes.forEach(([id, title, body, pinned, authorId, links, firstBody], i) => {
      r.notes.insert({ id, createdAt: day(12 - i), title, body, pinned, authorId })
      let rev = 1
      if (firstBody) r.noteRevisions.insert({ id: `${id}-r1`, createdAt: day(12 - i), noteId: id, revision: rev++, title, body: firstBody, editedBy: authorId })
      r.noteRevisions.insert({ id: `${id}-r${rev}`, createdAt: day(12 - i), noteId: id, revision: rev, title, body, editedBy: authorId })
      links.forEach(([entityType, entityId], j) => r.noteLinks.insert({ id: `${id}-l${j + 1}`, createdAt: day(12 - i), noteId: id, entityType: entityType as 'contact', entityId }))
    })

    // Tags.
    for (const [id, name, color] of [['tag-vip', 'VIP', '#d4af37'], ['tag-at-risk', 'At risk', '#cc3333'], ['tag-renewal', 'Renewal', '#3366cc'], ['tag-webinar', 'Webinar', '#33aa66'], ['tag-unused', 'unused-tag', '#999999']] as const) {
      r.tags.insert({ id, name, nameKey: name.toLowerCase(), color })
    }
    const assign: Array<[string, string, string]> = [
      ['tag-vip', 'contact', 'contact-sarah-chen'], ['tag-vip', 'company', 'co-acme'], ['tag-vip', 'opportunity', 'opp-chen-acme'], ['tag-vip', 'contact', 'contact-dup-whitfield-a'],
      ['tag-at-risk', 'contact', 'contact-sarah-okafor'], ['tag-at-risk', 'lead', 'lead-okafor'], ['tag-at-risk', 'contact', 'contact-unique-omar'],
      ['tag-renewal', 'company', 'co-northwind'], ['tag-renewal', 'opportunity', 'opp-okafor-northwind'], ['tag-renewal', 'contact', 'contact-dup-whitfield-b'],
      ['tag-webinar', 'contact', 'contact-sarah-chen'], ['tag-webinar', 'contact', 'contact-unique-omar'], ['tag-webinar', 'lead', 'lead-sarah-chen'], ['tag-webinar', 'contact', 'contact-dup-whitfield-b'],
    ]
    assign.forEach(([tagId, entityType, entityId], i) => r.tagAssignments.insert({ id: `ta-${String(i + 1).padStart(2, '0')}`, tagId, entityType: entityType as 'contact', entityId }))

    // Smart lists.
    const lists: Array<[string, string, string, unknown]> = [
      ['sl-acme-contacts', 'Active contacts with Acme', 'contacts', { all: [{ field: 'companyId', op: 'eq', value: 'co-acme' }, { field: 'archived', op: 'eq', value: false }] }],
      ['sl-open-opps-5k', 'Open opportunities over 5k', 'opportunities', { all: [{ field: 'status', op: 'eq', value: 'open' }, { field: 'valueCents', op: 'gt', value: 500_000 }] }],
      ['sl-overdue-tasks', 'Overdue open tasks', 'tasks', { all: [{ field: 'status', op: 'eq', value: 'open' }, { field: 'dueDate', op: 'lt', value: '2026-01-05' }] }],
    ]
    for (const [id, name, module, f] of lists) r.smartLists.insert({ id, name, module: module as 'contacts', filterJson: JSON.stringify(f) })

    // Custom fields and values.
    const opts = JSON.stringify([{ value: 'lead', label: 'Lead', retired: false }, { value: 'customer', label: 'Customer', retired: false }, { value: 'churned', label: 'Churned', retired: true }])
    r.customFieldDefs.insert({ id: 'cf-contact-lifecycle', module: 'contacts', key: 'lifecycle', label: 'Lifecycle stage', type: 'dropdown', help: 'Where the contact is in the customer journey.', validationJson: '{}', optionsJson: opts })
    r.customFieldDefs.insert({ id: 'cf-contact-linkedin', module: 'contacts', key: 'linkedin', label: 'LinkedIn URL', type: 'text', help: null, validationJson: '{"pattern":"^https://www\\\\.linkedin\\\\.com/","maxLength":200}', optionsJson: '[]' })
    r.customFieldDefs.insert({ id: 'cf-company-employees', module: 'companies', key: 'employee_count', label: 'Employee count', type: 'number', help: null, validationJson: '{"min":1,"integer":true}', optionsJson: '[]' })
    r.customFieldDefs.insert({ id: 'cf-opp-renewal', module: 'opportunities', key: 'renewal_date', label: 'Renewal date', type: 'date', help: null, validationJson: '{}', optionsJson: '[]' })
    const values: Array<[string, string, string, string]> = [
      ['cf-contact-lifecycle', 'contact', 'contact-sarah-chen', 'customer'], ['cf-contact-lifecycle', 'contact', 'contact-sarah-okafor', 'lead'], ['cf-contact-lifecycle', 'contact', 'contact-unique-omar', 'churned'],
      ['cf-contact-linkedin', 'contact', 'contact-sarah-chen', 'https://www.linkedin.com/in/sarah-chen'],
      ['cf-company-employees', 'company', 'co-acme', '250'], ['cf-company-employees', 'company', 'co-northwind', '1200'],
      ['cf-opp-renewal', 'opportunity', 'opp-okafor-northwind', '2026-06-30'], ['cf-opp-renewal', 'opportunity', 'opp-chen-acme', '2026-03-31'],
    ]
    values.forEach(([fieldId, entityType, entityId, valueText], i) => r.customFieldValues.insert({ id: `cfv-${i + 1}`, fieldId, entityType: entityType as 'contact', entityId, valueText }))

    // Activity: one event per seeded note, task, lead and opportunity that touches a contact, spread over Dec 2025.
    const events: Array<[string, string, string, string, string]> = []
    for (const [id, , contactId] of tasks) events.push(['task', id, contactId ?? '', 'task.created', 'Task created'])
    for (const [id, , , , links] of notes.map((n) => [n[0], 0, 0, 0, n[5]] as const)) {
      const c = links.find(([t]) => t === 'contact')?.[1]
      if (c) events.push(['note', id, c, 'note.created', 'Note added'])
    }
    for (const l of ['lead-sarah-chen:contact-sarah-chen', 'lead-okafor:contact-sarah-okafor', 'lead-omar-unqualified:contact-unique-omar', 'lead-dup-whitfield-a:contact-dup-whitfield-a', 'lead-dup-whitfield-b:contact-dup-whitfield-b']) {
      const [id, c] = l.split(':') as [string, string]
      events.push(['lead', id, c, 'lead.created', 'Lead created'])
    }
    for (const [id, , contactId] of OPPS) if (contactId) events.push(['opportunity', id, contactId, 'opportunity.created', 'Opportunity created'])
    events.forEach(([entityType, entityId, contactId, kind, summary], i) => {
      r.activityEvents.insert({ id: `act-${entityId}`, createdAt: day(30 - (i % 28)), entityType: entityType as 'task', entityId, contactId, kind, summary, actorId: 'system', occurredAt: day(30 - (i % 28)) })
    })
  })
}
