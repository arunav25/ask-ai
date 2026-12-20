import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  CheckConstraintError,
  ForeignKeyError,
  NotFoundError,
  StorageError,
  UniqueConstraintError,
  VersionConflictError,
} from '../../domain/errors.js'
import type { BaseRow } from '../../domain/types.js'
import { ActionError, type Effect, type ExecutionContext, defineAction } from '../../registry/types.js'
import { type Repos, createRepos } from '../../storage/repos/index.js'
import type { EntityRepo } from '../../storage/repos/base.js'

export const Id = z.string().min(1).max(100)
/** Optimistic concurrency token. When given, the write fails if the row changed since it was read. */
export const ExpectedVersion = z.number().int().min(1).optional()
export const Slug = z.string().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lowercase letters, digits and single dashes')
export const SeoTitle = z.string().trim().max(70)
export const SeoDescription = z.string().trim().max(160)
export const Limit = z.number().int().min(1).max(100).default(25)
export const Offset = z.number().int().min(0).default(0)

export const newId = (prefix: string): string => `${prefix}-${randomUUID().slice(0, 8)}`

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

/** Translates storage errors into typed, client-safe action errors. */
export function mapStorageError(e: unknown): never {
  if (e instanceof ActionError) throw e
  if (e instanceof NotFoundError) throw new ActionError('not_found', `${e.table} ${e.id} was not found.`, { table: e.table, id: e.id })
  if (e instanceof VersionConflictError) {
    throw new ActionError('version_conflict', 'The record changed since it was read. Re-read it and try again.', {
      table: e.table,
      id: e.id,
      expectedVersion: e.expected,
      actualVersion: e.actual,
    })
  }
  if (e instanceof ForeignKeyError) throw new ActionError('not_found', 'A referenced record does not exist.')
  if (e instanceof UniqueConstraintError) throw new ActionError('conflict', 'A record with that value already exists.', { columns: e.columns })
  if (e instanceof CheckConstraintError) throw new ActionError('invalid_input', 'The value violates a data rule.')
  if (e instanceof StorageError) throw new ActionError(e.code, e.message)
  throw e
}

/** Runs the body in one transaction against repos scoped to the caller's workspace. */
export async function withRepos<T>(ctx: ExecutionContext, fn: (r: Repos) => T): Promise<T> {
  const r = createRepos(ctx.storage, ctx.clock, { next: () => randomUUID() }, ctx.workspace.id)
  try {
    return r.transaction(() => fn(r))
  } catch (e) {
    return mapStorageError(e)
  }
}

export const nowIso = (ctx: ExecutionContext): string => ctx.clock.now().toISOString()

export function notFound(label: string, id: string): ActionError {
  return new ActionError('not_found', `${label} ${id} was not found.`, { id })
}

export function need<R>(row: R | undefined, label: string, id: string): R {
  if (!row) throw notFound(label, id)
  return row
}

export function checkVersion(row: BaseRow, expected: number | undefined, label: string): void {
  if (expected !== undefined && expected !== row.version) {
    throw new ActionError('version_conflict', `${label} changed since it was read. Re-read it and try again.`, {
      id: row.id,
      expectedVersion: expected,
      actualVersion: row.version,
    })
  }
}

/** Loads a row, checks the optional version token, applies the patch with an atomic compare and set. */
export function patchRow<R extends BaseRow>(
  repo: EntityRepo<R>,
  label: string,
  id: string,
  expected: number | undefined,
  patch: Parameters<EntityRepo<R>['update']>[2],
): R {
  const row = need(repo.get(id), label, id)
  checkVersion(row, expected, label)
  return repo.update(id, row.version, patch)
}

export function invalid(message: string, details?: Record<string, unknown>): ActionError {
  return new ActionError('invalid_input', message, details)
}

export function conflict(reason: string, message: string, details?: Record<string, unknown>): ActionError {
  return new ActionError(reason, message, details)
}

/** Deletes rows by primary key, scoped to the workspace. Table names are fixed in code. */
export function deleteWhere(ctx: ExecutionContext, table: 'asset_access_links' | 'funnel_events' | 'funnel_steps' | 'landing_page_sections' | 'media_assets', column: 'id' | 'asset_id' | 'step_id' | 'funnel_id' | 'page_id', value: string): number {
  return ctx.storage.run(`DELETE FROM ${table} WHERE ${column} = ? AND workspace_id = ?`, value, ctx.workspace.id).changes
}

export function parseJsonArray<T>(s: string): T[] {
  try {
    const v: unknown = JSON.parse(s)
    return Array.isArray(v) ? (v as T[]) : []
  } catch {
    return []
  }
}

/** True when the ids are exactly the same set, with no repeats. */
export function isPermutation(given: readonly string[], actual: readonly string[]): boolean {
  return given.length === actual.length && new Set(given).size === given.length && given.every((g) => actual.includes(g))
}

export function paginate<T>(rows: T[], limit: number, offset: number): { items: T[]; total: number } {
  return { items: rows.slice(offset, offset + limit), total: rows.length }
}

export function matches(query: string | undefined, ...fields: Array<string | null | undefined>): boolean {
  if (!query) return true
  const q = query.toLowerCase()
  return fields.some((f) => f?.toLowerCase().includes(q))
}

export const PublishStatus = z.enum(['draft', 'published', 'unpublished'])

export interface AssetReference {
  kind: 'landing_page' | 'blog_post'
  id: string
  title: string
  role: 'hero' | 'cover'
}
export const AssetReferenceSchema = z.object({
  kind: z.enum(['landing_page', 'blog_post']),
  id: z.string(),
  title: z.string(),
  role: z.enum(['hero', 'cover']),
})

/** Cross-module read: where an asset is used. */
export function assetReferences(r: Repos, assetId: string): AssetReference[] {
  return [
    ...r.landingPages.list({ where: { heroAssetId: assetId }, orderBy: 'title' }).map((p): AssetReference => ({ kind: 'landing_page', id: p.id, title: p.title, role: 'hero' })),
    ...r.blogPosts.list({ where: { coverAssetId: assetId }, orderBy: 'title' }).map((p): AssetReference => ({ kind: 'blog_post', id: p.id, title: p.title, role: 'cover' })),
  ]
}

/** Builds the action factory for one module. Action ids are Mnn.Ann. */
export function actFor(moduleId: string) {
  return <I extends z.ZodType, O extends z.ZodType>(
    n: number,
    name: string,
    description: string,
    effects: Effect[],
    input: I,
    output: O,
    execute: (i: z.output<I>, ctx: ExecutionContext) => Promise<z.input<O>>,
  ) => defineAction({ id: `${moduleId}.A${String(n).padStart(2, '0')}`, moduleId, name, description, input, output, effects, execute })
}
