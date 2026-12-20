import { z } from 'zod'
import { CHANNELS } from '../domain/types.js'
import type { CrmConversation, CrmMessage } from '../domain/types.js'
import { defineAction, defineModule } from '../registry/index.js'
import { appendMessage, summarize } from './_comms/conversation.js'
import { assertTransition, checkVersion, envelope, expectedVersion, fail, id, mapStorageErrors, must, nowIso, page, pageInput, queryPage, repos } from './_shared/core.js'
import { likeContains } from './_shared/page.js'

const channel = z.enum(CHANNELS)
const convOut = z.object({
  id: z.string(), contactId: z.string(), leadId: z.string().nullable(), channel, status: z.enum(['open', 'closed']), ownerId: z.string().nullable(), unread: z.boolean(),
  lastMessageAt: z.string().nullable(), closedAt: z.string().nullable(), version: z.number().int(),
})
const toConv = (c: CrmConversation) => ({
  id: c.id, contactId: c.contactId, leadId: c.leadId, channel: c.channel, status: c.status, ownerId: c.ownerId, unread: c.unread, lastMessageAt: c.lastMessageAt, closedAt: c.closedAt, version: c.version,
})
const msgOut = z.object({ id: z.string(), direction: z.enum(['inbound', 'outbound']), kind: z.enum(['message', 'internal_comment']), body: z.string(), sentAt: z.string(), authorId: z.string().nullable() })
const toMsg = (m: CrmMessage) => ({ id: m.id, direction: m.direction, kind: m.kind, body: m.body, sentAt: m.sentAt, authorId: m.authorId })
const convId = id
const ver = expectedVersion.optional()

/** All state changes of one conversation go through here: lookup, version check, one update. */
function change(ctx: Parameters<typeof repos>[0], conversationId: string, expected: number | undefined, fn: (c: CrmConversation) => Partial<CrmConversation> | null) {
  return mapStorageErrors(() =>
    repos(ctx).transaction(() => {
      const r = repos(ctx)
      const c = must(r.crmConversations, conversationId, 'conversation')
      checkVersion(c, expected, 'conversation')
      const patch = fn(c)
      return toConv(patch ? r.crmConversations.update(c.id, c.version, patch) : c)
    }),
  )
}

const get = defineAction({
  id: 'M11.A01', moduleId: 'M11', name: 'Get conversation',
  description: 'Get a conversation with its owner, unread flag and latest messages, newest first.',
  input: z.object({ conversationId: convId, messageLimit: z.number().int().min(1).max(50).default(20) }).strict(),
  output: convOut.extend({ messageCount: z.number().int(), messages: z.array(msgOut) }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const c = must(r.crmConversations, i.conversationId, 'conversation')
    const all = r.crmMessages.list({ where: { conversationId: c.id } }).sort((a, b) => b.sentAt.localeCompare(a.sentAt) || b.id.localeCompare(a.id))
    return { ...toConv(c), messageCount: all.filter((m) => m.kind === 'message').length, messages: all.slice(0, i.messageLimit).map(toMsg) }
  },
})

const search = defineAction({
  id: 'M11.A02', moduleId: 'M11', name: 'Search conversations',
  description: 'Find conversations by contact, channel, status, owner, unread flag or text in the contact name or messages.',
  input: z.object({
    contactId: id.optional(), channel: channel.optional(), status: z.enum(['open', 'closed']).optional(), ownerId: id.optional(), unread: z.boolean().optional(),
    text: z.string().trim().min(1).max(100).optional(), ...pageInput,
  }).strict(),
  output: envelope(convOut),
  effects: ['read'],
  execute: async (i, ctx) => {
    const ws = ctx.workspace.id
    const like = i.text ? likeContains(i.text) : ''
    const { rows, total } = queryPage<Record<string, unknown>>(
      ctx, 'crm_conversations',
      [
        i.contactId ? ['contact_id = ?', i.contactId] : undefined,
        i.channel ? ['channel = ?', i.channel] : undefined,
        i.status ? ['status = ?', i.status] : undefined,
        i.ownerId ? ['owner_id = ?', i.ownerId] : undefined,
        i.unread === undefined ? undefined : ['unread = ?', i.unread ? 1 : 0],
        i.text
          ? [
              "(contact_id IN (SELECT id FROM contacts WHERE workspace_id = ? AND (first_name || ' ' || last_name) LIKE ? ESCAPE '\\') OR id IN (SELECT conversation_id FROM crm_messages WHERE workspace_id = ? AND kind = 'message' AND body LIKE ? ESCAPE '\\'))",
              ws, like, ws, like,
            ]
          : undefined,
      ],
      'COALESCE(last_message_at, created_at) DESC, id', i, ['unread'],
    )
    return page(rows.map((x) => toConv(x as unknown as CrmConversation)), total, i)
  },
})

