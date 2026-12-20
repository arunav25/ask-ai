import {
  CheckConstraintError,
  ForeignKeyError,
  NotFoundError,
  StorageError,
  UniqueConstraintError,
  VersionConflictError,
} from '../../domain/errors.js'
import type { BaseRow } from '../../domain/types.js'
import { ActionError, type ExecutionContext } from '../../registry/types.js'
import type { EntityRepo } from '../../storage/repos/base.js'
import { type Scope, withScope } from './scope.js'

export type Reason =
  | 'not_found'
  | 'version_conflict'
  | 'duplicate'
  | 'invalid_reference'
  | 'invalid_state'
  | 'invalid_input'
  | 'limit_exceeded'

/** The dispatcher drops `details`, so ids go into the message in a fixed `(id: x)` format. */
export function fail(reason: Reason, message: string, details?: Record<string, unknown>): never {
  throw new ActionError(reason, message, details)
}

/** Extracts the `(id: x)` part of a failure message. */
export function parseReasonId(message: string): string | undefined {
  return /\(id: ([^)]+)\)/.exec(message)?.[1]
}

function translate(e: unknown): never {
  if (e instanceof ActionError) throw e
  if (e instanceof NotFoundError) fail('not_found', `Record not found (id: ${e.id})`)
  if (e instanceof VersionConflictError) {
    fail('version_conflict', `Version conflict (expected ${e.expected}, current ${e.actual ?? 'none'})`, { id: e.id })
  }
  if (e instanceof UniqueConstraintError) fail('duplicate', 'A record with the same unique value already exists')
  if (e instanceof ForeignKeyError) fail('invalid_reference', 'A referenced record does not exist or is still in use')
  if (e instanceof CheckConstraintError) fail('invalid_state', 'The change violates a data rule')
  if (e instanceof StorageError) fail('invalid_state', 'The change could not be stored')
  throw e
}

/** Runs a read in the caller's workspace scope, mapping storage errors to typed action errors. */
export async function read<T>(ctx: ExecutionContext, fn: (s: Scope) => T): Promise<T> {
  try {
    return fn(withScope(ctx))
  } catch (e) {
    return translate(e)
  }
}

/** Runs a write in one transaction. Any failure rolls the whole handler back. */
export async function write<T>(ctx: ExecutionContext, fn: (s: Scope) => T): Promise<T> {
  try {
    const s = withScope(ctx)
    return s.tx(() => fn(s))
  } catch (e) {
    return translate(e)
  }
}

export function mustFind<R extends BaseRow, D extends keyof R>(repo: EntityRepo<R, D>, id: string, label: string): R {
  const row = repo.get(id)
  if (!row) fail('not_found', `${label} not found (id: ${id})`)
  return row
}

/** Compare and set. Without `expectedVersion` the current version is used (last write wins, still atomic). */
export function updateRow<R extends BaseRow, D extends keyof R>(
  repo: EntityRepo<R, D>,
  row: R,
  expectedVersion: number | undefined,
  patch: Parameters<EntityRepo<R, D>['update']>[2],
): R {
  return repo.update(row.id, expectedVersion ?? row.version, patch)
}
