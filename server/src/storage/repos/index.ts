import type * as T from '../../domain/types.js'
import type { Clock, IdGenerator } from '../../runtime.js'
import type { Db } from '../db.js'
import { type DomainQueries, createQueries } from '../queries.js'
import { toRowCamel } from '../rowMap.js'
import { type EntityRepo, type TableSpec, createEntityRepo } from './base.js'

const SPECS = {
  users: { table: 'users', columns: ['name', 'email', 'role', 'active'], booleans: ['active'] },
  teams: { table: 'teams', columns: ['name', 'assignmentStrategy'] },
  teamMembers: { table: 'team_members', columns: ['teamId', 'userId', 'active'], booleans: ['active'] },
  companies: { table: 'companies', columns: ['name', 'domain', 'ownerId', 'archived', 'accountManagerId', 'mergedIntoId'], booleans: ['archived'] },
  contacts: {
    table: 'contacts',
    columns: ['firstName', 'lastName', 'email', 'phone', 'companyId', 'ownerId', 'marketingOptIn', 'archived', 'communicationPreferences', 'mergedIntoId'],
    booleans: ['marketingOptIn', 'archived'],
  },
  campaigns: { table: 'campaigns', columns: ['name', 'channel', 'externalCampaignId'] },
  leads: {
    table: 'leads', columns: ['contactId', 'campaignId', 'status', 'ownerId', 'source', 'score', 'qualificationJson', 'disqualifiedReason', 'convertedOpportunityId'],
  },
  templates: { table: 'message_templates', columns: ['name', 'kind', 'subject', 'body'] },
  crmConversations: { table: 'crm_conversations', columns: ['contactId', 'leadId', 'channel', 'lastMessageAt'] },
  crmMessages: { table: 'crm_messages', columns: ['conversationId', 'direction', 'channel', 'body', 'sentAt'] },
  emails: {
    table: 'emails',
    columns: ['contactId', 'templateId', 'invoiceId', 'kind', 'status', 'subject', 'body', 'sentAt'],
  },
  appointments: { table: 'appointments', columns: ['contactId', 'leadId', 'repId', 'status', 'startsAt', 'endsAt'] },
  availability: { table: 'availability', columns: ['userId', 'kind', 'startsAt', 'endsAt'] },
  tasks: {
    table: 'tasks',
    columns: ['title', 'leadId', 'contactId', 'ownerId', 'dueDate', 'status', 'idempotencyKey', 'description', 'priority', 'completedAt'],
  },
  invoices: {
    table: 'invoices',
    columns: ['number', 'contactId', 'companyId', 'status', 'dueDate', 'amountCents', 'currency'],
  },
  contactRelationships: { table: 'contact_relationships', columns: ['contactId', 'relatedContactId', 'type'] },
  activityEvents: { table: 'activity_events', columns: ['entityType', 'entityId', 'contactId', 'kind', 'summary', 'actorId', 'occurredAt'] },
  pipelines: { table: 'pipelines', columns: ['name', 'archived', 'isDefault'], booleans: ['archived', 'isDefault'] },
  pipelineStages: { table: 'pipeline_stages', columns: ['pipelineId', 'name', 'position', 'winProbability', 'archived'], booleans: ['archived'] },
  opportunities: {
    table: 'opportunities',
    columns: ['name', 'contactId', 'companyId', 'leadId', 'pipelineId', 'stageId', 'ownerId', 'valueCents', 'currency', 'expectedClose', 'status', 'lostReason', 'closedAt'],
  },
  notes: { table: 'notes', columns: ['title', 'body', 'pinned', 'authorId'], booleans: ['pinned'] },
  noteRevisions: { table: 'note_revisions', columns: ['noteId', 'revision', 'title', 'body', 'editedBy'] },
  noteLinks: { table: 'note_links', columns: ['noteId', 'entityType', 'entityId'] },
  tags: { table: 'tags', columns: ['name', 'nameKey', 'color'] },
  tagAssignments: { table: 'tag_assignments', columns: ['tagId', 'entityType', 'entityId'] },
  smartLists: { table: 'smart_lists', columns: ['name', 'module', 'filterJson'] },
  customFieldDefs: {
    table: 'custom_field_defs',
    columns: ['module', 'key', 'label', 'type', 'help', 'validationJson', 'optionsJson', 'archived'],
    booleans: ['archived'],
  },
  customFieldValues: { table: 'custom_field_values', columns: ['fieldId', 'entityType', 'entityId', 'valueText'] },
} satisfies Record<string, TableSpec>

