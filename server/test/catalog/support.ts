/* eslint-disable @typescript-eslint/no-explicit-any -- test helper returns loosely typed action outputs */
import { pino } from 'pino'
import { expect } from 'vitest'
import { fixedClock } from '../../src/runtime.js'
import {
  type Actor,
  type DispatchFailure,
  type Dispatcher,
  type Registry,
  type Workspace,
  createDispatcher,
  createExecutionContext,
  loadRegistry,
} from '../../src/registry/index.js'
import type { Db } from '../../src/storage/db.js'
import { SEED_CLOCK_ISO } from '../../src/storage/seed.js'
import { seededDb } from '../helpers.js'

export interface Harness {
  db: Db
  registry: Registry
  dispatcher: Dispatcher
  /** Raw dispatch. */
  call(id: string, input: unknown, over?: { actor?: Actor; workspace?: Workspace; requestId?: string; clock?: string }): ReturnType<Dispatcher['dispatch']>
  /** Dispatch and expect success. */
  ok(id: string, input: unknown, over?: Parameters<Harness['call']>[2]): Promise<any>
  /** Dispatch and expect a failure. */
  err(id: string, input: unknown, over?: Parameters<Harness['call']>[2]): Promise<DispatchFailure>
  /** Hand written SQL: an independent read. */
  row<T = any>(sql: string, ...p: (string | number)[]): T | undefined
  rows<T = any>(sql: string, ...p: (string | number)[]): T[]
  count(sql: string, ...p: (string | number)[]): number
  version(table: string, id: string): number
}

let registryCache: Promise<Registry> | undefined

export async function harness(): Promise<Harness> {
  const { db } = seededDb()
  registryCache ??= loadRegistry()
  const registry = await registryCache
  const dispatcher = createDispatcher({ registry, log: pino({ level: 'silent' }) })
  let n = 0
  const call: Harness['call'] = (id, input, over = {}) =>
    dispatcher.dispatch(
      id,
      input,
      createExecutionContext({
        storage: db,
        clock: fixedClock(over.clock ?? SEED_CLOCK_ISO),
        requestId: over.requestId ?? `req-${++n}`,
        actor: over.actor,
        workspace: over.workspace,
      }),
    )
  const h: Harness = {
    db,
    registry,
    dispatcher,
    call,
    async ok(id, input, over) {
      const r = await call(id, input, over)
      if (!r.ok) throw new Error(`${id} failed: ${JSON.stringify(r.error)}`)
      return r.output
    },
    async err(id, input, over) {
      const r = await call(id, input, over)
      expect(r.ok, `${id} should fail`).toBe(false)
      if (r.ok) throw new Error('unreachable')
      return r.error
    },
    row: (sql, ...p) => db.get(sql, ...p),
    rows: (sql, ...p) => db.all(sql, ...p),
    count: (sql, ...p) => db.get<{ n: number }>(sql, ...p)?.n ?? 0,
    version: (table, id) => db.get<{ version: number }>(`SELECT version FROM ${table} WHERE id = ?`, id)?.version ?? 0,
  }
  return h
}

export const asUser = (id: string, role: string): Actor => ({ id, role, kind: 'user' })
export const OTHER_WS: Workspace = { id: 'ws-other', timezone: 'UTC' }

/** Asserts a handler refusal and returns its details. */
export function expectReason(f: DispatchFailure, reason: string): void {
  expect(f.code).toBe('handler_error')
  expect(f.reason).toBe(reason)
}
/** Asserts an input validation failure with a field path. */
export function expectPath(f: DispatchFailure, path: string): void {
  expect(f.code).toBe('input_invalid')
  expect(f.issues?.map((i) => i.path)).toContain(path)
}
