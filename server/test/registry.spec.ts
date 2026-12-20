import { pino } from 'pino'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { fixedClock } from '../src/runtime.js'
import { createDispatcher, createExecutionContext, createRegistry, defineModule, failureToAppError, loadRegistry, RegistryError, type Action } from '../src/registry/index.js'
import type { Db } from '../src/storage/db.js'
import { DEFAULT_CATALOG_DIR, loadDescriptors } from '../src/registry/loader.js'
import { readTodoCatalog } from '../src/registry/todoCatalog.js'

const base = (over: Record<string, unknown> = {}) =>
  ({
    id: 'M05.A01',
    moduleId: 'M05',
    name: 'Thing',
    description: 'Does a thing.',
    input: z.object({ n: z.number() }),
    output: z.object({ n: z.number() }),
    effects: ['read'],
    execute: async (i: { n: number }) => i,
    ...over,
  }) as unknown as Action
const mod = (actions: Action[], id = 'M05') => defineModule({ id, name: 'Five', description: 'd', actions })

describe('registry load', () => {
  it('loads a valid module and exports compact and full forms', () => {
    const r = createRegistry([mod([base()])])
    expect(r.size()).toEqual({ modules: 1, actions: 1 })
    expect(Object.keys(r.list()[0]!)).not.toContain('inputSchema')
    const d = r.describe(['M05.A01', 'M05.A09'])
    expect(d.unknown).toEqual(['M05.A09'])
    expect(d.found[0]!.inputSchema).toMatchObject({ type: 'object' })
    expect(d.found[0]!.inputSchema).not.toHaveProperty('$schema')
  })
  it('rejects duplicate ids', () => {
    expect(() => createRegistry([mod([base(), base()])])).toThrow(/duplicate action id M05.A01/)
  })
  it('rejects a prefix that does not match the module', () => {
    expect(() => createRegistry([mod([base({ id: 'M06.A01', moduleId: 'M06' })])])).toThrow(/prefix/)
  })
  it('rejects a bad schema', () => {
    expect(() => createRegistry([mod([base({ output: z.object({ d: z.date() }) })])])).toThrow(/bad schema/)
    expect(() => createRegistry([mod([base({ input: 'nope' })])])).toThrow(/bad schema/)
  })
  it('rejects a missing handler and bad effects, listing every problem', () => {
    try {
      createRegistry([mod([base({ execute: undefined }), base({ id: 'M05.A02', effects: ['nuke'] })])])
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(RegistryError)
      expect((e as RegistryError).problems).toHaveLength(2)
      expect((e as Error).message).toMatch(/missing handler/)
      expect((e as Error).message).toMatch(/invalid effects value: nuke/)
    }
  })
  it('keeps the registry unchanged when registerModule fails', () => {
    const r = createRegistry([mod([base()])])
    const v = r.version
    expect(() => r.registerModule(mod([base({ id: 'M06.A01', moduleId: 'M06' }), base({ id: 'M06.A02', moduleId: 'M06', execute: 1 })], 'M06'))).toThrow()
    expect(r.size().actions).toBe(1)
    expect(r.version).toBe(v)
  })
  it('loads the shipped catalog with only IDs that TODO.md lists', async () => {
    const todo = readTodoCatalog()
    const registry = await loadRegistry()
    expect(registry.list().filter((a) => !todo.byId.has(a.id))).toEqual([])
    const descriptors = await loadDescriptors({ dir: DEFAULT_CATALOG_DIR })
    expect(descriptors.flatMap((m) => m.actions)).toHaveLength(registry.size().actions)
  })
  it('fails on a missing explicit dir', async () => {
    await expect(loadDescriptors({ dir: new URL('./nope/', import.meta.url) })).rejects.toThrow(/does not exist/)
  })
})

