import type { SqlValue } from '../../storage/db.js'
import type { Scope } from './scope.js'

export interface PageInput {
  limit: number
  offset: number
}
export interface Page<T> {
  items: T[]
  total: number
  limit: number
  offset: number
  nextOffset: number | null
}

/** Escapes LIKE wildcards so user text matches literally. Use with `ESCAPE '\'`. */
export const likeContains = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`

/**
 * Runs a paged query. `from` and `order` are fixed SQL written in code, never caller text.
 * `where` must already include the workspace filter. Order must end in a unique key.
 */
export function paginate<T>(
  s: Scope,
  q: { select: string; from: string; where: string; params: SqlValue[]; order: string; map: (r: Record<string, unknown>) => T },
  p: PageInput,
): Page<T> {
  const total = s.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${q.from} WHERE ${q.where}`, ...q.params)?.n ?? 0
  const rows = s.db.all<Record<string, unknown>>(
    `SELECT ${q.select} FROM ${q.from} WHERE ${q.where} ORDER BY ${q.order} LIMIT ? OFFSET ?`,
    ...q.params,
    p.limit,
    p.offset,
  )
  const next = p.offset + rows.length
  return { items: rows.map(q.map), total, limit: p.limit, offset: p.offset, nextOffset: next < total ? next : null }
}
