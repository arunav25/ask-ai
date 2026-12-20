import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Message } from '../storage/conversationRepo.js'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import type { ConfirmationStatus, ConfirmationView, Plan, RunView } from './types.js'

export const MAX_TOKEN_MISSES = 5

export interface ConfirmationRow {
  id: string
  conversationId: string
  actorId: string
  revision: number
  operationHash: string
  scopeHash: string
  scopeIds: string[]
  plan: Plan
  preview: ConfirmationView
  status: ConfirmationStatus
  attempts: number
  result?: { run: RunView; message: Message }
  createdAt: string
  expiresAt: string
  approvedAt?: string
  decidedAt?: string
}
export type NewConfirmation = Omit<ConfirmationRow, 'status' | 'attempts' | 'result' | 'approvedAt' | 'decidedAt' | 'createdAt'>

export interface ConfirmationRepo {
  /** Supersedes an older pending confirmation of the same conversation in the same transaction. */
  create(row: NewConfirmation, token: string): void
  get(id: string): ConfirmationRow | undefined
  /** The pending one, if any. A pending row past its expiry becomes `expired` first. */
  pendingFor(conversationId: string): ConfirmationRow | undefined
  /** Compare and set. False when the row was not in `from`. */
  transition(id: string, from: ConfirmationStatus, to: ConfirmationStatus, patch?: { approvedAt?: string; decidedAt?: string }): boolean
  supersedePending(conversationId: string): number
  /** Constant-time. A wrong token counts as a miss. Too many misses expire the confirmation. */
  verifyToken(id: string, token: string): boolean
  /** Issues a new token and invalidates the old one. */
  rotateToken(id: string): string
  /** Stores the result and moves approved -> consumed. */
  finish(id: string, result: NonNullable<ConfirmationRow['result']>): boolean
  /** Stores the reply of a decline so a repeated decline returns the same answer. */
  saveResult(id: string, result: NonNullable<ConfirmationRow['result']>): void
}

export const newToken = (): string => randomBytes(32).toString('base64url')
const hashToken = (t: string): Buffer => createHash('sha256').update(t).digest()

interface Raw {
  id: string
  conversation_id: string
  actor_id: string
  revision: number
  operation_hash: string
  scope_hash: string
  scope_ids: string
  plan: string
  preview: string
  status: ConfirmationStatus
  token_hash: string
  attempts: number
  result: string | null
  created_at: string
  expires_at: string
  approved_at: string | null
  decided_at: string | null
}

const map = (r: Raw): ConfirmationRow => ({
  id: r.id,
  conversationId: r.conversation_id,
  actorId: r.actor_id,
  revision: r.revision,
  operationHash: r.operation_hash,
  scopeHash: r.scope_hash,
  scopeIds: JSON.parse(r.scope_ids) as string[],
  plan: JSON.parse(r.plan) as Plan,
  preview: JSON.parse(r.preview) as ConfirmationView,
  status: r.status,
  attempts: r.attempts,
  ...(r.result ? { result: JSON.parse(r.result) as ConfirmationRow['result'] } : {}),
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  ...(r.approved_at ? { approvedAt: r.approved_at } : {}),
  ...(r.decided_at ? { decidedAt: r.decided_at } : {}),
})

export function createConfirmationRepo(db: Db, clock: Clock): ConfirmationRepo {
  const now = () => clock.now().toISOString()
  const repo: ConfirmationRepo = {
    create(row, token) {
      db.transaction(() => {
        repo.supersedePending(row.conversationId)
        db.run(
          `INSERT INTO confirmations (id, conversation_id, actor_id, revision, operation_hash, scope_hash, scope_ids, plan, preview, status, token_hash, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
          row.id,
          row.conversationId,
          row.actorId,
          row.revision,
          row.operationHash,
          row.scopeHash,
          JSON.stringify(row.scopeIds),
          JSON.stringify(row.plan),
          JSON.stringify(row.preview),
          hashToken(token).toString('hex'),
          now(),
          row.expiresAt,
        )
      })
    },
    get(id) {
      const r = db.get<Raw>('SELECT * FROM confirmations WHERE id = ?', id)
      return r ? map(r) : undefined
    },
    pendingFor(conversationId) {
      const r = db.get<Raw>("SELECT * FROM confirmations WHERE conversation_id = ? AND status = 'pending'", conversationId)
      if (!r) return undefined
      if (now() >= r.expires_at) {
        repo.transition(r.id, 'pending', 'expired', { decidedAt: now() })
        return undefined
      }
      return map(r)
    },
    transition(id, from, to, patch = {}) {
      const r = db.run(
        'UPDATE confirmations SET status = ?, approved_at = COALESCE(?, approved_at), decided_at = COALESCE(?, decided_at) WHERE id = ? AND status = ?',
        to,
        patch.approvedAt ?? null,
        patch.decidedAt ?? null,
        id,
        from,
      )
      return r.changes === 1
    },
    supersedePending(conversationId) {
      return db.run("UPDATE confirmations SET status = 'superseded', decided_at = ? WHERE conversation_id = ? AND status = 'pending'", now(), conversationId).changes
    },
    verifyToken(id, token) {
      const r = db.get<{ token_hash: string; attempts: number; status: ConfirmationStatus }>('SELECT token_hash, attempts, status FROM confirmations WHERE id = ?', id)
      if (!r) return false
      const given = hashToken(token)
      const want = Buffer.from(r.token_hash, 'hex')
      if (want.length === given.length && timingSafeEqual(want, given)) return true
      db.run('UPDATE confirmations SET attempts = attempts + 1 WHERE id = ?', id)
      if (r.attempts + 1 >= MAX_TOKEN_MISSES) repo.transition(id, 'pending', 'expired', { decidedAt: now() })
      return false
    },
    rotateToken(id) {
      const token = newToken()
      db.run('UPDATE confirmations SET token_hash = ? WHERE id = ?', hashToken(token).toString('hex'), id)
      return token
    },
    saveResult(id, result) {
      db.run('UPDATE confirmations SET result = ? WHERE id = ?', JSON.stringify(result), id)
    },
    finish(id, result) {
      return db.run("UPDATE confirmations SET status = 'consumed', result = ?, decided_at = ? WHERE id = ? AND status = 'approved'", JSON.stringify(result), now(), id).changes === 1
    },
  }
  return repo
}