describe('dispatch', () => {
  const setup = (over: Record<string, unknown> = {}, permissions?: Parameters<typeof createDispatcher>[0]['permissions']) => {
    const execute = vi.fn(async (i: { n: number }) => i)
    const registry = createRegistry([mod([base({ execute, ...over })])])
    const lines: string[] = []
    const log = pino({ level: 'info' }, { write: (s: string) => void lines.push(s) })
    const d = createDispatcher({ registry, log, permissions })
    const ctx = createExecutionContext({ storage: {} as Db, clock: fixedClock('2026-01-01T00:00:00Z'), requestId: 'r1' })
    return { d, ctx, execute, lines }
  }
  it('runs a valid call', async () => {
    const { d, ctx } = setup()
    const r = await d.dispatch('M05.A01', { n: 1 }, ctx)
    expect(r).toMatchObject({ ok: true, output: { n: 1 }, meta: { actionId: 'M05.A01', startedAt: '2026-01-01T00:00:00.000Z' } })
  })
  it('returns a typed error for an unknown id', async () => {
    const { d, ctx } = setup()
    const r = await d.dispatch('M05.A99', {}, ctx)
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown_action' } })
    if (r.ok) throw new Error('expected failure')
    expect(failureToAppError(r.error).status).toBe(404)
  })
  it('rejects invalid input without calling the handler or leaking values', async () => {
    const { d, ctx, execute, lines } = setup()
    const r = await d.dispatch('M05.A01', { n: 'SECRET-VALUE' }, ctx)
    expect(r).toMatchObject({ ok: false, error: { code: 'input_invalid', issues: [{ path: 'n' }] } })
    expect(JSON.stringify(r) + lines.join('')).not.toContain('SECRET-VALUE')
    expect(execute).not.toHaveBeenCalled()
  })
  it('denies via the permission hook, and fails closed when it throws', async () => {
    const denied = setup({}, () => ({ allow: false, reason: 'no' }))
    expect(await denied.d.dispatch('M05.A01', { n: 1 }, denied.ctx)).toMatchObject({ ok: false, error: { code: 'permission_denied' } })
    expect(denied.execute).not.toHaveBeenCalled()
    const thrown = setup({}, () => {
      throw new Error('x')
    })
    expect(await thrown.d.dispatch('M05.A01', { n: 1 }, thrown.ctx)).toMatchObject({ ok: false, error: { code: 'permission_denied' } })
  })
  it('turns an output mismatch into an error, flagging possible commits for writes', async () => {
    const { d, ctx } = setup({ execute: async () => ({ n: 'x' }), effects: ['write'] })
    expect(await d.dispatch('M05.A01', { n: 1 }, ctx)).toMatchObject({ ok: false, error: { code: 'output_invalid', mayHaveCommitted: true } })
  })
  it('wraps thrown errors and sanitizes unknown ones', async () => {
    const { d, ctx } = setup({ execute: async () => { throw new Error('db password=hunter2') } })
    const r = await d.dispatch('M05.A01', { n: 1 }, ctx)
    expect(r).toMatchObject({ ok: false, error: { code: 'handler_error', message: 'The action failed.' } })
    expect(JSON.stringify(r)).not.toContain('hunter2')
  })
})

describe('extension module', () => {
  it('registers from a fixture dir and dispatches with no core edits', async () => {
    const registry = await loadRegistry({ dir: new URL('./fixtures/extension/', import.meta.url), importModule: (u) => import(/* @vite-ignore */ u) })
    expect(registry.has('M99.A01')).toBe(true)
    const d = createDispatcher({ registry, log: pino({ level: 'silent' }) })
    const ctx = createExecutionContext({ storage: {} as Db, clock: fixedClock('2026-01-01T00:00:00Z'), requestId: 'r' })
    expect(await d.dispatch('M99.A01', { text: 'hi' }, ctx)).toMatchObject({ ok: true, output: { text: 'hi' } })
    expect(await d.dispatch('M99.A03', {}, ctx)).toMatchObject({ ok: true, meta: { effects: ['destructive'] } })
    expect(await d.dispatch('M99.A02', { note: 'boom' }, ctx)).toMatchObject({ ok: false, error: { code: 'handler_error', reason: 'note_rejected' } })
  })
})
