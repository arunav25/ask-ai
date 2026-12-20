import type { CommChannel } from '../../domain/comms.js'
import type { CrmConversation, CrmMessage, MessageDirection } from '../../domain/types.js'
import type { Repos } from '../../storage/repos/index.js'

/** Newest open conversation of the contact on the channel, or a new one. */
export function ensureConversation(r: Repos, contactId: string, channel: CommChannel): CrmConversation {
  const open = r.crmConversations.list({ where: { contactId, channel, status: 'open' }, orderBy: 'createdAt' })
  return open[open.length - 1] ?? r.crmConversations.insert({ contactId, leadId: null, channel, lastMessageAt: null })
}

/**
 * Adds a message. Customer-facing messages move last_message_at and mark inbound ones unread.
 * Internal comments change neither, so they never look like traffic to the contact.
 */
export function appendMessage(r: Repos, conversationId: string, m: { direction: MessageDirection; kind: 'message' | 'internal_comment'; body: string; at: string; authorId?: string | null }): CrmMessage {
  const conv = r.crmConversations.getOrThrow(conversationId)
  const row = r.crmMessages.insert({ conversationId, direction: m.direction, channel: conv.channel, body: m.body, sentAt: m.at, kind: m.kind, authorId: m.authorId ?? null })
  if (m.kind === 'message') {
    const patch: { lastMessageAt: string; unread?: boolean } = { lastMessageAt: conv.lastMessageAt && conv.lastMessageAt > m.at ? conv.lastMessageAt : m.at }
    if (m.direction === 'inbound') patch.unread = true
    r.crmConversations.update(conv.id, conv.version, patch)
  }
  return row
}

export interface ConversationSummary {
  messageCount: number
  inbound: number
  outbound: number
  comments: number
  firstAt: string | null
  lastAt: string | null
  lastInbound: { id: string; at: string; body: string } | null
  awaitingReply: boolean
}

const BODY_CAP = 500

/** Deterministic and extractive: counts, timestamps and the last customer message. No model call. */
export function summarize(msgs: readonly CrmMessage[]): ConversationSummary {
  const ordered = [...msgs].sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.id.localeCompare(b.id))
  const traffic = ordered.filter((m) => m.kind === 'message')
  const lastTraffic = traffic[traffic.length - 1]
  const lastInbound = [...traffic].reverse().find((m) => m.direction === 'inbound')
  return {
    messageCount: traffic.length,
    inbound: traffic.filter((m) => m.direction === 'inbound').length,
    outbound: traffic.filter((m) => m.direction === 'outbound').length,
    comments: ordered.length - traffic.length,
    firstAt: traffic[0]?.sentAt ?? null,
    lastAt: lastTraffic?.sentAt ?? null,
    lastInbound: lastInbound ? { id: lastInbound.id, at: lastInbound.sentAt, body: lastInbound.body.slice(0, BODY_CAP) } : null,
    awaitingReply: lastTraffic?.direction === 'inbound',
  }
}
