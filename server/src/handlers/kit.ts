import { createHash } from 'node:crypto'
import { z } from 'zod'
import { type Permission, can } from '../domain/access.js'
import {
  CheckConstraintError,
  ForeignKeyError,
  NotFoundError,
  StorageError,
  UniqueConstraintError,
  VersionConflictError,
} from '../domain/errors.js'
import { ActionError, type ExecutionContext } from '../registry/types.js'
import type { IdGenerator } from '../runtime.js'
import { type Repos, createRepos } from '../storage/repos/index.js'

export type Reason =
  | 'not_found'
  | 'version_conflict'
  | 'duplicate'
  | 'invalid_transition'
  | 'invalid_state'
  | 'last_admin'
  | 'has_open_work'
  | 'forbidden'
  | 'no_requester_email'
  | 'idempotency_mismatch'
  | 'invalid_range'
  | 'invalid_field'

export function fail(reason: Reason, message: string, details?: Record<string, unknown>): never {
  throw new ActionError(reason, message, details)
}

export interface HCtx {
  ctx: ExecutionContext
  actionId: string
  repos: Repos
  ids: IdGenerator
  tz: string
  now(): Date
}

/** Ids derive from the request id, so a retried request collides on the key instead of writing twice. */
export function requestIds(requestId: string): IdGenerator {
  let n = 0
  return {
    next: () => `h-${createHash('sha1').update(`${requestId}:${++n}`).digest('hex').slice(0, 14)}`,
  }
}

export function mapStorageError(e: unknown): unknown {
  if (e instanceof ActionError) return e
  if (e instanceof VersionConflictError) {
    return new ActionError('version_conflict', 'The record was changed by someone else. Reload it and retry.', {
      entity: e.table,
      id: e.id,
      expected: e.expected,
      actual: e.actual,
    })
  }
  if (e instanceof NotFoundError) return new ActionError('not_found', `${e.table} record not found.`, { entity: e.table, id: e.id })
  if (e instanceof ForeignKeyError) return new ActionError('not_found', 'A referenced record does not exist.')
  if (e instanceof UniqueConstraintError) return new ActionError('duplicate', 'A record with the same unique value exists.', { columns: e.columns })
  if (e instanceof CheckConstraintError) return new ActionError('invalid_field', 'A value is not allowed.')
  if (e instanceof StorageError) return new ActionError('invalid_state', 'The change violates a storage rule.')
  return e
}

/**
 * Wraps a handler: builds repos bound to the workspace, runs mutations in one transaction
 * (audit rows included) and maps storage errors to typed ActionErrors.
 */
export function act<I, O>(
  actionId: string,
  mutating: boolean,
  fn: (input: I, h: HCtx) => O,
): (input: I, ctx: ExecutionContext) => Promise<O> {
  return async (input, ctx) => {
    const ids = requestIds(ctx.requestId)
    const repos = createRepos(ctx.storage, ctx.clock, ids, ctx.workspace.id)
    const h: HCtx = { ctx, actionId, repos, ids, tz: repos.queries.workspaceTimezone(), now: () => ctx.clock.now() }
    try {
      return mutating ? repos.transaction(() => fn(input, h)) : fn(input, h)
    } catch (e) {
      throw mapStorageError(e)
    }
  }
}

/** System actor passes. A user actor needs a role that grants the permission. */
export function requirePermission(h: HCtx, p: Permission): void {
  const actor = h.ctx.actor
  if (actor.kind === 'system') return
  const u = h.repos.users.get(actor.id)
  if (!u || !u.active || !can(u.role, p)) fail('forbidden', `Missing permission ${p}.`, { permission: p })
}

export function writeAudit(
  h: HCtx,
  e: { entityType: string; entityId: string; targetUserId?: string | null; summary?: Record<string, string | number | boolean | null> },
): void {
  h.repos.auditEvents.insert({
    actorId: h.ctx.actor.id,
    actionId: h.actionId,
    entityType: e.entityType,
    entityId: e.entityId,
    targetUserId: e.targetUserId ?? null,
    requestId: h.ctx.requestId,
    summary: JSON.stringify(e.summary ?? {}).slice(0, 1000),
  })
}

export const pageInput = {
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).default(0),
}

export const expectedVersion = z.number().int().min(1).describe('Version read earlier, for conflict detection.')

/** Escapes LIKE wildcards. Bind the result as a parameter with ESCAPE '\'. */
export function likeTerm(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

export function safeJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}
