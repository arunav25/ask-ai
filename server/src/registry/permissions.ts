import type { ActionSummary } from './registry.js'
import type { Actor, Effect, Workspace } from './types.js'

export interface PermissionRequest {
  actor: Actor
  workspace: Workspace
  requestId: string
  action: ActionSummary
  effects: readonly Effect[]
  input: unknown
}
export type PermissionDecision = { allow: true } | { allow: false; reason: string }
export type PermissionHook = (req: PermissionRequest) => PermissionDecision | Promise<PermissionDecision>

/** Temporary default. TODO(confirmation task): replace with a real policy before a real handler ships. */
export const allowAll: PermissionHook = () => ({ allow: true })
