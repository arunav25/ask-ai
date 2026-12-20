import {
  CheckConstraintError,
  ForeignKeyError,
  NotFoundError,
  UniqueConstraintError,
  VersionConflictError,
} from '../../domain/errors.js'
import type { BaseRow } from '../../domain/types.js'
import type { Clock, IdGenerator } from '../../runtime.js'
import type { Db, SqlValue } from '../db.js'

export interface TableSpec {
  /** Fixed in code, never caller input. */
  table: string
  /** Entity columns in camelCase, excluding the base columns. */
  columns: readonly string[]
  booleans?: readonly string[]
}

type Where<R> = Partial<Record<keyof R & string, SqlValue | boolean>>
/** Keys in D have a database default, so callers may omit them on insert. */
export type NewRow<R extends BaseRow, D extends keyof R = never> = Omit<R, keyof BaseRow | D> &
  Partial<Pick<R, D>> & { id?: string; createdAt?: string }
export type RowPatch<R extends BaseRow> = Partial<Omit<R, keyof BaseRow>>

export interface EntityRepo<R extends BaseRow, D extends keyof R = never> {
  get(id: string): R | undefined
  getOrThrow(id: string): R
  list(opts?: { where?: Where<R>; orderBy?: keyof R & string; limit?: number; offset?: number }): R[]
  find(where: Where<R>): R | undefined
  count(where?: Where<R>): number
  /** createdAt may be set by seeders; updatedAt then equals it. */
  insert(v: NewRow<R, D>): R
  /** Atomic compare and set. Throws VersionConflictError when expectedVersion is stale. */
  update(id: string, expectedVersion: number, patch: RowPatch<R>): R
}

export const toSnake = (s: string): string => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
const toCamel = (s: string): string => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
const BASE_KEYS = ['id', 'workspaceId', 'version', 'createdAt', 'updatedAt'] as const

/** Turns driver errors into typed storage errors. Always throws. */
export function translateSqliteError(e: unknown, table: string): never {
  const msg = e instanceof Error ? e.message : String(e)
  if (msg.includes('FOREIGN KEY constraint failed')) throw new ForeignKeyError(table)
  const unique = /UNIQUE constraint failed: (.+)/.exec(msg)
  if (unique) {
    const cols = (unique[1] ?? '').split(',').map((c) => c.trim().split('.').pop() ?? c)
    throw new UniqueConstraintError(table, cols)
  }
  if (msg.includes('CHECK constraint failed') || msg.includes('NOT NULL constraint failed')) {
    throw new CheckConstraintError(table, msg)
  }
  throw e
}

export function createEntityRepo<R extends BaseRow, D extends keyof R = never>(
  db: Db,
  clock: Clock,
  ids: IdGenerator,
  workspaceId: string,
  spec: TableSpec,
): EntityRepo<R, D> {
  const known = new Set<string>([...BASE_KEYS, ...spec.columns])
  const bools = new Set(spec.booleans ?? [])
  const check = (key: string): string => {
    if (!known.has(key)) throw new TypeError(`unknown column ${key} for ${spec.table}`)
    return toSnake(key)
  }
  const toRow = (raw: Record<string, unknown>): R => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(raw)) {
      const key = toCamel(k)
      out[key] = bools.has(key) ? v === 1 : v
    }
    return out as unknown as R
  }
  const bind = (key: string, v: unknown): SqlValue =>
    (bools.has(key) ? (v ? 1 : 0) : v === undefined ? null : v) as SqlValue

  const whereSql = (where: Where<R> = {}): { sql: string; params: SqlValue[] } => {
    const clauses = ['workspace_id = ?']
    const params: SqlValue[] = [workspaceId]
    for (const [k, v] of Object.entries(where)) {
      const col = check(k)
      if (v === null) clauses.push(`${col} IS NULL`)
      else {
        clauses.push(`${col} = ?`)
        params.push(bind(k, v))
      }
    }
    return { sql: clauses.join(' AND '), params }
  }

  const repo: EntityRepo<R, D> = {
    get(id) {
      const r = db.get<Record<string, unknown>>(
        `SELECT * FROM ${spec.table} WHERE id = ? AND workspace_id = ?`,
        id,
        workspaceId,
      )
      return r && toRow(r)
    },
    getOrThrow(id) {
      const r = repo.get(id)
      if (!r) throw new NotFoundError(spec.table, id)
      return r
    },
    list(opts = {}) {
      const w = whereSql(opts.where)
      const order = opts.orderBy ? `${check(opts.orderBy)}, id` : 'id'
      let sql = `SELECT * FROM ${spec.table} WHERE ${w.sql} ORDER BY ${order}`
      const params = [...w.params]
      if (opts.limit !== undefined) {
        sql += ' LIMIT ? OFFSET ?'
        params.push(opts.limit, opts.offset ?? 0)
      }
      return db.all<Record<string, unknown>>(sql, ...params).map(toRow)
    },
    find(where) {
      return repo.list({ where, limit: 1 })[0]
    },
    count(where) {
      const w = whereSql(where)
      return db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${spec.table} WHERE ${w.sql}`, ...w.params)?.n ?? 0
    },
    insert(v) {
      const { id: givenId, createdAt, ...rest } = v as Record<string, unknown> & { id?: string; createdAt?: string }
      const now = createdAt ?? clock.now().toISOString()
      const id = givenId ?? ids.next()
      const cols = ['id', 'workspace_id', 'version', 'created_at', 'updated_at']
      const params: SqlValue[] = [id, workspaceId, 1, now, now]
      for (const c of spec.columns) {
        if (!(c in rest)) continue
        cols.push(toSnake(c))
        params.push(bind(c, rest[c]))
      }
      for (const k of Object.keys(rest)) check(k)
      try {
        db.run(
          `INSERT INTO ${spec.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
          ...params,
        )
      } catch (e) {
        translateSqliteError(e, spec.table)
      }
      return repo.getOrThrow(id)
    },
    update(id, expectedVersion, patch) {
      const sets: string[] = []
      const params: SqlValue[] = []
      for (const [k, v] of Object.entries(patch)) {
        if (!spec.columns.includes(k)) throw new TypeError(`cannot update column ${k} of ${spec.table}`)
        sets.push(`${toSnake(k)} = ?`)
        params.push(bind(k, v))
      }
      sets.push('version = version + 1', 'updated_at = ?')
      params.push(clock.now().toISOString(), id, workspaceId, expectedVersion)
      let changes = 0
      try {
        changes = db.run(
          `UPDATE ${spec.table} SET ${sets.join(', ')} WHERE id = ? AND workspace_id = ? AND version = ?`,
          ...params,
        ).changes
      } catch (e) {
        translateSqliteError(e, spec.table)
      }
      if (changes === 0) {
        const current = repo.get(id)
        if (!current) throw new NotFoundError(spec.table, id)
        throw new VersionConflictError(spec.table, id, expectedVersion, current.version)
      }
      return repo.getOrThrow(id)
    },
  }
  return repo
}
