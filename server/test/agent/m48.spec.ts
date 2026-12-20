import { describe, expect, it } from 'vitest'
import { createDispatcher, createExecutionContext } from '../../src/registry/index.js'
import { fixedClock } from '../../src/runtime.js'
import { seededDb, sharedRegistry } from '../helpers.js'

describe('M48 users slice', () => {
  it('lists active users by name and reads a profile', async () => {
    const { db } = seededDb()
    const registry = await sharedRegistry()
    const d = createDispatcher({ registry, log: { info() {}, warn() {}, error() {} } as never })
    const ctx = (n: string) => createExecutionContext({ storage: db, clock: fixedClock('2026-01-05T09:00:00.000Z'), requestId: n })
    const ana = await d.dispatch('M48.A03', { query: 'Ana' }, ctx('a'))
    expect(ana.ok && ana.output).toMatchObject({ total: 1, items: [{ id: 'u-rep-ana', name: 'Ana Reyes', active: true }] })
    const dev = await d.dispatch('M48.A03', { query: 'Dev' }, ctx('b'))
    expect(dev.ok && (dev.output as { total: number }).total).toBe(0)
    const all = await d.dispatch('M48.A03', { query: 'Dev', activeOnly: false }, ctx('c'))
    expect(all.ok && (all.output as { total: number }).total).toBe(1)
    const one = await d.dispatch('M48.A02', { id: 'u-rep-ana' }, ctx('d'))
    expect(one.ok && one.output).toMatchObject({ name: 'Ana Reyes' })
    const missing = await d.dispatch('M48.A02', { id: 'nope' }, ctx('e'))
    expect(missing.ok).toBe(false)
  })
})
