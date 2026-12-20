import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

export type SqlValue = string | number | bigint | null

export interface Db {
  exec(sql: string): void
  run(sql: string, ...params: SqlValue[]): { changes: number }
  get<T>(sql: string, ...params: SqlValue[]): T | undefined
  all<T>(sql: string, ...params: SqlValue[]): T[]
  transaction<T>(fn: () => T): T
  close(): void
}

/** The only module that imports node:sqlite, so a driver swap touches one file. */
export function openDb(dataDir: string): Db {
  const raw = new DatabaseSync(join(dataDir, 'askai.db'))
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;')
  let depth = 0
  return {
    exec: (sql) => raw.exec(sql),
    run: (sql, ...p) => ({ changes: Number(raw.prepare(sql).run(...p).changes) }),
    get: <T>(sql: string, ...p: SqlValue[]) => raw.prepare(sql).get(...p) as T | undefined,
    all: <T>(sql: string, ...p: SqlValue[]) => raw.prepare(sql).all(...p) as T[],
    transaction<T>(fn: () => T): T {
      if (depth > 0) return fn()
      raw.exec('BEGIN IMMEDIATE')
      depth++
      try {
        const out = fn()
        raw.exec('COMMIT')
        return out
      } catch (e) {
        raw.exec('ROLLBACK')
        throw e
      } finally {
        depth--
      }
    },
    close: () => raw.close(),
  }
}
