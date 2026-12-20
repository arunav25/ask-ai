import { createHash } from 'node:crypto'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { canonicalJson } from '../storage/stateHash.js'

/** One key per logical write: the conversation, the action and the resolved args. */
export const operationKey = (conversationId: string, actionId: string, args: unknown): string =>
  createHash('sha256').update(`${conversationId}|${actionId}|${canonicalJson(args)}`).digest('hex')

/** Key of one write that the user confirmed. Bound to the confirmation, so a retry reuses it and a new request gets new keys. */
export const confirmedKey = (p: { conversationId: string; confirmationId: string; stepId: string; actionId: string; target: string; args: unknown }): string =>
  createHash('sha256').update(`${p.conversationId}|${p.confirmationId}|${p.stepId}|${p.actionId}|${p.target}|${canonicalJson(p.args)}`).digest('hex')

export interface OperationMeta {
  planRevision?: number
  confirmationId?: string
  targetId?: string
  stepId?: string
}

export interface OperationRepo {
  /** `new` the caller must run the handler. `started` an earlier run may have committed. `done` carries the stored result. */
  reserve(conversationId: string, key: string, actionId: string, meta?: OperationMeta): { state: 'new' | 'started' | 'done'; result?: unknown }
  complete(conversationId: string, key: string, result: unknown): void
  /** The handler failed for sure, so a retry may run it again. */
  release(conversationId: string, key: string): void
  /** A write failed and may have committed. The row stays `started` so a retry reconciles before it writes. */
  markUncertain(conversationId: string, key: string, errorClass: string, attempts: number): void
  /** Operations of one confirmation, for status after a restart. */
  byConfirmation(confirmationId: string): Array<{ key: string; stepId?: string; targetId?: string; state: 'started' | 'done'; errorClass?: string; attempts: number }>
}

interface Row {
  status: 'started' | 'done'
  result: string | null
}

export function createOperationRepo(db: Db, clock: Clock): OperationRepo {
  return {
    reserve(conversationId, key, actionId, meta) {
      return db.transaction(() => {
        const now = clock.now().toISOString()
        const ins = db.run(
          "INSERT OR IGNORE INTO agent_operations (conversation_id, op_key, action_id, status, created_at, updated_at, plan_revision, confirmation_id, target_id, step_id) VALUES (?, ?, ?, 'started', ?, ?, ?, ?, ?, ?)",
          conversationId,
          key,
          actionId,
          now,
          now,
          meta?.planRevision ?? null,
          meta?.confirmationId ?? null,
          meta?.targetId ?? null,
          meta?.stepId ?? null,
        )
        if (ins.changes === 1) return { state: 'new' as const }
        const row = db.get<Row>('SELECT status, result FROM agent_operations WHERE conversation_id = ? AND op_key = ?', conversationId, key)
        if (row?.status === 'done') return { state: 'done' as const, result: row.result ? JSON.parse(row.result) : undefined }
        return { state: 'started' as const }
      })
    },
    complete(conversationId, key, result) {
      db.run(
        "UPDATE agent_operations SET status = 'done', result = ?, updated_at = ? WHERE conversation_id = ? AND op_key = ?",
        JSON.stringify(result),
        clock.now().toISOString(),
        conversationId,
        key,
      )
    },
    release(conversationId, key) {
      db.run('DELETE FROM agent_operations WHERE conversation_id = ? AND op_key = ?', conversationId, key)
    },
    markUncertain(conversationId, key, errorClass, attempts) {
      db.run("UPDATE agent_operations SET error_class = ?, attempts = ?, updated_at = ? WHERE conversation_id = ? AND op_key = ? AND status = 'started'", errorClass, attempts, clock.now().toISOString(), conversationId, key)
    },
    byConfirmation(confirmationId) {
      return db
        .all<{ op_key: string; step_id: string | null; target_id: string | null; status: 'started' | 'done'; error_class: string | null; attempts: number }>(
          'SELECT op_key, step_id, target_id, status, error_class, attempts FROM agent_operations WHERE confirmation_id = ? ORDER BY created_at, op_key',
          confirmationId,
        )
        .map((r) => ({ key: r.op_key, ...(r.step_id ? { stepId: r.step_id } : {}), ...(r.target_id ? { targetId: r.target_id } : {}), state: r.status, ...(r.error_class ? { errorClass: r.error_class } : {}), attempts: r.attempts }))
    },
  }
}
