import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { StorageError } from '../../domain/errors.js'
import type { BaseRow } from '../../domain/types.js'
import { ActionError, type ExecutionContext } from '../../registry/index.js'
import { uuidGenerator } from '../../runtime.js'
import type { EntityRepo } from '../../storage/repos/base.js'
import { type Repos, createRepos } from '../../storage/repos/index.js'
import { toRowCamel } from '../../storage/rowMap.js'

/** Repos bound to the caller's workspace. Every statement filters by it. */
export const repos = (ctx: ExecutionContext): Repos => createRepos(ctx.storage, ctx.clock, uuidGenerator, ctx.workspace.id)
export const nowIso = (ctx: ExecutionContext): string => ctx.clock.now().toISOString()
export const newId = (prefix: string): string => `${prefix}-${randomUUID()}`

export const LIMITS = {
  audiencePerCall: 200,
  audienceTotal: 500,
  stepsPerParent: 30,
  fieldsPerParent: 50,
  optionsPerField: 25,
  answersBytes: 8192,
  sampleEventKeys: 20,
  sampleEventBytes: 2048,
  conditionLeaves: 20,
  maxPage: 100,
  defaultPage: 20,
  configBytes: 2048,
} as const

export type Reason =
  | 'not_found'
  | 'invalid_state'
  | 'version_conflict'
  | 'conflict'
  | 'invalid_reference'
  | 'precondition_failed'
  | 'limit_exceeded'
  | 'validation_failed'

/** Throws a typed, client-safe domain error. */
export function fail(reason: Reason, message: string, details?: Record<string, unknown>): never {
  throw new ActionError(reason, message, details)
}

/** Converts storage errors to domain errors. Unknown errors pass through (they surface as internal errors). */
export function mapStorageErrors<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof StorageError) {
      const d = e as StorageError & Record<string, unknown>
      switch (e.code) {
        case 'not_found':
          return fail('not_found', 'The record was not found.', { entity: d.table, id: d.id })
        case 'version_conflict':
          return fail('version_conflict', 'The record changed since it was read. Re-read it and retry.', { expected: d.expected, actual: d.actual })
        case 'unique':
          return fail('conflict', 'A record with the same unique value already exists.', { fields: d.columns })
        case 'foreign_key':
          return fail('invalid_reference', 'A referenced record does not exist.')
        case 'check':
          return fail('validation_failed', 'The value violates a data constraint.')
      }
    }
    throw e
  }
}

/** Workspace-scoped lookup. Unknown and other-workspace ids both give not_found. */
export function must<R extends BaseRow>(repo: EntityRepo<R>, id: string, entity: string): R {
  return repo.get(id) ?? fail('not_found', `${entity} not found.`, { entity, id })
}

/** Optimistic concurrency check for entities read inside the same transaction. */
export function checkVersion(row: BaseRow, expected: number | undefined, entity: string): void {
  if (expected !== undefined && row.version !== expected) {
    fail('version_conflict', `${entity} changed since it was read. Re-read it and retry.`, { expected, actual: row.version })
  }
}

export function assertTransition<S extends string>(entity: string, current: S, allowedFrom: readonly S[], attempted: string): void {
  if (!allowedFrom.includes(current)) {
    fail('invalid_state', `${entity} is ${current}; cannot ${attempted}.`, { entity, current, attempted })
  }
}

export function readJson<T>(text: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (text === null) return fallback
  return schema.parse(JSON.parse(text))
}

export function writeJson(value: unknown, maxBytes: number = LIMITS.configBytes): string {
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text) > maxBytes) fail('limit_exceeded', 'The value is too large.', { limit: maxBytes, got: Buffer.byteLength(text) })
  return text
}

// Shared zod fragments. Keep them small: schemas are shown to the model.
export const id = z.string().min(1).max(64)
export const expectedVersion = z.number().int().min(1)
export const isoInstant = z.iso.datetime()
export const pageInput = {
  limit: z.number().int().min(1).max(LIMITS.maxPage).default(LIMITS.defaultPage),
  offset: z.number().int().min(0).default(0),
}
export const rangeInput = { from: isoInstant.optional(), to: isoInstant.optional() }

export const envelope = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), limit: z.number().int(), offset: z.number().int() })

export function page<T>(items: T[], total: number, p: { limit: number; offset: number }) {
  return { items, total, limit: p.limit, offset: p.offset }
}

/** Moves rows of an ordered child table to make room, then closes gaps. Returns the position for the new row. */
export function openSlot(ctx: ExecutionContext, table: string, parentCol: string, parentId: string, position?: number): number {
  const n = ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${parentCol} = ?`, parentId)?.n ?? 0
  const target = Math.min(Math.max(position ?? n + 1, 1), n + 1)
  renumber(ctx, table, parentCol, parentId, target)
  return target
}

/** Re-sequences positions to 1..n, leaving a gap at `gapAt` if given. Two passes avoid transient unique violations. */
export function renumber(ctx: ExecutionContext, table: string, parentCol: string, parentId: string, gapAt?: number): void {
  ctx.storage.run(`UPDATE ${table} SET position = position + 1000 WHERE ${parentCol} = ?`, parentId)
  const rows = ctx.storage.all<{ id: string }>(`SELECT id FROM ${table} WHERE ${parentCol} = ? ORDER BY position, id`, parentId)
  rows.forEach((r, i) => {
    const pos = i + 1
    ctx.storage.run(`UPDATE ${table} SET position = ? WHERE id = ?`, gapAt !== undefined && pos >= gapAt ? pos + 1 : pos, r.id)
  })
}

export type Cond = [sql: string, ...params: Array<string | number>]

/** Workspace-scoped, filtered, ordered page of rows. `table` and `order` are fixed in code, never caller input. */
export function queryPage<R>(ctx: ExecutionContext, table: string, conds: Array<Cond | undefined>, order: string, p: { limit: number; offset: number }, bools: readonly string[] = []): { rows: R[]; total: number } {
  const live = conds.filter((c): c is Cond => c !== undefined)
  const where = ['workspace_id = ?', ...live.map((c) => c[0])].join(' AND ')
  const params = [ctx.workspace.id, ...live.flatMap((c) => c.slice(1) as Array<string | number>)]
  const total = ctx.storage.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params)?.n ?? 0
  const rows = ctx.storage
    .all<Record<string, unknown>>(`SELECT * FROM ${table} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, p.limit, p.offset)
    .map((r) => {
      const row = toRowCamel<Record<string, unknown>>(r)
      for (const b of bools) row[b] = row[b] === 1
      return row as R
    })
  return { rows, total }
}
