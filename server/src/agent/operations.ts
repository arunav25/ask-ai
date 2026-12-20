import { createHash } from 'node:crypto'
import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import { canonicalJson } from '../storage/stateHash.js'

/** One key per logical write: the conversation, the action and the resolved args. */
export const operationKey = (conversationId: string, actionId: string, args: unknown): string =>
  createHash('sha256').update(`${conversationId}|${actionId}|${canonicalJson(args)}`).digest('hex')

export interface OperationRepo {
  /** `new` the caller must run the handler. `started` an earlier run may have committed. `done` carries the stored result. */
  reserve(conversationId: string, key: string, actionId: string): { state: 'new' | 'started' | 'done'; result?: unknown }
  complete(conversationId: string, key: string, result: unknown): void
  /** The handler failed for sure, so a retry may run it again. */
  release(conversationId: string, key: string): void
}

interface Row {
  status: 'started' | 'done'
  result: string | null
}

export function createOperationRepo(db: Db, clock: Clock): OperationRepo {
  return {
    reserve(conversationId, key, actionId) {
      return db.transaction(() => {
        const now = clock.now().toISOString()
        const ins = db.run(
          "INSERT OR IGNORE INTO agent_operations (conversation_id, op_key, action_id, status, created_at, updated_at) VALUES (?, ?, ?, 'started', ?, ?)",
          conversationId,
          key,
          actionId,
          now,
          now,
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
  }
}
