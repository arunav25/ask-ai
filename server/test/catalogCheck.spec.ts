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

describe('strict mode gate', () => {
  const all = todo.actions.map((a) => a.id)
  const strictText = async (descriptors: ModuleDescriptor[]) => {
    const out: string[] = []
    const code = await runCatalogCheck(['--strict'], { out: (s) => out.push(s), err: () => {}, loadDescriptors: async () => descriptors })
    return { code, out: out.join('\n') }
  }
  const mutating = (id: string, over: Partial<Parameters<typeof defineAction>[0]> = {}) =>
    defineAction({ id, moduleId: id.split('.')[0]!, name: todo.byId.get(id)?.name ?? 'x', description: 'd', input: z.object({ a: z.string() }), output: z.object({ ok: z.boolean() }), effects: ['write'], execute: async () => ({ ok: true }), ...over })

  it('names a removed ID and exits 1 in strict mode only', async () => {
    const r = await strictText(modOf(...all.filter((id) => id !== 'M07.A03')))
    expect(r.code).toBe(1)
    expect(r.out).toContain('M07.A03')
    expect(r.out).toContain('M07 has 9 actions (expected 10)')
    expect(compareCatalog(todo, modOf(...all.filter((id) => id !== 'M07.A03')), 'partial').ok).toBe(true)
  })
  it('names a duplicated ID', async () => {
    const r = await strictText([...modOf(...all), defineModule({ id: 'M01', name: 'dup', description: 'd', actions: [act('M01.A01')] })])
    expect(r.code).toBe(1)
    expect(r.out).toContain('duplicate action IDs: M01.A01')
  })
  it('names an extra ID and the module with an 11th action', async () => {
    const r = await strictText(modOf(...all, 'M12.A11'))
    expect(r.code).toBe(1)
    expect(r.out).toContain('M12.A11')
    expect(r.out).toContain('M12 has 11 actions (expected 10)')
  })
  it('fails a module that is not in TODO.md', async () => {
    const r = await strictText(modOf(...all, 'M99.A01'))
    expect(r.code).toBe(1)
    expect(r.out).toContain('M99 is not a module in TODO.md')
  })
  it('fails a permissive output schema and names the ID', () => {
    const swap = (id: string, a: ReturnType<typeof defineAction>) => modOf(...all.filter((x) => x !== id)).map((m) => (m.id === id.split('.')[0] ? defineModule({ ...m, actions: [...m.actions, a] }) : m))
    const bad = compareCatalog(todo, swap('M33.A04', mutating('M33.A04', { output: z.any() })), 'strict')
    expect(bad.ok).toBe(false)
    expect(bad.schemaIssues).toContainEqual(expect.objectContaining({ id: 'M33.A04', severity: 'error' }))
    expect(bad.errors.join('\n')).toContain('M33.A04 output schema is permissive')
    expect(compareCatalog(todo, swap('M33.A04', mutating('M33.A04', { output: z.any() })), 'partial').ok).toBe(true)
  })
  it('fails an empty input schema on a write but only warns on a read', () => {
    const swap = (id: string, a: ReturnType<typeof defineAction>) => modOf(...all.filter((x) => x !== id)).map((m) => (m.id === id.split('.')[0] ? defineModule({ ...m, actions: [...m.actions, a] }) : m))
    const write = compareCatalog(todo, swap('M02.A02', mutating('M02.A02', { input: z.object({}) })), 'strict')
    expect(write.ok).toBe(false)
    expect(write.errors.join('\n')).toContain('M02.A02 input schema has no fields on a mutating action')
    const read = compareCatalog(todo, swap('M02.A02', mutating('M02.A02', { input: z.object({}), effects: ['read'] })), 'strict')
    expect(read.ok).toBe(true)
    expect(read.warnings.join('\n')).toContain('M02.A02 input schema has no fields')
  })
  it('pins the rules the registry already enforces at load time', () => {
    const bad = (over: Partial<Parameters<typeof defineAction>[0]>) => compareCatalog(todo, [defineModule({ id: 'M01', name: 'x', description: 'd', actions: [mutating('M01.A01', over)] })], 'strict')
    expect(bad({ description: '' }).errors.join('\n')).toContain('M01.A01')
    expect(bad({ effects: [] }).errors.join('\n')).toContain('M01.A01')
    expect(bad({ id: 'M01.A1' }).errors.join('\n')).toContain('M01.A1')
    expect(bad({ id: 'M02.A01' }).errors.join('\n')).toContain('M02.A01')
    expect(bad({ execute: undefined as never }).errors.join('\n')).toContain('M01.A01')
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
