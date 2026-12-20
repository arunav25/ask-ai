import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mintGrant } from '../../src/agent/confirmGrant.js'
import { type DispatchResult, type Registry, createDispatcher, createExecutionContext } from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import { type Db, openDb } from '../../src/storage/db.js'
import { SEED_CLOCK_ISO, seedDataDir } from '../../src/storage/seed.js'
import { tableHashes } from '../../src/storage/stateHash.js'
import type { Pools } from './generate.js'

const quiet = { info() {}, warn() {}, error() {} }

export interface Template {
  dir: string
  pools: Pools
  /** Counts and hashes of the untouched seed. Computed once. */
  baseline(): ReturnType<Scope['snapshot']>
  dispose(): void
}

function snapshotOf(db: Db): ReturnType<Scope['snapshot']> {
  const hashes = tableHashes(db)
  const counts: Record<string, number> = {}
  for (const name of Object.keys(hashes)) if (name !== 'migrations') counts[name] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${name}`)?.n ?? 0
  return { counts, hashes }
}

/** Seeds one database, folds the WAL into the main file and keeps the pool of seeded ids. */
export function makeTemplate(): Template {
  const dir = mkdtempSync(join(tmpdir(), 'askai-smoke-'))
  seedDataDir(dir)
  const db = openDb(dir)
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const byTable = new Map<string, string[]>()
  const rows = new Map<string, Array<Record<string, unknown>>>()
  for (const { name } of db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    if (!db.all<{ name: string }>(`PRAGMA table_info(${name})`).some((c) => c.name === 'id')) continue
    const found = db.all<Record<string, unknown>>(`SELECT * FROM ${name} ORDER BY id LIMIT 12`).map((r) => ({ ...r }))
    if (found.length) {
      rows.set(name, found)
      byTable.set(name, found.map((r) => String(r.id)))
    }
  }
  const baseline = snapshotOf(db)
  db.close()
  return {
    dir,
    pools: { byTable, rows },
    baseline: () => baseline,
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  }
}

export interface Scope {
  db: Db
  run(actionId: string, input: unknown, opts?: { grant?: boolean }): Promise<DispatchResult>
  /** Dispatches with a grant and returns the output. Throws with the action ID when it fails. Prerequisite helper. */
  ok<T = Record<string, any>>(actionId: string, input: unknown): Promise<T> // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Row counts and content hashes per table. */
  snapshot(): { counts: Record<string, number>; hashes: Record<string, string> }
  /** Cheap change detector: SQLite's row-change counter for this connection. */
  changes(): number
  close(): void
}

/** A private copy of the seeded database with the real dispatcher (confirmation required, fixed clock). */
export function freshScope(registry: Registry, t: Template): Scope {
  const dir = mkdtempSync(join(tmpdir(), 'askai-smoke-case-'))
  copyFileSync(join(t.dir, 'askai.db'), join(dir, 'askai.db'))
  const db = openDb(dir)
  const dispatcher = createDispatcher({ registry, log: quiet, requireConfirmation: true })
  let n = 0
  // A new request id per dispatch: handlers derive new record ids from it.
  const base = () => ({ storage: db, clock: fixedClock(SEED_CLOCK_ISO), requestId: `smoke-${++n}` })
  return {
    db,
    run: (actionId, input, opts) => dispatcher.dispatch(actionId, input, createExecutionContext({ ...base(), confirmation: opts?.grant ? mintGrant({ confirmationId: 'smoke', actionIds: [actionId] }) : undefined })),
    async ok(actionId, input) {
      const r = await dispatcher.dispatch(actionId, input, createExecutionContext({ ...base(), confirmation: mintGrant({ confirmationId: 'smoke', actionIds: [actionId] }) }))
      if (!r.ok) throw new Error(`prerequisite ${actionId} failed: ${r.error.code}${r.error.reason ? `:${r.error.reason}` : ''}`)
      return r.output as never
    },
    changes: () => Number(db.get<{ n: number }>('SELECT total_changes() AS n')?.n ?? 0),
    snapshot: () => snapshotOf(db),
    close() {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
