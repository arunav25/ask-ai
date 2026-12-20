import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { compareCatalog, runCatalogCheck } from '../src/registry/catalogCheck.js'
import { defineAction, defineModule, type ModuleDescriptor } from '../src/registry/index.js'
import { parseTodoCatalog, readTodoCatalog } from '../src/registry/todoCatalog.js'

const todo = readTodoCatalog()
const act = (id: string, name = 'x') =>
  defineAction({ id, moduleId: id.split('.')[0]!, name, description: 'd', input: z.object({}), output: z.object({}), effects: ['read'], execute: async () => ({}) })
const modOf = (...ids: string[]): ModuleDescriptor[] => {
  const byMod = new Map<string, string[]>()
  for (const id of ids) byMod.set(id.split('.')[0]!, [...(byMod.get(id.split('.')[0]!) ?? []), id])
  return [...byMod].map(([m, a]) => defineModule({ id: m, name: m, description: 'd', actions: a.map((id) => act(id, todo.byId.get(id)?.name)) }))
}

describe('TODO.md parser', () => {
  it('yields exactly 500 IDs across 50 modules, 10 each', () => {
    expect(todo.actions).toHaveLength(500)
    expect(todo.modules).toHaveLength(50)
    expect(new Set(todo.actions.map((a) => a.id)).size).toBe(500)
    for (const m of todo.modules) expect(m.actions).toHaveLength(10)
    expect(todo.byId.get('M01.A01')?.name).toBe('Create contact')
  })
  it('rejects malformed catalogs', () => {
    const md = '## Action catalog\n### M01 · A\n- [ ] M01.A01 One\n- [ ] M01.A01 Dup\n- [ ] M02.A02 Wrong\n'
    expect(() => parseTodoCatalog(md, { expectedModules: 1, actionsPerModule: 1 })).toThrow(/duplicate action M01.A01[\s\S]*under module M01/)
    expect(() => parseTodoCatalog('nothing')).toThrow(/no "## Action catalog"/)
  })
})

describe('compareCatalog', () => {
  it('reports counts per module and tolerates missing IDs in partial mode', () => {
    const r = compareCatalog(todo, modOf('M01.A01', 'M01.A02'), 'partial')
    expect(r.ok).toBe(true)
    expect(r.modules[0]).toMatchObject({ id: 'M01', expected: 10, implemented: 2 })
    expect(r.totals).toMatchObject({ expected: 500, implemented: 2, missing: 498 })
  })
  it('fails strict mode on missing IDs', () => {
    expect(compareCatalog(todo, modOf('M01.A01'), 'strict').ok).toBe(false)
  })
  it('passes strict mode for a complete catalog', () => {
    const r = compareCatalog(todo, modOf(...todo.actions.map((a) => a.id)), 'strict')
    expect(r.errors).toEqual([])
    expect(r.ok).toBe(true)
  })
  it('fails on extra IDs in both modes', () => {
    for (const mode of ['partial', 'strict'] as const) {
      const r = compareCatalog(todo, modOf('M99.A01'), mode)
      expect(r.ok).toBe(false)
      expect(r.extra).toEqual(['M99.A01'])
    }
  })
  it('fails on duplicate IDs across modules', () => {
    const r = compareCatalog(todo, [...modOf('M01.A01'), defineModule({ id: 'M01', name: 'dup', description: 'd', actions: [act('M01.A01')] })], 'partial')
    expect(r.ok).toBe(false)
    expect(r.duplicates).toEqual(['M01.A01'])
  })
})

describe('runCatalogCheck', () => {
  const run = async (args: string[], descriptors: ModuleDescriptor[] = []) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCatalogCheck(args, { out: (s) => out.push(s), err: (s) => err.push(s), loadDescriptors: async () => descriptors })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  it('exit codes and output', async () => {
    const partial = await run([])
    expect(partial.code).toBe(0)
    expect(partial.out).toContain('M01 Contacts')
    expect(partial.out).toContain('0/500 implemented')
    expect((await run(['--strict'])).code).toBe(1)
    expect((await run(['--bogus'])).code).toBe(2)
    expect((await run([], modOf('M99.A01'))).code).toBe(1)
    expect(JSON.parse((await run(['--json'])).out).totals.expected).toBe(500)
  })
  const cli = join(import.meta.dirname, '../dist/cli/catalogCheck.js')
  it.skipIf(!existsSync(cli))('built CLI passes in partial mode and passes in strict mode once the catalog is complete', () => {
    expect(spawnSync('node', [cli], { encoding: 'utf8' }).status).toBe(0)
    // Strict mode passes once every ID in TODO.md is registered (M20-M24 were the last modules).
    expect(spawnSync('node', [cli, '--strict'], { encoding: 'utf8' }).status).toBe(0)
  })
})
