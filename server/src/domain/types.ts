export const USER_ROLES = ['admin', 'manager', 'rep', 'support'] as const
export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted'] as const
export const MESSAGE_DIRECTIONS = ['inbound', 'outbound'] as const
export const CHANNELS = ['email', 'sms', 'chat', 'facebook'] as const
/** 'sent' is a simulated local state. Nothing leaves the machine. */
export const EMAIL_STATUSES = ['draft', 'scheduled', 'sent', 'received', 'failed', 'cancelled'] as const
export const EMAIL_KINDS = ['reminder', 'general'] as const
export const APPOINTMENT_STATUSES = ['booked', 'cancelled', 'completed'] as const
export const AVAILABILITY_KINDS = ['working', 'time_off'] as const
export const TASK_STATUSES = ['open', 'done', 'cancelled'] as const
export const INVOICE_STATUSES = ['draft', 'open', 'paid', 'void'] as const
export const ASSIGNMENT_STRATEGIES = ['round_robin', 'least_loaded'] as const
export const TICKET_STATUSES = ['open', 'pending', 'in_progress', 'resolved', 'closed'] as const
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const INVITE_STATUSES = ['simulated', 'accepted', 'revoked'] as const
export const REPORT_METRIC_IDS = ['tickets', 'leads', 'tasks', 'invoices_amount', 'appointments'] as const
export const EXPORT_FORMATS = ['csv', 'json'] as const
export const SCHEDULE_CADENCES = ['daily', 'weekly', 'monthly'] as const
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const OPPORTUNITY_STATUSES = ['open', 'won', 'lost'] as const
export const ENTITY_TYPES = ['contact', 'company', 'lead', 'opportunity', 'task', 'note'] as const
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'boolean', 'dropdown'] as const
export const SMART_LIST_MODULES = ['contacts', 'companies', 'leads', 'opportunities', 'tasks'] as const
export const RELATIONSHIP_TYPES = ['colleague', 'manager', 'spouse', 'referrer', 'other'] as const
export const TEMPLATE_KINDS = ['email', 'sms'] as const

export type TaskPriority = (typeof TASK_PRIORITIES)[number]
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number]
export type EntityType = (typeof ENTITY_TYPES)[number]
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number]
export type SmartListModule = (typeof SMART_LIST_MODULES)[number]
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number]
export type UserRole = (typeof USER_ROLES)[number]
export type LeadStatus = (typeof LEAD_STATUSES)[number]
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number]
export type Channel = (typeof CHANNELS)[number]
export type EmailStatus = (typeof EMAIL_STATUSES)[number]
export type EmailKind = (typeof EMAIL_KINDS)[number]
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number]
export type AvailabilityKind = (typeof AVAILABILITY_KINDS)[number]
export type TaskStatus = (typeof TASK_STATUSES)[number]
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number]
export type AssignmentStrategy = (typeof ASSIGNMENT_STRATEGIES)[number]
export type TicketStatus = (typeof TICKET_STATUSES)[number]
export type TicketPriority = (typeof TICKET_PRIORITIES)[number]
export type InviteStatus = (typeof INVITE_STATUSES)[number]
export type MetricId = (typeof REPORT_METRIC_IDS)[number]
export type ExportFormat = (typeof EXPORT_FORMATS)[number]
export type ScheduleCadence = (typeof SCHEDULE_CADENCES)[number]
export type TemplateKind = (typeof TEMPLATE_KINDS)[number]

/** Fields on every domain row. Instants are ISO UTC strings. */
export interface BaseRow {
  id: string
  workspaceId: string
  version: number
  createdAt: string
  updatedAt: string
}

