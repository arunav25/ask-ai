import { pino } from 'pino'
import { expect } from 'vitest'
import { createDispatcher, createExecutionContext, loadRegistry } from '../../src/registry/index.js'
import { fixedClock, sequentialIds } from '../../src/runtime.js'
import { type Db, openDb } from '../../src/storage/db.js'
import { createRepos } from '../../src/storage/repos/index.js'
import { SEED_CLOCK_ISO, seedDataDir } from '../../src/storage/seed.js'
import { stateHash } from '../../src/storage/stateHash.js'
import { tempDir } from '../helpers.js'

export const registry = await loadRegistry()
export const SEED = new Date(SEED_CLOCK_ISO)
/** ISO instant `days` days from the seed clock. */
export const rel = (days: number, ms = 0): string => new Date(SEED.getTime() + days * 86_400_000 + ms).toISOString()

export interface Harness {
  db: Db
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ok<T = Record<string, any>>(id: string, input?: unknown, workspace?: string): Promise<T>
  fail(id: string, input?: unknown, workspace?: string): Promise<{ code: string; reason?: string; paths: string[]; details?: unknown }>
  /** Expects a handler_error with this reason. */
  reason(id: string, input: unknown, reason: string): Promise<void>
  /** Expects input_invalid with an issue at this path. */
  invalid(id: string, input: unknown, path: string): Promise<void>
  repos(workspace?: string): ReturnType<typeof createRepos>
  hash(): string
}

/** A fresh seeded temp database and a dispatcher over the real catalog, with a fixed clock. */
export function harness(): Harness {
  const dir = tempDir()
  seedDataDir(dir)
  const db = openDb(dir)
  const dispatcher = createDispatcher({ registry, log: pino({ level: 'silent' }) })
  const ctx = (workspace = 'default') =>
    createExecutionContext({ storage: db, clock: fixedClock(SEED_CLOCK_ISO), requestId: 'test', workspace: { id: workspace, timezone: 'UTC' } })
  const run = (id: string, input: unknown, ws?: string) => dispatcher.dispatch(id, input ?? {}, ctx(ws))
  const h: Harness = {
    db,
    async ok(id, input, ws) {
      const res = await run(id, input, ws)
      if (!res.ok) throw new Error(`${id} failed: ${JSON.stringify(res.error)}`)
      return res.output as never
    },
    async fail(id, input, ws) {
      const res = await run(id, input, ws)
      if (res.ok) throw new Error(`${id} unexpectedly succeeded`)
      return { code: res.error.code, reason: res.error.reason, paths: (res.error.issues ?? []).map((i) => i.path), details: undefined }
    },
    async reason(id, input, reason) {
      const f = await h.fail(id, input)
      expect({ code: f.code, reason: f.reason }).toEqual({ code: 'handler_error', reason })
    },
    async invalid(id, input, path) {
      const f = await h.fail(id, input)
      expect(f.code).toBe('input_invalid')
      expect(f.paths).toContain(path)
    },
    repos: (ws = 'default') => createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('t'), ws),
    hash: () => stateHash(db),
  }
  return h
}