const assign = defineAction({
  id: 'M11.A03', moduleId: 'M11', name: 'Assign conversation owner',
  description: 'Set the owner of a conversation to an active user.',
  input: z.object({ conversationId: convId, ownerId: id, expectedVersion: ver }).strict(),
  output: convOut,
  effects: ['write'],
  execute: async (i, ctx) => {
    const owner = must(repos(ctx).users, i.ownerId, 'user')
    if (!owner.active) fail('precondition_failed', 'The user is not active.', { missing: ['active_user'], userId: owner.id })
    return change(ctx, i.conversationId, i.expectedVersion, (c) => (c.ownerId === owner.id ? null : { ownerId: owner.id }))
  },
})

const markRead = defineAction({
  id: 'M11.A04', moduleId: 'M11', name: 'Mark conversation read',
  description: 'Clear the unread flag of a conversation. Does nothing if it is already read.',
  input: z.object({ conversationId: convId, expectedVersion: ver }).strict(),
  output: convOut,
  effects: ['write'],
  execute: async (i, ctx) => change(ctx, i.conversationId, i.expectedVersion, (c) => (c.unread ? { unread: false } : null)),
})

const markUnread = defineAction({
  id: 'M11.A05', moduleId: 'M11', name: 'Mark conversation unread',
  description: 'Set the unread flag of a conversation. Does nothing if it is already unread.',
  input: z.object({ conversationId: convId, expectedVersion: ver }).strict(),
  output: convOut,
  effects: ['write'],
  execute: async (i, ctx) => change(ctx, i.conversationId, i.expectedVersion, (c) => (c.unread ? null : { unread: true })),
})

const close = defineAction({
  id: 'M11.A06', moduleId: 'M11', name: 'Close conversation',
  description: 'Close an open conversation. A new inbound message then starts a new conversation.',
  input: z.object({ conversationId: convId, expectedVersion: ver }).strict(),
  output: convOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    change(ctx, i.conversationId, i.expectedVersion, (c) => {
      assertTransition('conversation', c.status, ['open'], 'close it')
      return { status: 'closed', closedAt: nowIso(ctx) }
    }),
})

const reopen = defineAction({
  id: 'M11.A07', moduleId: 'M11', name: 'Reopen conversation',
  description: 'Reopen a closed conversation.',
  input: z.object({ conversationId: convId, expectedVersion: ver }).strict(),
  output: convOut,
  effects: ['write'],
  execute: async (i, ctx) =>
    change(ctx, i.conversationId, i.expectedVersion, (c) => {
      assertTransition('conversation', c.status, ['closed'], 'reopen it')
      return { status: 'open', closedAt: null }
    }),
})

