import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadRegistry } from '../../src/registry/index.js'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'

const R = 'read'
const W = 'write'
const D = 'destructive'
/** The reviewed effects classification. Destructive covers merge, delete, remove, archive, cancel and convert. */
const EFFECTS: Record<string, string> = {}
// One letter per action A01..A10 (R read, W write, D destructive).
const table: Record<string, string> = {
  M01: 'WRRWDDWWWR',
  M02: 'WRRWDWWWDR',
  M03: 'WRRWWWWWWD',
  M04: 'WRRWWWWWWW',
  M05: 'WRRWDWWWDW',
  M06: 'WRRWWWWWWD',
  M07: 'WRRWDWWWWR',
  M08: 'WRWWDWWRDR',
  M09: 'WRRWWRRRWD',
  M10: 'WRRWWWWWWD',
}
for (const [m, s] of Object.entries(table)) {
  s.split('').forEach((c, i) => {
    EFFECTS[`${m}.A${String(i + 1).padStart(2, '0')}`] = { R, W, D }[c as 'R']
  })
}

const IDS = Object.keys(EFFECTS).sort()
const root = join(import.meta.dirname, '../..')

describe('catalog M01-M10', () => {
  it('registers exactly the 100 ids once, with TODO.md names', async () => {
    const registry = await loadRegistry()
    const todo = readTodoCatalog(join(root, '../TODO.md'))
    const mine = registry.list().filter((a) => /^M(0[1-9]|10)\./.test(a.id))
    expect(mine.map((a) => a.id).sort()).toEqual(IDS)
    expect(IDS).toHaveLength(100)
    for (const a of mine) {
      expect(a.name, a.id).toBe(todo.byId.get(a.id)?.name)
      expect(a.description.length, a.id).toBeLessThanOrEqual(300)
      expect(a.description, a.id).toMatch(/Use when:/)
    }
  })

  it('declares the reviewed effects, never external, and destructive for merge/delete/remove/archive/cancel/convert', async () => {
    const registry = await loadRegistry()
    for (const id of IDS) {
      const a = registry.get(id)!.summary
      expect(a.effects, id).toEqual([EFFECTS[id]])
      // Removing a tag assignment is reversible and loses no record, so M08.A07 stays a write.
      if (id !== 'M08.A07' && /merge|delete|remove|archive|cancel|convert/i.test(a.name)) expect(a.effects, id).toEqual([D])
    }
  })

  it('exports compact JSON schemas', async () => {
    const registry = await loadRegistry()
    const sizes = IDS.map((id) => JSON.stringify(registry.get(id)!.description.inputSchema).length).sort((a, b) => a - b)
    expect(sizes[Math.floor(sizes.length / 2)]!).toBeLessThanOrEqual(1200)
    expect(sizes[sizes.length - 1]!).toBeLessThanOrEqual(3500)
    for (const id of IDS) {
      const i = registry.get(id)!.description.inputSchema as { type?: string; additionalProperties?: unknown }
      expect(i.type, id).toBe('object')
      expect(i.additionalProperties, id).toBe(false)
    }
  })

  it('has a smoke and an invalid-input test for every action', () => {
    const dir = join(import.meta.dirname)
    const text = readdirSync(dir)
      .filter((f) => /^M\d\d\.spec\.ts$/.test(f))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n')
    for (const id of IDS) {
      expect(text, `${id} smoke`).toContain(`${id} smoke`)
      expect(text, `${id} invalid`).toContain(`${id} invalid`)
    }
  })

  it('does not import the agent core', () => {
    const dir = join(root, 'src/catalog')
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
    for (const f of walk(dir).filter((p) => p.endsWith('.ts'))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/from '\.\.\/(\.\.\/)?(llm|chat)\//)
    }
  })
})
