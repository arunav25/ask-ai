import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { CheckConstraintError, ForeignKeyError, NotFoundError, UniqueConstraintError, VersionConflictError } from '../../domain/errors.js'
import { localDateOf, formatDate } from '../../domain/policy.js'
import { uuidGenerator } from '../../runtime.js'
import { ActionError, type Effect, type ExecutionContext, defineAction, isMutating } from '../../registry/index.js'
import { type Repos, createRepos } from '../../storage/repos/index.js'
import type { BaseRow } from '../../domain/types.js'
import type { EntityRepo } from '../../storage/repos/base.js'
import { fail } from './errors.js'

export interface Kit {
  r: Repos
  ctx: ExecutionContext
  now: Date
  nowIso: string
  /** Workspace-local calendar date, YYYY-MM-DD. */
  today: string
  newId(prefix: string): string
}

export function makeKit(ctx: ExecutionContext): Kit {
  const now = ctx.clock.now()
  return {
    r: createRepos(ctx.storage, ctx.clock, uuidGenerator, ctx.workspace.id),
    ctx,
    now,
    nowIso: now.toISOString(),
    today: formatDate(localDateOf(now, ctx.workspace.timezone)),
    newId: (prefix) => `${prefix}-${randomUUID()}`,
  }
}

/** Storage errors become client-safe action errors. Anything else is rethrown (HTTP 500, no detail). */
export function translate(e: unknown): unknown {
  if (e instanceof NotFoundError) return new ActionError('not_found', `No ${e.table.replace(/_/g, ' ')} with id ${e.id}.`, { entity: e.table, id: e.id })
  if (e instanceof VersionConflictError) {
    return new ActionError('version_conflict', 'The record changed since it was read. Read it again and retry.', { entity: e.table, id: e.id, expected: e.expected, actual: e.actual })
  }
  if (e instanceof UniqueConstraintError) return new ActionError('duplicate', 'A record with the same unique value already exists.', { entity: e.message.split(':')[0], columns: e.columns })
  if (e instanceof ForeignKeyError) return new ActionError('not_found', 'A referenced record does not exist.')
  if (e instanceof CheckConstraintError) return new ActionError('invalid_state', 'The change breaks a data rule.')
  return e
}

export function commerceAction<In extends z.ZodType, Out extends z.ZodType>(a: {
  id: string
  name: string
  description: string
  input: In
  output: Out
  effects: readonly Effect[]
  run: (input: z.output<In>, k: Kit) => z.input<Out>
}) {
  const mutating = isMutating(a.effects)
  return defineAction({
    id: a.id,
    moduleId: a.id.split('.')[0] ?? '',
    name: a.name,
    description: a.description,
    input: a.input,
    output: a.output,
    effects: a.effects,
    execute: async (input, ctx) => {
      try {
        const body = (): z.input<Out> => a.run(input, makeKit(ctx))
        return mutating ? ctx.storage.transaction(body) : body()
      } catch (e) {
        throw translate(e)
      }
    },
  })
}

/** Optimistic guard: a caller supplied version must match the row just read. */
export function guard(row: BaseRow, expected: number | undefined, entity: string): void {
  if (expected !== undefined && expected !== row.version) {
    fail('version_conflict', 'The record changed since it was read. Read it again and retry.', { entity, id: row.id, expected, actual: row.version })
  }
}

/** Update a row after re-reading its current version inside the transaction. */
export function patch<R extends BaseRow>(repo: EntityRepo<R>, id: string, changes: Parameters<EntityRepo<R>['update']>[2]): R {
  return repo.update(id, repo.getOrThrow(id).version, changes)
}

/** Next unused number like Q-0007. */
export function nextNumber(repo: EntityRepo<BaseRow & { number: string }>, prefix: string, base = 0): string {
  let n = repo.count() + 1 + base
  while (repo.find({ number: `${prefix}-${String(n).padStart(4, '0')}` })) n++
  return `${prefix}-${String(n).padStart(4, '0')}`
}

export function requireFields(input: Record<string, unknown>, fields: readonly string[], what: string): void {
  if (!fields.some((f) => input[f] !== undefined)) fail('invalid_input', `Provide at least one of: ${fields.join(', ')}.`, { fields, action: what })
}
