import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { classify } from '../../src/domain/policy.js'
import { isMutating } from '../../src/registry/ids.js'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'
import { registry } from './_harnessG.js'

type E = 'read' | 'write' | 'destructive' | 'external'
const L: Record<string, E[]> = { R: ['read'], W: ['write'], D: ['destructive'] }
// One letter per action A01..A10. R read, W write, D destructive.
const table: Record<string, string> = { M20: 'WRRWWWWWWD', M21: 'WRRWDWWDWW', M22: 'WRWDWDWWRR', M24: 'WRRWWWDWWW' }
const EFFECTS: Record<string, E[]> = {}
for (const [m, s] of Object.entries(table)) s.split('').forEach((c, i) => { EFFECTS[`${m}.A${String(i + 1).padStart(2, '0')}`] = L[c]! })
// M23: A01-A08 read/write, then publish (write + external) and unpublish (write + external + destructive).
const m23 = 'WRRWWWWW'
m23.split('').forEach((c, i) => { EFFECTS[`M23.A${String(i + 1).padStart(2, '0')}`] = L[c]! })
EFFECTS['M23.A09'] = ['write', 'external']
EFFECTS['M23.A10'] = ['write', 'external', 'destructive']

const IDS = Object.keys(EFFECTS).sort()
const todo = readTodoCatalog()

describe('catalog M20-M24 contract', () => {
  it('registers exactly the 50 ids once, with the names from TODO.md', () => {
    expect(IDS).toHaveLength(50)
    const mine = registry.list().filter((a) => /^M2[0-4]\./.test(a.id))
    expect(mine.map((a) => a.id).sort()).toEqual(IDS)
    for (const a of mine) expect(a.name, a.id).toBe(todo.byId.get(a.id)?.name)
  })

  it('declares the reviewed effects; destructive and external actions are mutating and trigger confirmation', () => {
    for (const id of IDS) {
      const effects = registry.get(id)!.summary.effects
      expect([...effects].sort(), id).toEqual([...EFFECTS[id]!].sort())
      expect(isMutating(effects), id).toBe(!effects.includes('read'))
      if (/archive|cancel|remove|unpublish/i.test(registry.get(id)!.summary.name)) expect(effects, id).toContain('destructive')
      if (/^publish|unpublish/i.test(registry.get(id)!.summary.name)) expect(effects, id).toContain('external')
      const needs = classify([{ stepId: 's', actionId: id, effects, targets: ['x:1'], unknownScope: false, argNames: ['id'] }]).needsConfirmation
      expect(needs, id).toBe(effects.includes('destructive') || effects.includes('external'))
    }
  })

  it('keeps descriptions short with a "Use when:" cue, and input schemas compact and strict', () => {
    const sizes: number[] = []
    for (const id of IDS) {
      const e = registry.get(id)!
      expect(e.summary.description.length, id).toBeLessThanOrEqual(300)
      expect(e.summary.description, id).toMatch(/Use when:|Use when /)
      const schema = e.description.inputSchema as { type?: string; additionalProperties?: unknown }
      expect(schema.type, id).toBe('object')
      expect(schema.additionalProperties, id).toBe(false)
      sizes.push(JSON.stringify(schema).length)
    }
    sizes.sort((a, b) => a - b)
    expect(sizes[Math.floor(sizes.length / 2)]!).toBeLessThanOrEqual(1200)
    expect(sizes[sizes.length - 1]!).toBeLessThanOrEqual(3500)
  })

  it('has a smoke test and an invalid-input test for every id, and every test title names its action or module', () => {
    const dir = import.meta.dirname
    const text = ['m20', 'm21', 'm22', 'm23', 'm24'].map((m) => readFileSync(join(dir, `${m}.spec.ts`), 'utf8')).join('\n')
    for (const id of IDS) {
      expect(text, `${id} smoke`).toContain(`c.smoke('${id}'`)
      expect(text, `${id} invalid`).toContain(`c.invalid('${id}'`)
    }
    for (const m of ['m20', 'm21', 'm22', 'm23', 'm24']) {
      const titles = [...readFileSync(join(dir, `${m}.spec.ts`), 'utf8').matchAll(/^\s+it\('([^']+)'/gm)].map((x) => x[1]!)
      for (const t of titles) expect(t, t).toMatch(/^M2[0-4]\.A\d\d|^M2[0-4] /)
    }
  })
})
