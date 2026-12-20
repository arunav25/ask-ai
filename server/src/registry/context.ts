import type { Clock } from '../runtime.js'
import type { Db } from '../storage/db.js'
import type { Actor, ExecutionContext, Workspace } from './types.js'

/** Placeholder until a workspaces table exists. Matches the conversation table's workspace id. */
export const DEFAULT_WORKSPACE: Workspace = { id: 'default', timezone: 'UTC' }
export const SYSTEM_ACTOR: Actor = { id: 'system', role: 'system', kind: 'system' }

export function createExecutionContext(p: { storage: Db; clock: Clock; requestId: string; actor?: Actor; workspace?: Workspace }): ExecutionContext {
  return {
    actor: p.actor ?? SYSTEM_ACTOR,
    workspace: p.workspace ?? DEFAULT_WORKSPACE,
    requestId: p.requestId,
    clock: p.clock,
    storage: p.storage,
  }
}
