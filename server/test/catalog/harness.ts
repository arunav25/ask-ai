import { expect } from 'vitest'
import { pino } from 'pino'
import { createDispatcher, createExecutionContext, loadRegistry, type DispatchResult } from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import type { Db } from '../../src/storage/db.js'
import { seededDb } from '../helpers.js'

export const NOW = '2026-01-05T09:00:00.000Z'
const registry = await loadRegistry()

export interface Harness {
  db: Db
  call(id: string, input: unknown): Promise<DispatchResult>
  ok<T = Record<string, any>>(id: string, input: unknown): Promise<T> // eslint-disable-line @typescript-eslint/no-explicit-any
  fail(id: string, input: unknown): Promise<{ code: string; reason?: string; issues?: Array<{ path: string }>; message: string }>
  row<T = Record<string, any>>(sql: string, ...p: Array<string | number>): T | undefined // eslint-disable-line @typescript-eslint/no-explicit-any
}

export function harness(workspaceId = 'default'): Harness {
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
      return r.error
    },
    row: (sql, ...p) => db.get(sql, ...p) as never,
  }
}

export function effectsOf(id: string): readonly string[] {
  return registry.get(id)?.summary.effects ?? []
}