export interface Repos {
  workspace: { get(): T.WorkspaceSettings }
  users: EntityRepo<T.User>
  teams: EntityRepo<T.Team>
  teamMembers: EntityRepo<T.TeamMember>
  companies: EntityRepo<T.Company, 'archived' | 'accountManagerId' | 'mergedIntoId'>
  contacts: EntityRepo<T.Contact, 'communicationPreferences' | 'mergedIntoId'> & { findByName(first: string, last?: string): T.Contact[] }
  campaigns: EntityRepo<T.Campaign> & { findByExternalId(id: string): T.Campaign | undefined }
  leads: EntityRepo<T.Lead, 'score' | 'qualificationJson' | 'disqualifiedReason' | 'convertedOpportunityId'>
  templates: EntityRepo<T.MessageTemplate>
  crmConversations: EntityRepo<T.CrmConversation>
  crmMessages: EntityRepo<T.CrmMessage>
  emails: EntityRepo<T.Email>
  appointments: EntityRepo<T.Appointment>
  availability: EntityRepo<T.Availability>
  tasks: EntityRepo<T.Task, 'description' | 'priority' | 'completedAt'> & { findByIdempotencyKey(key: string): T.Task | undefined }
  invoices: EntityRepo<T.Invoice>
  contactRelationships: EntityRepo<T.ContactRelationship>
  activityEvents: EntityRepo<T.ActivityEvent, 'contactId' | 'actorId'>
  pipelines: EntityRepo<T.Pipeline, 'archived' | 'isDefault'>
  pipelineStages: EntityRepo<T.PipelineStage, 'winProbability' | 'archived'>
  opportunities: EntityRepo<T.Opportunity, 'lostReason' | 'closedAt'>
  notes: EntityRepo<T.Note, 'pinned'>
  noteRevisions: EntityRepo<T.NoteRevision>
  noteLinks: EntityRepo<T.NoteLink>
  tags: EntityRepo<T.Tag>
  tagAssignments: EntityRepo<T.TagAssignment>
  smartLists: EntityRepo<T.SmartList>
  customFieldDefs: EntityRepo<T.CustomFieldDef, 'archived'>
  customFieldValues: EntityRepo<T.CustomFieldValue>
  /** Wraps dependent writes. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T
  queries: DomainQueries
}

/** Every repo is bound to one workspace, and every statement filters by it. */
export function createRepos(db: Db, clock: Clock, ids: IdGenerator, workspaceId = 'default'): Repos {
  const mk = <R extends T.BaseRow, D extends keyof R = never>(spec: TableSpec): EntityRepo<R, D> =>
    createEntityRepo<R, D>(db, clock, ids, workspaceId, spec)
  const contacts = mk<T.Contact, 'communicationPreferences' | 'mergedIntoId'>(SPECS.contacts)
  const campaigns = mk<T.Campaign>(SPECS.campaigns)
  const tasks = mk<T.Task, 'description' | 'priority' | 'completedAt'>(SPECS.tasks)
  return {
    workspace: {
      get() {
        const r = db.get<Record<string, unknown>>('SELECT * FROM workspace_settings WHERE id = ?', workspaceId)
        if (!r) throw new Error(`workspace ${workspaceId} is not set up`)
        return toRowCamel<T.WorkspaceSettings>(r)
      },
    },
    users: mk<T.User>(SPECS.users),
    teams: mk<T.Team>(SPECS.teams),
    teamMembers: mk<T.TeamMember>(SPECS.teamMembers),
    companies: mk<T.Company, 'archived' | 'accountManagerId' | 'mergedIntoId'>(SPECS.companies),
    contacts: {
      ...contacts,
      findByName(first, last) {
        return contacts
          .list({ orderBy: 'lastName' })
          .filter(
            (c) =>
              c.firstName.toLowerCase() === first.toLowerCase() &&
              (last === undefined || c.lastName.toLowerCase() === last.toLowerCase()),
          )
      },
    },
    campaigns: { ...campaigns, findByExternalId: (id) => campaigns.find({ externalCampaignId: id }) },
    leads: mk<T.Lead, 'score' | 'qualificationJson' | 'disqualifiedReason' | 'convertedOpportunityId'>(SPECS.leads),
    templates: mk<T.MessageTemplate>(SPECS.templates),
    crmConversations: mk<T.CrmConversation>(SPECS.crmConversations),
    crmMessages: mk<T.CrmMessage>(SPECS.crmMessages),
    emails: mk<T.Email>(SPECS.emails),
    appointments: mk<T.Appointment>(SPECS.appointments),
    availability: mk<T.Availability>(SPECS.availability),
    tasks: { ...tasks, findByIdempotencyKey: (key) => tasks.find({ idempotencyKey: key }) },
    invoices: mk<T.Invoice>(SPECS.invoices),
    contactRelationships: mk<T.ContactRelationship>(SPECS.contactRelationships),
    activityEvents: mk<T.ActivityEvent, 'contactId' | 'actorId'>(SPECS.activityEvents),
    pipelines: mk<T.Pipeline, 'archived' | 'isDefault'>(SPECS.pipelines),
    pipelineStages: mk<T.PipelineStage, 'winProbability' | 'archived'>(SPECS.pipelineStages),
    opportunities: mk<T.Opportunity, 'lostReason' | 'closedAt'>(SPECS.opportunities),
    notes: mk<T.Note, 'pinned'>(SPECS.notes),
    noteRevisions: mk<T.NoteRevision>(SPECS.noteRevisions),
    noteLinks: mk<T.NoteLink>(SPECS.noteLinks),
    tags: mk<T.Tag>(SPECS.tags),
    tagAssignments: mk<T.TagAssignment>(SPECS.tagAssignments),
    smartLists: mk<T.SmartList>(SPECS.smartLists),
    customFieldDefs: mk<T.CustomFieldDef, 'archived'>(SPECS.customFieldDefs),
    customFieldValues: mk<T.CustomFieldValue>(SPECS.customFieldValues),
    transaction: (fn) => db.transaction(fn),
    queries: createQueries(db, workspaceId),
  }
}
