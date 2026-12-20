import { pino } from 'pino'
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import {
  type DispatchFailure, type DispatchResult, type ExecutionContext, type Registry, createDispatcher, createExecutionContext, loadRegistry,
} from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import type { Db } from '../../src/storage/db.js'
import { SEED_CLOCK_ISO } from '../../src/storage/seed.js'
import { cleanup, seededDb } from '../helpers.js'

const quiet = { info() {}, warn() {}, error() {} }

export interface Harness {
  db: Db
  ctx: ExecutionContext
  registry: Registry
  run(id: string, input: unknown, ctx?: ExecutionContext): Promise<DispatchResult>
  ok<T = Record<string, any>>(id: string, input: unknown): Promise<T> // eslint-disable-line @typescript-eslint/no-explicit-any
  fail(id: string, input: unknown): Promise<DispatchFailure>
  /** Row counts of every table, to prove an action changed (or did not change) state. */
  counts(): Record<string, number>
  /** A second workspace with the same seeded ids absent: used for scoping tests. */
  otherWorkspace(): ExecutionContext
}

let registryPromise: Promise<Registry> | undefined

/** Fresh seeded database per test. Dispatches through the real registry and dispatcher. */
export function useHarness(): Harness {
  const h = {} as Harness
  let dir = ''
  beforeAll(async () => {
    registryPromise ??= loadRegistry()
    h.registry = await registryPromise
  })
  beforeEach(() => {
    const s = seededDb()
    dir = s.dir
    h.db = s.db
    h.ctx = createExecutionContext({ storage: s.db, clock: fixedClock(SEED_CLOCK_ISO), requestId: 'test' })
    const dispatcher = createDispatcher({ registry: h.registry, log: quiet })
    h.run = (id, input, ctx = h.ctx) => dispatcher.dispatch(id, input, ctx)
    h.ok = async (id, input) => {
      const r = await h.run(id, input)
      if (!r.ok) throw new Error(`${id} failed: ${JSON.stringify(r.error)}`)
      return r.output as never
    }
    h.fail = async (id, input) => {
      const r = await h.run(id, input)
      if (r.ok) throw new Error(`${id} unexpectedly succeeded: ${JSON.stringify(r.output)}`)
      return r.error
    }
    h.counts = () =>
      Object.fromEntries(
        h.db
          .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .map((t) => [t.name, h.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t.name}`)?.n ?? 0]),
      )
    h.otherWorkspace = () => {
      h.db.run("INSERT OR IGNORE INTO workspace_settings (id, timezone, week_start, reminder_template_id, version, created_at, updated_at) VALUES ('other', 'UTC', 'monday', NULL, 1, ?, ?)", SEED_CLOCK_ISO, SEED_CLOCK_ISO)
      return createExecutionContext({ storage: h.db, clock: fixedClock(SEED_CLOCK_ISO), requestId: 'other', workspace: { id: 'other', timezone: 'UTC' } })
    }
  })
  afterEach(() => {
    h.db.close()
    cleanup(dir)
  })
  return h
}

/** Records which actions have a smoke test and an invalid-input test in this file. */
export function coverage(moduleId: string, h: Harness) {
  const smoke = new Set<string>()
  const invalid = new Set<string>()
  return {
    smoke(id: string, title: string, fn: () => Promise<void>) {
      smoke.add(id)
      it(`${id} smoke: ${title}`, fn)
    },
    /** The action rejects `input` with an input_invalid error that names `path`. */
    invalid(id: string, title: string, input: unknown, path: string) {
      invalid.add(id)
      it(`${id} invalid input: ${title}`, async () => {
        const before = h.counts()
        const e = await h.fail(id, input)
        expect(e.code).toBe('input_invalid')
        expect(e.issues?.map((i) => i.path)).toContain(path)
        expect(h.counts()).toEqual(before)
      })
    },
    complete() {
      it(`${moduleId} every action has a smoke test and an invalid-input test`, () => {
        const ids = Array.from({ length: 10 }, (_, n) => `${moduleId}.A${String(n + 1).padStart(2, '0')}`)
        expect(ids.filter((x) => !smoke.has(x))).toEqual([])
        expect(ids.filter((x) => !invalid.has(x))).toEqual([])
        expect(ids.filter((x) => !h.registry.has(x))).toEqual([])
      })
    },
  }
}

export const reason = (e: DispatchFailure): string | undefined => (e.code === 'handler_error' ? e.reason : e.code)

// ---- Plain per-test harness used by the M35-M39 specs ----

export const NOW = '2026-01-05T09:00:00.000Z'
const registry = await loadRegistry()

export interface PlainHarness {
  db: Db
  call(id: string, input: unknown): Promise<DispatchResult>
  ok<T = Record<string, any>>(id: string, input: unknown): Promise<T> // eslint-disable-line @typescript-eslint/no-explicit-any
  fail(id: string, input: unknown): Promise<{ code: string; reason?: string; issues?: Array<{ path: string }>; message: string }>
  row<T = Record<string, any>>(sql: string, ...p: Array<string | number>): T | undefined // eslint-disable-line @typescript-eslint/no-explicit-any
}

const invalidSeen = new Set<string>()

/** Registers a last test that fails when an action of the module never saw an input_invalid failure in this file. */
export function guardInvalidCoverage(moduleId: string): void {
  it(`${moduleId} every action has an input_invalid test`, () => {
    const ids = Array.from({ length: 10 }, (_, n) => `${moduleId}.A${String(n + 1).padStart(2, '0')}`)
    expect(ids.filter((x) => !invalidSeen.has(x))).toEqual([])
  })
}

export function plainHarness(workspaceId = 'default'): PlainHarness {
  const { db } = seededDb()
  const dispatcher = createDispatcher({ registry, log: pino({ level: 'silent' }) })
  const ctx = createExecutionContext({
    storage: db,
    clock: fixedClock(NOW),
    requestId: 'req-test',
    actor: { id: 'u-rep-ana', role: 'rep', kind: 'user' },
    workspace: { id: workspaceId, timezone: 'America/New_York' },
  })
  const call = (id: string, input: unknown) => dispatcher.dispatch(id, input, ctx)
  return {
    db,
    call,
    async ok(id, input) {
      const r = await call(id, input)
      if (!r.ok) throw new Error(`${id} failed: ${JSON.stringify(r.error)}`)
      return r.output as never
    },
    async fail(id, input) {
      const r = await call(id, input)
      expect(r.ok, `${id} should fail`).toBe(false)
      if (r.ok) throw new Error('unreachable')
      if (r.error.code === 'input_invalid') invalidSeen.add(id)
      return r.error
    },
    row: (sql, ...p) => db.get(sql, ...p) as never,
  }
}

export function effectsOf(id: string): readonly string[] {
  return registry.get(id)?.summary.effects ?? []
}
