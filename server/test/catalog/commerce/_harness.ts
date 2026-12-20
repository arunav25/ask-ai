import { pino } from 'pino'
import { expect } from 'vitest'
import { createDispatcher, createExecutionContext, loadRegistry, type DispatchFailure, type DispatchResult } from '../../../src/registry/index.js'
import { fixedClock, sequentialIds, uuidGenerator } from '../../../src/runtime.js'
import { SEED_CLOCK_ISO, SEED_TIMEZONE } from '../../../src/storage/fixtures/index.js'
import { createRepos } from '../../../src/storage/repos/index.js'
import { stateHash } from '../../../src/storage/stateHash.js'
import { seededDb } from '../../helpers.js'

export interface Harness {
  /** Dispatches and expects success. Returns the parsed output. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ok<T = Record<string, any>>(id: string, input: unknown): Promise<T>
  /** Dispatches and expects a failure. */
  err(id: string, input: unknown): Promise<DispatchFailure>
  /** Expects input_invalid with an issue at the given path, and no state change. */
  invalid(id: string, input: unknown, path: string): Promise<void>
  /** Expects a handler_error with the reason. */
  reason(id: string, input: unknown, reason: string): Promise<DispatchFailure>
  r: ReturnType<typeof createRepos>
  db: ReturnType<typeof seededDb>['db']
  hash(): string
  ctxAt(iso: string, workspaceId?: string): ReturnType<typeof createExecutionContext>
  /** Dispatch inside another workspace (created on demand). */
  asWorkspace(workspaceId: string, id: string, input: unknown): Promise<DispatchResult>
  at(iso: string): void
}

const registry = await loadRegistry()

/** Seeded temp DB, real registry and dispatcher, frozen clock at the seed instant. */
export function commerceHarness(): Harness {
  const { db } = seededDb()
  let clock = fixedClock(SEED_CLOCK_ISO)
  const log = pino({ level: 'silent' })
  const dispatcher = createDispatcher({ registry, log })
  const ctx = () => createExecutionContext({ storage: db, clock, requestId: 'req-test', workspace: { id: 'default', timezone: SEED_TIMEZONE } })
  const dispatch = (id: string, input: unknown) => dispatcher.dispatch(id, input, ctx())
  const h: Harness = {
    asWorkspace(workspaceId, id, input) {
      db.run("INSERT OR IGNORE INTO workspace_settings (id, timezone, week_start, reminder_template_id, version, created_at, updated_at) VALUES (?, 'UTC', 'monday', NULL, 1, ?, ?)", workspaceId, SEED_CLOCK_ISO, SEED_CLOCK_ISO)
      return dispatcher.dispatch(id, input, createExecutionContext({ storage: db, clock, requestId: 'req-ws', workspace: { id: workspaceId, timezone: 'UTC' } }))
    },
    async ok(id, input) {
      const res = await dispatch(id, input)
      if (!res.ok) throw new Error(`${id} failed: ${JSON.stringify(res.error)}`)
      return res.output as never
    },
    async err(id, input) {
      const res = await dispatch(id, input)
      if (res.ok) throw new Error(`${id} unexpectedly succeeded`)
      return res.error
    },
    async invalid(id, input, path) {
      const before = stateHash(db)
      const e = await h.err(id, input)
      expect(e.code).toBe('input_invalid')
      expect(e.issues?.map((x) => x.path)).toContain(path)
      expect(stateHash(db)).toBe(before)
    },
    async reason(id, input, reason) {
      const before = stateHash(db)
      const e = await h.err(id, input)
      expect(e.code, JSON.stringify(e)).toBe('handler_error')
      expect(e.reason).toBe(reason)
      expect(stateHash(db)).toBe(before)
      return e
    },
    r: createRepos(db, clock, uuidGenerator),
    db,
    hash: () => stateHash(db),
    ctxAt: (iso, workspaceId = 'default') => createExecutionContext({ storage: db, clock: fixedClock(iso), requestId: 'req-x', workspace: { id: workspaceId, timezone: SEED_TIMEZONE } }),
    at(iso) {
      clock = fixedClock(iso)
    },
  }
  return h
}

export { sequentialIds }
