/** Shared helpers for catalog modules. The leading underscore keeps the loader from treating this as a module. */
import { z } from 'zod'
import {
  CheckConstraintError,
  ForeignKeyError,
  NotFoundError,
  StorageError,
  UniqueConstraintError,
  VersionConflictError,
} from '../domain/errors.js'
import type { BaseRow } from '../domain/types.js'
import { ActionError, type ExecutionContext } from '../registry/types.js'
import { uuidGenerator } from '../runtime.js'
import type { SqlValue } from '../storage/db.js'
import type { EntityRepo, RowPatch } from '../storage/repos/base.js'
import { type Repos, createRepos } from '../storage/repos/index.js'

export function kit(ctx: ExecutionContext): { r: Repos; now: () => Date; iso: () => string } {
  return {
    r: createRepos(ctx.storage, ctx.clock, uuidGenerator, ctx.workspace.id),
    now: () => ctx.clock.now(),
    iso: () => ctx.clock.now().toISOString(),
  }
}

/** Maps storage errors to typed action errors. Always throws. */
export function mapStorageError(e: unknown, field?: string): never {
  if (e instanceof ActionError) throw e
  if (e instanceof VersionConflictError) throw new ActionError('version_conflict', 'The record changed since it was read.', { expected: e.expected, actual: e.actual })
  if (e instanceof NotFoundError) throw new ActionError('not_found', `${e.table} ${e.id} not found`, field ? { field } : undefined)
  if (e instanceof ForeignKeyError) throw new ActionError('not_found', 'A referenced record does not exist.', field ? { field } : undefined)
  if (e instanceof UniqueConstraintError) throw new ActionError('conflict', 'A record with the same unique value already exists.', { columns: e.columns })
  if (e instanceof CheckConstraintError || e instanceof StorageError) throw e
  throw e
}

export function tx<T>(ctx: ExecutionContext, fn: () => T): T {
  try {
    return ctx.storage.transaction(fn)
  } catch (e) {
    return mapStorageError(e)
  }
}

/** Workspace-scoped get. Throws not_found naming the input field. */
export function need<R extends BaseRow>(repo: EntityRepo<R>, id: string, field: string): R {
  const row = repo.get(id)
  if (!row) throw new ActionError('not_found', `${field} ${id} not found`, { field })
  return row
}

/** Version-checked update. An undefined expectedVersion uses the version just read (inside the same transaction). */
export function patch<R extends BaseRow>(repo: EntityRepo<R>, row: R, expectedVersion: number | undefined, p: RowPatch<R>): R {
  return repo.update(row.id, expectedVersion ?? row.version, p)
}

/** Throws when an explicit expectedVersion is already stale, before any work is done. */
export function checkVersion(row: BaseRow, expected: number | undefined): void {
  if (expected !== undefined && expected !== row.version) {
    throw new ActionError('version_conflict', 'The record changed since it was read.', { expected, actual: row.version })
  }
}

export const invalid = (rule: string, message: string, details: Record<string, unknown> = {}): ActionError =>
  new ActionError('invalid_state', message, { rule, ...details })

// ---- Schema bits ----
export const id = z.string().min(1).max(64)
export const ver = z.number().int().min(1).optional().describe('Optimistic lock: fail if the record version differs')
export const iso = z.iso.datetime()
export const pageIn = {
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).max(100000).default(0),
}
export const listOut = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), limit: z.number().int(), offset: z.number().int() })
export const preview = (s: string, n = 200): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
export const like = (term: string): string => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/** Fixed SQL fragments from handler code only. User values go in params. */
export function pageQuery<T>(
  ctx: ExecutionContext,
  q: { select: string; from: string; where: string[]; params: SqlValue[]; order: string; limit: number; offset: number },
): { items: T[]; total: number; limit: number; offset: number } {
  const where = ['t.workspace_id = ?', ...q.where].join(' AND ')
  const params: SqlValue[] = [ctx.workspace.id, ...q.params]
  const total = ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${q.from} WHERE ${where}`, ...params)?.n ?? 0
  const items = ctx.storage.all<T>(`SELECT ${q.select} FROM ${q.from} WHERE ${where} ORDER BY ${q.order} LIMIT ? OFFSET ?`, ...params, q.limit, q.offset)
  return { items, total, limit: q.limit, offset: q.offset }
}
