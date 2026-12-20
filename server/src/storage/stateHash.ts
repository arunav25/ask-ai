import { createHash } from 'node:crypto'
import type { Db } from './db.js'

/** Bump when the dump format changes. */
export const DUMP_FORMAT = 'v1'

function tableNames(db: Db): string[] {
  return db
    .all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name",
    )
    .map((r) => r.name)
}

/** Every table, rows ordered by primary key. Migration timestamps are left out. */
export function dumpLogicalState(db: Db, opts: { exclude?: (table: string) => boolean } = {}): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {
    migrations: db.all('SELECT version, name FROM schema_migrations ORDER BY version'),
  }
  for (const t of tableNames(db)) {
    if (opts.exclude?.(t)) continue
    const info = db.all<{ name: string; pk: number }>(`PRAGMA table_info(${t})`)
    const pk = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name)
    const order = (pk.length ? pk : info.map((c) => c.name)).join(', ')
    out[t] = db.all(`SELECT * FROM ${t} ORDER BY ${order}`)
  }
  return out
}

/** Sorted keys, no whitespace. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

const sha = (s: string): string => createHash('sha256').update(`${DUMP_FORMAT}\n${s}`).digest('hex')

/** `exclude` leaves tables out, for tests that check only business data. */
export function stateHash(db: Db, opts: { exclude?: (table: string) => boolean } = {}): string {
  return sha(canonicalJson(dumpLogicalState(db, opts)))
}

/** Per table hashes. A failing hash test prints these, never row content. */
export function tableHashes(db: Db): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [t, rows] of Object.entries(dumpLogicalState(db))) out[t] = sha(canonicalJson(rows))
  return out
}
