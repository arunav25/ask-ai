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
export interface ConversationRepo {
  create(): Conversation
  get(id: string): Conversation | undefined
  /** Ordered by seq ascending. With a limit, returns the last n messages. */
  messages(id: string, opts?: { limit?: number }): Message[]
  count(id: string): number
  appendMessage(conversationId: string, role: Role, content: string): Message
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
}

const toMessage = (r: MsgRow): Message => ({
  id: r.id,
  conversationId: r.conversation_id,
  seq: r.seq,
  role: r.role,
  content: r.content,
  createdAt: r.created_at,
})

export function createConversationRepo(db: Db, clock: Clock, ids: IdGenerator): ConversationRepo {
  return {
    create() {
      const now = clock.now().toISOString()
      const id = ids.next()
      db.run('INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)', id, now, now)
      return { id, createdAt: now, updatedAt: now }
    },
    get(id) {
      const r = db.get<ConvRow>('SELECT id, created_at, updated_at FROM conversations WHERE id = ?', id)
      return r && { id: r.id, createdAt: r.created_at, updatedAt: r.updated_at }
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
    count(id) {
      return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', id)?.n ?? 0
    },
    appendMessage(conversationId, role, content) {
      return db.transaction(() => {
        const now = clock.now().toISOString()
        const id = ids.next()
        const seq =
          (db.get<{ m: number | null }>('SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?', conversationId)
            ?.m ?? 0) + 1
        db.run(
          'INSERT INTO messages (id, conversation_id, seq, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          id,
          conversationId,
          seq,
          role,
          content,
          now,
        )
        db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', now, conversationId)
        return { id, conversationId, seq, role, content, createdAt: now }
      })
    },
  }
}