const comment = defineAction({
  id: 'M11.A08', moduleId: 'M11', name: 'Add internal comment',
  description: 'Add a note visible to staff only. It is never delivered and does not count as a reply.',
  input: z.object({ conversationId: convId, body: z.string().trim().min(1).max(2000), authorId: id.optional() }).strict(),
  output: z.object({ messageId: z.string(), conversationId: z.string(), kind: z.literal('internal_comment'), authorId: z.string().nullable(), sentAt: z.string() }),
  effects: ['write'],
  execute: async (i, ctx) =>
    mapStorageErrors(() =>
      repos(ctx).transaction(() => {
        const r = repos(ctx)
        const c = must(r.crmConversations, i.conversationId, 'conversation')
        if (i.authorId) must(r.users, i.authorId, 'user')
        const m = appendMessage(r, c.id, { direction: 'outbound', kind: 'internal_comment', body: i.body, at: nowIso(ctx), authorId: i.authorId ?? null })
        return { messageId: m.id, conversationId: c.id, kind: 'internal_comment' as const, authorId: m.authorId, sentAt: m.sentAt }
      }),
    ),
})

const summary = defineAction({
  id: 'M11.A09', moduleId: 'M11', name: 'Summarize conversation history',
  description: 'Summarize a conversation with counts, first and last times and the last customer message. No model call.',
  input: z.object({ conversationId: convId }).strict(),
  output: z.object({
    conversationId: z.string(), messageCount: z.number().int(), inbound: z.number().int(), outbound: z.number().int(), comments: z.number().int(),
    firstAt: z.string().nullable(), lastAt: z.string().nullable(), awaitingReply: z.boolean(),
    lastInbound: z.object({ id: z.string(), at: z.string(), body: z.string() }).nullable(),
  }),
  effects: ['read'],
  execute: async (i, ctx) => {
    const r = repos(ctx)
    const c = must(r.crmConversations, i.conversationId, 'conversation')
    return { conversationId: c.id, ...summarize(r.crmMessages.list({ where: { conversationId: c.id } })) }
  },
})

const unanswered = defineAction({
  id: 'M11.A10', moduleId: 'M11', name: 'List unanswered conversations',
  description: 'List open conversations whose last message is from the customer and at least the given hours old. Oldest first.',
  input: z.object({ olderThanHours: z.number().int().min(1).max(720).default(24), ownerId: id.optional(), ...pageInput }).strict(),
  output: envelope(z.object({ conversationId: z.string(), contactId: z.string(), channel, ownerId: z.string().nullable(), lastInboundAt: z.string(), waitingHours: z.number().int() })),
  effects: ['read'],
  execute: async (i, ctx) => {
    const now = ctx.clock.now()
    const cutoff = new Date(now.getTime() - i.olderThanHours * 3_600_000).toISOString()
    const params: Array<string | number> = [ctx.workspace.id, cutoff]
    let from = `FROM crm_conversations c JOIN crm_messages m ON m.id = (
        SELECT x.id FROM crm_messages x WHERE x.conversation_id = c.id AND x.kind = 'message' ORDER BY x.sent_at DESC, x.id DESC LIMIT 1)
      WHERE c.workspace_id = ? AND c.status = 'open' AND m.direction = 'inbound' AND m.sent_at <= ?`
    if (i.ownerId) {
      from += ' AND c.owner_id = ?'
      params.push(i.ownerId)
    }
    const total = ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n ${from}`, ...params)?.n ?? 0
    const rows = ctx.storage.all<{ id: string; contact_id: string; channel: z.infer<typeof channel>; owner_id: string | null; sent_at: string }>(
      `SELECT c.id, c.contact_id, c.channel, c.owner_id, m.sent_at ${from} ORDER BY m.sent_at, c.id LIMIT ? OFFSET ?`, ...params, i.limit, i.offset,
    )
    return page(
      rows.map((x) => ({ conversationId: x.id, contactId: x.contact_id, channel: x.channel, ownerId: x.owner_id, lastInboundAt: x.sent_at, waitingHours: Math.floor((now.getTime() - Date.parse(x.sent_at)) / 3_600_000) })),
      total, i,
    )
  },
})

export default defineModule({
  id: 'M11', name: 'Conversations', description: 'Conversation threads across channels: ownership, read state, status, comments and follow-up.',
  actions: [get, search, assign, markRead, markUnread, close, reopen, comment, summary, unanswered],
})