export interface WorkspaceSettings {
  id: string
  timezone: string
  weekStart: 'monday'
  reminderTemplateId: string | null
  version: number
  createdAt: string
  updatedAt: string
}
export interface User extends BaseRow {
  name: string
  email: string
  role: UserRole
  active: boolean
  title: string | null
  phone: string | null
  deactivatedAt: string | null
}
export interface Team extends BaseRow { name: string; assignmentStrategy: AssignmentStrategy; managerId: string | null; archived: boolean }
export interface TeamMember extends BaseRow { teamId: string; userId: string; active: boolean }
export interface Company extends BaseRow {
  name: string
  domain: string | null
  ownerId: string | null
  archived: boolean
  accountManagerId: string | null
  mergedIntoId: string | null
}
export interface Contact extends BaseRow {
  firstName: string
  lastName: string
  email: string | null
  phone: string | null
  companyId: string | null
  ownerId: string | null
  marketingOptIn: boolean
  archived: boolean
  /** JSON text: {email?, sms?, phone?} booleans. */
  communicationPreferences: string
  mergedIntoId: string | null
}
export interface Campaign extends BaseRow {
  name: string
  channel: Channel
  externalCampaignId: string
  status: CampaignStatus
  goal: string | null
  startsAt: string | null
  endsAt: string | null
  launchedAt: string | null
}
export interface Lead extends BaseRow {
  contactId: string
  campaignId: string | null
  status: LeadStatus
  ownerId: string | null
  source: string | null
  score: number
  /** JSON text: question to answer map. */
  qualificationJson: string
  disqualifiedReason: string | null
  convertedOpportunityId: string | null
}
export interface MessageTemplate extends BaseRow {
  name: string
  kind: TemplateKind
  subject: string | null
  body: string
  archivedAt: string | null
  /** JSON text: declared variables, `[{name, required, sample}]`. */
  variablesJson: string
  /** Number of the current content. Older content is kept in template_versions. */
  headVersion: number
}
export interface CrmConversation extends BaseRow {
  contactId: string
  leadId: string | null
  channel: Channel
  lastMessageAt: string | null
  status: 'open' | 'closed'
  ownerId: string | null
  unread: boolean
  closedAt: string | null
}
export interface CrmMessage extends BaseRow {
  conversationId: string
  direction: MessageDirection
  channel: Channel
  body: string
  sentAt: string
  /** Internal comments are stored as outbound rows but are never traffic to the contact. */
  kind: 'message' | 'internal_comment'
  authorId: string | null
}
export interface Email extends BaseRow {
  contactId: string
  templateId: string | null
  invoiceId: string | null
  kind: EmailKind
  status: EmailStatus
  subject: string
  body: string
  sentAt: string | null
  direction: MessageDirection
  /** The recipient (outbound) or sender (inbound) address. */
  address: string | null
  conversationId: string | null
  scheduledAt: string | null
  failedReason: string | null
}
export interface Appointment extends BaseRow {
  contactId: string
  leadId: string | null
  repId: string
  status: AppointmentStatus
  startsAt: string
  endsAt: string
  calendarId: string | null
  title: string
  location: string
  notes: string
  cancelledReason: string | null
  completedAt: string | null
}
export interface Availability extends BaseRow { userId: string; kind: AvailabilityKind; startsAt: string; endsAt: string }
export interface Task extends BaseRow {
  title: string
  leadId: string | null
  contactId: string | null
  ownerId: string | null
  dueDate: string | null
  status: TaskStatus
  idempotencyKey: string | null
  description: string | null
  priority: TaskPriority
  completedAt: string | null
}
export interface Invoice extends BaseRow {
  number: string
  contactId: string
  companyId: string | null
  status: InvoiceStatus
  dueDate: string
  amountCents: number
  currency: string
  issuedAt: string | null
  voidedAt: string | null
  subtotalCents: number
  taxCents: number
  discountCents: number
  region: string | null
  quoteId: string | null
  notes: string | null
}

export interface Ticket extends BaseRow {
  number: string
  subject: string
  description: string
  contactId: string | null
  requesterEmail: string | null
  ownerId: string | null
  priority: TicketPriority
  status: TicketStatus
  firstResponseAt: string | null
  resolvedAt: string | null
  idempotencyKey: string | null
}
export interface TicketNote extends BaseRow { ticketId: string; authorId: string | null; body: string }
export interface TicketReply extends BaseRow {
  ticketId: string
  toEmail: string
  body: string
  status: 'simulated'
  idempotencyKey: string | null
}
export interface UserInvite extends BaseRow {
  email: string
  name: string
  role: UserRole
  status: InviteStatus
  idempotencyKey: string | null
}
export interface AuditEvent extends BaseRow {
  actorId: string
  actionId: string
  entityType: string
  entityId: string
  targetUserId: string | null
  requestId: string
  summary: string
}
export interface Report extends BaseRow {
  name: string
  metric: MetricId
  /** JSON object text. */
  filters: string
  dateFrom: string
  dateTo: string
  groupBy: string | null
}
export interface ReportExport extends BaseRow {
  reportId: string
  format: ExportFormat
  rowCount: number
  snapshot: string
  idempotencyKey: string | null
}
export interface ReportSchedule extends BaseRow {
  reportId: string
  cadence: ScheduleCadence
  /** JSON array text. */
  recipients: string
  status: 'simulated'
  idempotencyKey: string | null
}
export interface ContactRelationship extends BaseRow { contactId: string; relatedContactId: string; type: RelationshipType }
export interface ActivityEvent extends BaseRow {
  entityType: EntityType
  entityId: string
  contactId: string | null
  kind: string
  summary: string
  actorId: string | null
  occurredAt: string
}
export interface Pipeline extends BaseRow { name: string; archived: boolean; isDefault: boolean }
export interface PipelineStage extends BaseRow {
  pipelineId: string
  name: string
  position: number
  winProbability: number
  archived: boolean
}
export interface Opportunity extends BaseRow {
  name: string
  contactId: string | null
  companyId: string | null
  leadId: string | null
  pipelineId: string
  stageId: string
  ownerId: string | null
  valueCents: number
  currency: string
  expectedClose: string | null
  status: OpportunityStatus
  lostReason: string | null
  closedAt: string | null
}
export interface Note extends BaseRow { title: string | null; body: string; pinned: boolean; authorId: string | null }
export interface NoteRevision extends BaseRow {
  noteId: string
  revision: number
  title: string | null
  body: string
  editedBy: string | null
}
export interface NoteLink extends BaseRow { noteId: string; entityType: EntityType; entityId: string }
export interface Tag extends BaseRow { name: string; nameKey: string; color: string }
export interface TagAssignment extends BaseRow { tagId: string; entityType: EntityType; entityId: string }
export interface SmartList extends BaseRow { name: string; module: SmartListModule; filterJson: string }
export interface CustomFieldDef extends BaseRow {
  module: SmartListModule
  key: string
  label: string
  type: CustomFieldType
  help: string | null
  validationJson: string
  /** JSON text: [{value, label, retired}]. */
  optionsJson: string
  archived: boolean
}
export interface CustomFieldValue extends BaseRow { fieldId: string; entityType: EntityType; entityId: string; valueText: string }

