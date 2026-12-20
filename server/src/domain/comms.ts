import type { BaseRow, MessageDirection } from './types.js'

export const CONVERSATION_STATUSES = ['open', 'closed'] as const
export const MESSAGE_KINDS = ['message', 'internal_comment'] as const
export const SMS_STATUSES = ['draft', 'scheduled', 'sent', 'received', 'failed', 'cancelled'] as const
export const COMM_CHANNELS = ['sms', 'email'] as const

export type SmsStatus = (typeof SMS_STATUSES)[number]
export type CommChannel = (typeof COMM_CHANNELS)[number]
export type SmsEncoding = 'gsm7' | 'ucs2'

export interface SmsMessage extends BaseRow {
  contactId: string
  conversationId: string | null
  templateId: string | null
  direction: MessageDirection
  status: SmsStatus
  /** The recipient (outbound) or sender (inbound) number. */
  address: string | null
  body: string
  segments: number
  encoding: SmsEncoding
  scheduledAt: string | null
  sentAt: string | null
  failedReason: string | null
}

export interface TemplateVersion extends BaseRow {
  templateId: string
  versionNo: number
  subject: string | null
  body: string
}

/** Audit trail of opt-outs. The flag that blocks sends lives in contacts.communication_preferences. */
export interface CommOptOut extends BaseRow {
  contactId: string
  channel: CommChannel
  optedOutAt: string
  source: string
}

export interface VarSpec {
  name: string
  required: boolean
  sample: string | null
}
