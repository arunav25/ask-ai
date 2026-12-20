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
export interface User extends BaseRow { name: string; email: string; role: UserRole; active: boolean }
export interface Team extends BaseRow { name: string; assignmentStrategy: AssignmentStrategy }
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

export type PublishStatus = 'draft' | 'published' | 'unpublished'
export type PostStatus = 'draft' | 'scheduled' | 'published' | 'unpublished'
export type GoalKind = 'step_reached' | 'form_submitted' | 'purchase'

export interface BlogCategory extends BaseRow { slug: string; name: string }
export interface Form extends BaseRow { name: string; description: string | null }
export interface MediaAsset extends BaseRow {
  name: string
  folder: string
  mimeType: string
  sizeBytes: number
  checksum: string
  altText: string | null
  uploadedBy: string
  fileVersion: number
}
export interface AssetAccessLink extends BaseRow { assetId: string; token: string; url: string; expiresAt: string; createdBy: string | null }
export interface Website extends BaseRow {
  name: string
  domain: string
  ownerId: string | null
  status: PublishStatus
  homePageId: string | null
  /** JSON array of { label, path }. */
  navigation: string
  seoTitle: string | null
  seoDescription: string | null
  publishedAt: string | null
}
export interface SitePage extends BaseRow { websiteId: string; title: string; path: string; landingPageId: string | null }
export interface LandingPage extends BaseRow {
  title: string
  slug: string
  headline: string | null
  body: string | null
  status: PublishStatus
  formId: string | null
  heroAssetId: string | null
  seoTitle: string | null
  seoDescription: string | null
  publishedAt: string | null
}
export interface LandingPageSection extends BaseRow { pageId: string; position: number; kind: string; content: string }
export interface Funnel extends BaseRow {
  name: string
  description: string | null
  websiteId: string | null
  status: 'draft' | 'published'
  goalKind: GoalKind | null
  goalStepId: string | null
  goalValueCents: number | null
  publishedAt: string | null
}
export interface FunnelStep extends BaseRow { funnelId: string; position: number; name: string; landingPageId: string | null }
export interface FunnelEvent extends BaseRow { funnelId: string; stepId: string; contactId: string; kind: 'visit' | 'conversion'; occurredAt: string }
export interface BlogPost extends BaseRow {
  title: string
  slug: string
  body: string
  excerpt: string | null
  authorId: string | null
  status: PostStatus
  /** JSON array of strings. */
  categories: string
  coverAssetId: string | null
  seoTitle: string | null
  seoDescription: string | null
  scheduledAt: string | null
  publishedAt: string | null
}
