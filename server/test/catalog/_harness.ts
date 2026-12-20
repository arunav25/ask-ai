import { pino } from 'pino'
import { expect } from 'vitest'
import { createDispatcher, createExecutionContext, loadRegistry } from '../../src/registry/index.js'
import type { DispatchFailure, Dispatcher } from '../../src/registry/dispatcher.js'
import type { ExecutionContext } from '../../src/registry/types.js'
import { fixedClock } from '../../src/runtime.js'
import { type Db, openDb } from '../../src/storage/db.js'
import { SEED_CLOCK_ISO, SEED_TIMEZONE } from '../../src/storage/fixtures/index.js'
import { seedDataDir } from '../../src/storage/seed.js'
import { createRepos, type Repos } from '../../src/storage/repos/index.js'
import { sequentialIds } from '../../src/runtime.js'
import { tempDir } from '../helpers.js'

export interface Harness {
  db: Db
  dispatcher: Dispatcher
  /** Fresh execution context. Each call gets a new request id, so generated ids never collide. */
  ctx(over?: { workspaceId?: string }): ExecutionContext
  /** Repos for independent reads, bound to a workspace. */
  repos(workspaceId?: string): Repos
  /** Dispatches and expects success. Returns the typed output. */
  ok<T = Record<string, any>>(id: string, input: unknown, ctx?: ExecutionContext): Promise<T> // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Dispatches and expects a failure. */
  fail(id: string, input: unknown, ctx?: ExecutionContext): Promise<DispatchFailure>
  /** Expects input_invalid with an issue at `path`. */
  invalid(id: string, input: unknown, path: string): Promise<void>
  /** Expects a handler_error with a typed reason. */
  reason(id: string, input: unknown, reason: string, ctx?: ExecutionContext): Promise<DispatchFailure>
  /** Creates a second workspace and returns a context for it. */
  otherWorkspace(): ExecutionContext
  close(): void
}

const registryPromise = loadRegistry()

/** A freshly seeded temp database, the real registry and the real dispatcher. No network, no model. */
export async function catalogHarness(): Promise<Harness> {
  const dir = tempDir()
  seedDataDir(dir)
  const db = openDb(dir)
  const registry = await registryPromise
  const dispatcher = createDispatcher({ registry, log: pino({ level: 'silent' }) })
  let n = 0
  const ctx = (over: { workspaceId?: string } = {}): ExecutionContext =>
    createExecutionContext({
      storage: db,
      clock: fixedClock(SEED_CLOCK_ISO),
      requestId: `req-${++n}`,
      actor: { id: 'u-mgr-fay', role: 'manager', kind: 'user' },
      workspace: { id: over.workspaceId ?? 'default', timezone: SEED_TIMEZONE },
    })
  const h: Harness = {
    db,
    dispatcher,
    ctx,
    repos: (ws = 'default') => createRepos(db, fixedClock(SEED_CLOCK_ISO), sequentialIds('h'), ws),
    async ok(id, input, c = ctx()) {
      const r = await dispatcher.dispatch(id, input, c)
      if (!r.ok) throw new Error(`${id} failed: ${JSON.stringify(r.error)}`)
      return r.output as never
    },
    async fail(id, input, c = ctx()) {
      const r = await dispatcher.dispatch(id, input, c)
      if (r.ok) throw new Error(`${id} unexpectedly succeeded`)
      return r.error
    },
    async invalid(id, input, path) {
      const e = await h.fail(id, input)
      expect(e.code).toBe('input_invalid')
      expect(e.issues?.map((i) => i.path)).toContain(path)
    },
    async reason(id, input, reason, c) {
      const e = await h.fail(id, input, c)
      expect(e.code).toBe('handler_error')
      expect(e.reason).toBe(reason)
      return e
    },
    otherWorkspace() {
      const now = SEED_CLOCK_ISO
      db.run("INSERT OR IGNORE INTO workspace_settings (id, timezone, week_start, version, created_at, updated_at) VALUES ('ws-other', 'UTC', 'monday', 1, ?, ?)", now, now)
      return ctx({ workspaceId: 'ws-other' })
    },
    close: () => db.close(),
  }
  return h
}
