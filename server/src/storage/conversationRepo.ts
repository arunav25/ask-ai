import { makeTitle } from '../chat/title.js'
import { type StoredRun, parseStoredRun } from '../chat/runStore.js'
import type { Clock, IdGenerator } from '../runtime.js'
import type { Db } from './db.js'

export type Role = 'user' | 'assistant'
export interface Message {
  id: string
  conversationId: string
  seq: number
  role: Role
  content: string
  createdAt: string
}
export interface Conversation {
  id: string
  createdAt: string
  updatedAt: string
}
export interface ConversationSummary {
  id: string
  title: string
  updatedAt: string
  messageCount: number
  status: 'idle' | 'awaiting_confirmation'
}
export interface MessageWithRun extends Message {
  run: StoredRun | null
  runOmitted?: true
}
export interface ConversationRepo {
  create(actorId?: string): Conversation
  get(id: string): Conversation | undefined
  /** Like get, but undefined for a conversation of another actor. */
  getFor(id: string, actorId: string): Conversation | undefined
  /** Ordered by seq ascending. With a limit, returns the last n messages. */
  messages(id: string, opts?: { limit?: number }): Message[]
  /** Messages with their stored runs. Only the last `runsForLast` assistant messages carry a run. */
  messagesWithRuns(id: string, opts: { limit: number; runsForLast: number }): MessageWithRun[]
  list(actorId: string, opts: { limit: number; cursor?: { updatedAt: string; id: string } }): { items: ConversationSummary[]; next?: string }
  count(id: string): number
  appendMessage(conversationId: string, role: Role, content: string, run?: StoredRun): Message
}

interface ConvRow {
  id: string
  created_at: string
  updated_at: string
}
interface MsgRow {
  id: string
  conversation_id: string
  seq: number
  role: Role
  content: string
  created_at: string
  run_json?: string | null
}

const toMessage = (r: MsgRow): Message => ({
  id: r.id,
  conversationId: r.conversation_id,
  seq: r.seq,
  role: r.role,
  content: r.content,
  createdAt: r.created_at,
})
const toConv = (r: ConvRow): Conversation => ({ id: r.id, createdAt: r.created_at, updatedAt: r.updated_at })

export const encodeCursor = (c: { updatedAt: string; id: string }): string => Buffer.from(`${c.updatedAt}|${c.id}`).toString('base64url')
export function decodeCursor(s: string): { updatedAt: string; id: string } | undefined {
  const [updatedAt, id, extra] = Buffer.from(s, 'base64url').toString('utf8').split('|')
  return updatedAt && id && extra === undefined ? { updatedAt, id } : undefined
}

export function createConversationRepo(db: Db, clock: Clock, ids: IdGenerator): ConversationRepo {
  const repo: ConversationRepo = {
    create(actorId = 'user-default') {
      const now = clock.now().toISOString()
      const id = ids.next()
      db.run('INSERT INTO conversations (id, actor_id, created_at, updated_at) VALUES (?, ?, ?, ?)', id, actorId, now, now)
      return { id, createdAt: now, updatedAt: now }
    },
    get(id) {
      const r = db.get<ConvRow>('SELECT id, created_at, updated_at FROM conversations WHERE id = ?', id)
      return r && toConv(r)
    },
    getFor(id, actorId) {
      const r = db.get<ConvRow>('SELECT id, created_at, updated_at FROM conversations WHERE id = ? AND actor_id = ?', id, actorId)
      return r && toConv(r)
    },
    messages(id, opts) {
      const limit = opts?.limit
      const rows =
        limit === undefined
          ? db.all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq ASC', id)
          : db
              .all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?', id, limit)
              .reverse()
      return rows.map(toMessage)
    },
    messagesWithRuns(id, opts) {
      const rows = db.all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?', id, opts.limit).reverse()
      let left = opts.runsForLast
      const out: MessageWithRun[] = []
      for (const r of [...rows].reverse()) {
        const m = toMessage(r)
        if (r.role !== 'assistant' || !r.run_json) {
          out.push({ ...m, run: null })
        } else if (left > 0) {
          left--
          out.push({ ...m, run: parseStoredRun(r.run_json) })
        } else {
          out.push({ ...m, run: null, runOmitted: true })
        }
      }
      return out.reverse()
    },
    list(actorId, { limit, cursor }) {
      const rows = db.all<ConvRow & { title: string; n: number; pending: number }>(
        `SELECT c.id, c.title, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS n,
                EXISTS (SELECT 1 FROM confirmations f WHERE f.conversation_id = c.id AND f.status = 'pending') AS pending
         FROM conversations c
         WHERE c.actor_id = ? AND (? IS NULL OR c.updated_at < ? OR (c.updated_at = ? AND c.id < ?))
         ORDER BY c.updated_at DESC, c.id DESC LIMIT ?`,
        actorId,
        cursor?.updatedAt ?? null,
        cursor?.updatedAt ?? null,
        cursor?.updatedAt ?? null,
        cursor?.id ?? null,
        limit + 1,
      )
      const page = rows.slice(0, limit)
      const last = page[page.length - 1]
      // Conversations from before titles were stored get theirs from the first user message.
      const titleOf = (r: { id: string; title: string }): string =>
        r.title || makeTitle(db.get<{ content: string }>("SELECT content FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY seq LIMIT 1", r.id)?.content ?? '')
      return {
        items: page.map((r) => ({ id: r.id, title: titleOf(r), updatedAt: r.updated_at, messageCount: r.n, status: r.pending ? 'awaiting_confirmation' : 'idle' })),
        ...(rows.length > limit && last ? { next: encodeCursor({ updatedAt: last.updated_at, id: last.id }) } : {}),
      }
    },
    count(id) {
      return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', id)?.n ?? 0
    },
    appendMessage(conversationId, role, content, run) {
      return db.transaction(() => {
        const now = clock.now().toISOString()
        const id = ids.next()
        const seq =
          (db.get<{ m: number | null }>('SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?', conversationId)
            ?.m ?? 0) + 1
        db.run(
          'INSERT INTO messages (id, conversation_id, seq, role, content, created_at, run_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
          id,
          conversationId,
          seq,
          role,
          content,
          now,
          run ? JSON.stringify(run) : null,
        )
        db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', now, conversationId)
        if (role === 'user' && seq === 1) db.run("UPDATE conversations SET title = ? WHERE id = ? AND title = ''", makeTitle(content), conversationId)
        return { id, conversationId, seq, role, content, createdAt: now }
      })
    },
  }
  return repo
}