export const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'active', 'paused', 'completed'] as const
export const CAMPAIGN_EVENT_TYPES = ['launch', 'pause', 'resume', 'sent', 'open', 'click', 'reply'] as const
export const WORKFLOW_STATUSES = ['draft', 'published', 'paused'] as const
export const WORKFLOW_STEP_TYPES = ['send_email', 'send_sms', 'wait', 'branch', 'create_task', 'update_contact', 'add_tag', 'webhook'] as const
export const EXECUTION_STATUSES = ['running', 'completed', 'failed'] as const
export const TRIGGER_EVENT_TYPES = ['contact_created', 'lead_created', 'form_submitted', 'survey_completed', 'appointment_booked', 'invoice_overdue', 'tag_added', 'reply_received'] as const
export const FORM_STATUSES = ['draft', 'published'] as const
export const FIELD_TYPES = ['text', 'email', 'phone', 'number', 'select', 'checkbox', 'date'] as const
export const SURVEY_STATUSES = ['draft', 'published', 'closed'] as const
export const QUESTION_TYPES = ['rating', 'single_choice', 'multi_choice', 'text', 'yes_no'] as const

export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number]
export type CampaignEventType = (typeof CAMPAIGN_EVENT_TYPES)[number]
export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number]
export type WorkflowStepType = (typeof WORKFLOW_STEP_TYPES)[number]
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number]
export type TriggerEventType = (typeof TRIGGER_EVENT_TYPES)[number]
export type FormStatus = (typeof FORM_STATUSES)[number]
export type FieldType = (typeof FIELD_TYPES)[number]
export type SurveyStatus = (typeof SURVEY_STATUSES)[number]
export type QuestionType = (typeof QUESTION_TYPES)[number]

export interface CampaignAudienceMember extends BaseRow { campaignId: string; contactId: string }
export interface CampaignStep extends BaseRow { campaignId: string; position: number; channel: Channel; templateId: string; delayHours: number }
export interface CampaignEvent extends BaseRow {
  campaignId: string
  contactId: string | null
  stepId: string | null
  type: CampaignEventType
  occurredAt: string
}
export interface Workflow extends BaseRow { name: string; description: string | null; status: WorkflowStatus; publishedAt: string | null }
/** `config` is JSON text. */
export interface WorkflowStep extends BaseRow { workflowId: string; position: number; type: WorkflowStepType; config: string }
export interface WorkflowExecution extends BaseRow {
  workflowId: string
  triggerId: string | null
  contactId: string | null
  status: ExecutionStatus
  startedAt: string
  finishedAt: string | null
  error: string | null
}
/** `conditions` is JSON text. */
export interface EventTrigger extends BaseRow {
  name: string
  eventType: TriggerEventType
  conditions: string
  workflowId: string | null
  enabled: boolean
}
export interface TriggerFiring extends BaseRow {
  triggerId: string
  eventType: TriggerEventType
  payload: string
  matched: boolean
  simulated: boolean
  firedAt: string
}
export interface Form extends BaseRow { name: string; description: string | null; status: FormStatus; publishedAt: string | null }
export interface FormField extends BaseRow {
  formId: string
  position: number
  key: string
  label: string
  type: FieldType
  required: boolean
  options: string | null
  rules: string | null
}
export interface FormSubmission extends BaseRow {
  formId: string
  contactId: string | null
  answers: string
  submittedAt: string
  simulated: boolean
}
export interface Survey extends BaseRow {
  name: string
  description: string | null
  status: SurveyStatus
  publishedAt: string | null
  closedAt: string | null
}
export interface SurveyQuestion extends BaseRow {
  surveyId: string
  position: number
  key: string
  prompt: string
  type: QuestionType
  required: boolean
  options: string | null
  branching: string | null
}
export interface SurveyResponse extends BaseRow {
  surveyId: string
  contactId: string | null
  answers: string
  completed: boolean
  submittedAt: string
}
