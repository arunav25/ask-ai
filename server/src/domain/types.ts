export const USER_ROLES = ['admin', 'manager', 'rep', 'support'] as const
export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted'] as const
export const MESSAGE_DIRECTIONS = ['inbound', 'outbound'] as const
export const CHANNELS = ['email', 'sms', 'chat', 'facebook'] as const
/** 'sent' is a simulated local state. Nothing leaves the machine. */
export const EMAIL_STATUSES = ['draft', 'sent', 'failed'] as const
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
export const TEMPLATE_KINDS = ['email', 'sms'] as const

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
export interface Company extends BaseRow { name: string; domain: string | null; ownerId: string | null }
export interface Contact extends BaseRow {
  firstName: string
  lastName: string
  email: string | null
  phone: string | null
  companyId: string | null
  ownerId: string | null
  marketingOptIn: boolean
  archived: boolean
}
export interface Campaign extends BaseRow { name: string; channel: Channel; externalCampaignId: string }
export interface Lead extends BaseRow {
  contactId: string
  campaignId: string | null
  status: LeadStatus
  ownerId: string | null
  source: string | null
}
export interface MessageTemplate extends BaseRow { name: string; kind: TemplateKind; subject: string | null; body: string }
export interface CrmConversation extends BaseRow {
  contactId: string
  leadId: string | null
  channel: Channel
  lastMessageAt: string | null
}
export interface CrmMessage extends BaseRow {
  conversationId: string
  direction: MessageDirection
  channel: Channel
  body: string
  sentAt: string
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
}
export interface Appointment extends BaseRow {
  contactId: string
  leadId: string | null
  repId: string
  status: AppointmentStatus
  startsAt: string
  endsAt: string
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
}
export interface Invoice extends BaseRow {
  number: string
  contactId: string
  companyId: string | null
  status: InvoiceStatus
  dueDate: string
  amountCents: number
  currency: string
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
