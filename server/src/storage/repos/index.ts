import type * as T from '../../domain/types.js'
import type { Clock, IdGenerator } from '../../runtime.js'
import type { Db } from '../db.js'
import { type DomainQueries, createQueries } from '../queries.js'
import { toRowCamel } from '../rowMap.js'
import { type EntityRepo, type TableSpec, createEntityRepo } from './base.js'
import { type CommerceRepos, createCommerceRepos } from './commerce.js'

const SPECS = {
  users: { table: 'users', columns: ['name', 'email', 'role', 'active'], booleans: ['active'] },
  teams: { table: 'teams', columns: ['name', 'assignmentStrategy'] },
  teamMembers: { table: 'team_members', columns: ['teamId', 'userId', 'active'], booleans: ['active'] },
  companies: { table: 'companies', columns: ['name', 'domain', 'ownerId'] },
  contacts: {
    table: 'contacts',
    columns: ['firstName', 'lastName', 'email', 'phone', 'companyId', 'ownerId', 'marketingOptIn', 'archived'],
    booleans: ['marketingOptIn', 'archived'],
  },
  campaigns: { table: 'campaigns', columns: ['name', 'channel', 'externalCampaignId'] },
  leads: { table: 'leads', columns: ['contactId', 'campaignId', 'status', 'ownerId', 'source'] },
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
    columns: ['title', 'leadId', 'contactId', 'ownerId', 'dueDate', 'status', 'idempotencyKey'],
  },
  invoices: {
    table: 'invoices',
    columns: [
      'number', 'contactId', 'companyId', 'status', 'dueDate', 'amountCents', 'currency', 'issuedAt', 'voidedAt',
      'subtotalCents', 'taxCents', 'discountCents', 'region', 'quoteId', 'notes',
    ],
  },
} satisfies Record<string, TableSpec>

export interface Repos extends CommerceRepos {
  workspace: { get(): T.WorkspaceSettings }
  users: EntityRepo<T.User>
  teams: EntityRepo<T.Team>
  teamMembers: EntityRepo<T.TeamMember>
  companies: EntityRepo<T.Company>
  contacts: EntityRepo<T.Contact> & { findByName(first: string, last?: string): T.Contact[] }
  campaigns: EntityRepo<T.Campaign> & { findByExternalId(id: string): T.Campaign | undefined }
  leads: EntityRepo<T.Lead>
  templates: EntityRepo<T.MessageTemplate>
  crmConversations: EntityRepo<T.CrmConversation>
  crmMessages: EntityRepo<T.CrmMessage>
  emails: EntityRepo<T.Email>
  appointments: EntityRepo<T.Appointment>
  availability: EntityRepo<T.Availability>
  tasks: EntityRepo<T.Task> & { findByIdempotencyKey(key: string): T.Task | undefined }
  invoices: EntityRepo<T.Invoice>
  /** Wraps dependent writes. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T
  queries: DomainQueries
}

/** Every repo is bound to one workspace, and every statement filters by it. */
export function createRepos(db: Db, clock: Clock, ids: IdGenerator, workspaceId = 'default'): Repos {
  const mk = <R extends T.BaseRow>(spec: TableSpec): EntityRepo<R> =>
    createEntityRepo<R>(db, clock, ids, workspaceId, spec)
  const contacts = mk<T.Contact>(SPECS.contacts)
  const campaigns = mk<T.Campaign>(SPECS.campaigns)
  const tasks = mk<T.Task>(SPECS.tasks)
  return {
    ...createCommerceRepos(mk),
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
    companies: mk<T.Company>(SPECS.companies),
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
    leads: mk<T.Lead>(SPECS.leads),
    templates: mk<T.MessageTemplate>(SPECS.templates),
    crmConversations: mk<T.CrmConversation>(SPECS.crmConversations),
    crmMessages: mk<T.CrmMessage>(SPECS.crmMessages),
    emails: mk<T.Email>(SPECS.emails),
    appointments: mk<T.Appointment>(SPECS.appointments),
    availability: mk<T.Availability>(SPECS.availability),
    tasks: { ...tasks, findByIdempotencyKey: (key) => tasks.find({ idempotencyKey: key }) },
    invoices: mk<T.Invoice>(SPECS.invoices),
    transaction: (fn) => db.transaction(fn),
    queries: createQueries(db, workspaceId),
  }
}
