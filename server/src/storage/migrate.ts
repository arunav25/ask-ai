import { readdirSync } from 'node:fs'
import type { Clock } from '../runtime.js'
import { systemClock } from '../runtime.js'
import type { Db } from './db.js'

/**
 * What a migration file default-exports. Files 001-021 also carry the `version` and `name` they
 * were recorded under; newer files are identified by their file name alone.
 */
export interface MigrationDefinition {
  up(db: Db): void
  version?: number
  name?: string
}

export interface Migration extends MigrationDefinition {
  /** File name without extension; migrations run in this order. */
  id: string
  /** The name recorded in schema_migrations. */
  name: string
}

/**
 * Legacy files are `NNN_slug`; new ones are `YYYYMMDDHHMM_task_slug` (UTC), for example
 * `202612201230_t15_journeys.ts`. Each new migration is its own file and nothing lists it, so
 * tasks that add migrations in parallel do not conflict.
 */
const MIGRATION_FILE = /^(\d{3}|\d{12})_[a-z0-9_]+\.(ts|js)$/

async function loadMigrations(): Promise<Migration[]> {
  const dir = new URL('./migrations/', import.meta.url)
  const files = readdirSync(dir).filter((f) => MIGRATION_FILE.test(f)).sort()
  const byId = new Map<string, Migration>()
  for (const file of files) {
    const id = file.replace(/\.(ts|js)$/, '')
    if (byId.has(id)) continue
    const mod = (await import(new URL(file, dir).href)) as { default?: MigrationDefinition }
    const def = mod.default
    if (!def || typeof def.up !== 'function') throw new Error(`migration ${file} must default-export { up(db) }`)
    byId.set(id, { ...def, id, name: def.name ?? id })
  }
  return [...byId.values()]
}

/** Every migration in server/src/storage/migrations, ordered by file name. */
export const MIGRATIONS: Migration[] = await loadMigrations()

/** Forward-only. Each migration runs in its own transaction. Refuses a database from a newer build. */
export function runMigrations(
  db: Db,
  migrations: Migration[] = MIGRATIONS,
  clock: Clock = systemClock,
): { applied: string[] } {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
  )
  const done = new Set(db.all<{ name: string }>('SELECT name FROM schema_migrations').map((r) => r.name))
  const known = new Set(migrations.map((m) => m.name))
  const unknown = [...done].filter((n) => !known.has(n))
  if (unknown.length) {
    throw new Error(
      `database has migrations this build does not know (${unknown.join(', ')}): it is newer than this build supports; refusing to start (downgrade)`,
    )
  }
  const applied: string[] = []
  for (const m of [...migrations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (done.has(m.name)) continue
    db.transaction(() => {
      m.up(db)
      // version is the order applied: legacy migrations keep theirs, newer ones get the next rowid.
      db.run(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        m.version ?? null,
        m.name,
        clock.now().toISOString(),
      )
    })
    applied.push(m.id)
  }
  return { applied }
}
