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
  campaigns: {
    table: 'campaigns',
    columns: ['name', 'channel', 'externalCampaignId', 'status', 'goal', 'startsAt', 'endsAt', 'launchedAt'],
  },
  campaignAudience: { table: 'campaign_audience_members', columns: ['campaignId', 'contactId'] },
  campaignSteps: { table: 'campaign_steps', columns: ['campaignId', 'position', 'channel', 'templateId', 'delayHours'] },
  campaignEvents: { table: 'campaign_events', columns: ['campaignId', 'contactId', 'stepId', 'type', 'occurredAt'] },
  workflows: { table: 'workflows', columns: ['name', 'description', 'status', 'publishedAt'] },
  workflowSteps: { table: 'workflow_steps', columns: ['workflowId', 'position', 'type', 'config'] },
  workflowExecutions: {
    table: 'workflow_executions',
    columns: ['workflowId', 'triggerId', 'contactId', 'status', 'startedAt', 'finishedAt', 'error'],
  },
  triggers: {
    table: 'event_triggers',
    columns: ['name', 'eventType', 'conditions', 'workflowId', 'enabled'],
    booleans: ['enabled'],
  },
  triggerFirings: {
    table: 'trigger_firings',
    columns: ['triggerId', 'eventType', 'payload', 'matched', 'simulated', 'firedAt'],
    booleans: ['matched', 'simulated'],
  },
  forms: { table: 'forms', columns: ['name', 'description', 'status', 'publishedAt'] },
  formFields: {
    table: 'form_fields',
    columns: ['formId', 'position', 'key', 'label', 'type', 'required', 'options', 'rules'],
    booleans: ['required'],
  },
  formSubmissions: {
    table: 'form_submissions',
    columns: ['formId', 'contactId', 'answers', 'submittedAt', 'simulated'],
    booleans: ['simulated'],
  },
  surveys: { table: 'surveys', columns: ['name', 'description', 'status', 'publishedAt', 'closedAt'] },
  surveyQuestions: {
    table: 'survey_questions',
    columns: ['surveyId', 'position', 'key', 'prompt', 'type', 'required', 'options', 'branching'],
    booleans: ['required'],
  },
  surveyResponses: {
    table: 'survey_responses',
    columns: ['surveyId', 'contactId', 'answers', 'completed', 'submittedAt'],
    booleans: ['completed'],
  },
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
  blogCategories: { table: 'blog_categories', columns: ['slug', 'name'] },
  mediaAssets: {
    table: 'media_assets',
    columns: ['name', 'folder', 'mimeType', 'sizeBytes', 'checksum', 'altText', 'uploadedBy', 'fileVersion'],
  },
  assetAccessLinks: { table: 'asset_access_links', columns: ['assetId', 'token', 'url', 'expiresAt', 'createdBy'] },
  websites: {
    table: 'websites',
    columns: ['name', 'domain', 'ownerId', 'status', 'homePageId', 'navigation', 'seoTitle', 'seoDescription', 'publishedAt'],
  },
  sitePages: { table: 'site_pages', columns: ['websiteId', 'title', 'path', 'landingPageId'] },
  landingPages: {
    table: 'landing_pages',
    columns: ['title', 'slug', 'headline', 'body', 'status', 'formId', 'heroAssetId', 'seoTitle', 'seoDescription', 'publishedAt'],
  },
  landingPageSections: { table: 'landing_page_sections', columns: ['pageId', 'position', 'kind', 'content'] },
  funnels: {
    table: 'funnels',
    columns: ['name', 'description', 'websiteId', 'status', 'goalKind', 'goalStepId', 'goalValueCents', 'publishedAt'],
  },
  funnelSteps: { table: 'funnel_steps', columns: ['funnelId', 'position', 'name', 'landingPageId'] },
  funnelEvents: { table: 'funnel_events', columns: ['funnelId', 'stepId', 'contactId', 'kind', 'occurredAt'] },
  blogPosts: {
    table: 'blog_posts',
    columns: ['title', 'slug', 'body', 'excerpt', 'authorId', 'status', 'categories', 'coverAssetId', 'seoTitle', 'seoDescription', 'scheduledAt', 'publishedAt'],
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
  campaignAudience: EntityRepo<T.CampaignAudienceMember>
  campaignSteps: EntityRepo<T.CampaignStep>
  campaignEvents: EntityRepo<T.CampaignEvent>
  workflows: EntityRepo<T.Workflow>
  workflowSteps: EntityRepo<T.WorkflowStep>
  workflowExecutions: EntityRepo<T.WorkflowExecution>
  triggers: EntityRepo<T.EventTrigger>
  triggerFirings: EntityRepo<T.TriggerFiring>
  forms: EntityRepo<T.Form>
  formFields: EntityRepo<T.FormField>
  formSubmissions: EntityRepo<T.FormSubmission>
  surveys: EntityRepo<T.Survey>
  surveyQuestions: EntityRepo<T.SurveyQuestion>
  surveyResponses: EntityRepo<T.SurveyResponse>
  leads: EntityRepo<T.Lead>
  templates: EntityRepo<T.MessageTemplate>
  crmConversations: EntityRepo<T.CrmConversation>
  crmMessages: EntityRepo<T.CrmMessage>
  emails: EntityRepo<T.Email>
  appointments: EntityRepo<T.Appointment>
  availability: EntityRepo<T.Availability>
  tasks: EntityRepo<T.Task> & { findByIdempotencyKey(key: string): T.Task | undefined }
  invoices: EntityRepo<T.Invoice>
  blogCategories: EntityRepo<T.BlogCategory>
  mediaAssets: EntityRepo<T.MediaAsset>
  assetAccessLinks: EntityRepo<T.AssetAccessLink>
  websites: EntityRepo<T.Website>
  sitePages: EntityRepo<T.SitePage>
  landingPages: EntityRepo<T.LandingPage>
  landingPageSections: EntityRepo<T.LandingPageSection>
  funnels: EntityRepo<T.Funnel>
  funnelSteps: EntityRepo<T.FunnelStep>
  funnelEvents: EntityRepo<T.FunnelEvent>
  blogPosts: EntityRepo<T.BlogPost>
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
    campaignAudience: mk<T.CampaignAudienceMember>(SPECS.campaignAudience),
    campaignSteps: mk<T.CampaignStep>(SPECS.campaignSteps),
    campaignEvents: mk<T.CampaignEvent>(SPECS.campaignEvents),
    workflows: mk<T.Workflow>(SPECS.workflows),
    workflowSteps: mk<T.WorkflowStep>(SPECS.workflowSteps),
    workflowExecutions: mk<T.WorkflowExecution>(SPECS.workflowExecutions),
    triggers: mk<T.EventTrigger>(SPECS.triggers),
    triggerFirings: mk<T.TriggerFiring>(SPECS.triggerFirings),
    forms: mk<T.Form>(SPECS.forms),
    formFields: mk<T.FormField>(SPECS.formFields),
    formSubmissions: mk<T.FormSubmission>(SPECS.formSubmissions),
    surveys: mk<T.Survey>(SPECS.surveys),
    surveyQuestions: mk<T.SurveyQuestion>(SPECS.surveyQuestions),
    surveyResponses: mk<T.SurveyResponse>(SPECS.surveyResponses),
    leads: mk<T.Lead>(SPECS.leads),
    templates: mk<T.MessageTemplate>(SPECS.templates),
    crmConversations: mk<T.CrmConversation>(SPECS.crmConversations),
    crmMessages: mk<T.CrmMessage>(SPECS.crmMessages),
    emails: mk<T.Email>(SPECS.emails),
    appointments: mk<T.Appointment>(SPECS.appointments),
    availability: mk<T.Availability>(SPECS.availability),
    tasks: { ...tasks, findByIdempotencyKey: (key) => tasks.find({ idempotencyKey: key }) },
    invoices: mk<T.Invoice>(SPECS.invoices),
    blogCategories: mk<T.BlogCategory>(SPECS.blogCategories),
    mediaAssets: mk<T.MediaAsset>(SPECS.mediaAssets),
    assetAccessLinks: mk<T.AssetAccessLink>(SPECS.assetAccessLinks),
    websites: mk<T.Website>(SPECS.websites),
    sitePages: mk<T.SitePage>(SPECS.sitePages),
    landingPages: mk<T.LandingPage>(SPECS.landingPages),
    landingPageSections: mk<T.LandingPageSection>(SPECS.landingPageSections),
    funnels: mk<T.Funnel>(SPECS.funnels),
    funnelSteps: mk<T.FunnelStep>(SPECS.funnelSteps),
    funnelEvents: mk<T.FunnelEvent>(SPECS.funnelEvents),
    blogPosts: mk<T.BlogPost>(SPECS.blogPosts),
    transaction: (fn) => db.transaction(fn),
    queries: createQueries(db, workspaceId),
  }
}
