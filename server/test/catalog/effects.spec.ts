import { describe, expect, it } from 'vitest'
import { isMutating } from '../../src/registry/ids.js'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'
import { registry } from './_harnessG.js'

const EXPECTED: Record<string, string> = {
  'M40.A01': 'write', 'M40.A02': 'read', 'M40.A03': 'read', 'M40.A04': 'write', 'M40.A05': 'write', 'M40.A06': 'write', 'M40.A07': 'write', 'M40.A08': 'write', 'M40.A09': 'external', 'M40.A10': 'destructive',
  'M41.A01': 'write', 'M41.A02': 'read', 'M41.A03': 'read', 'M41.A04': 'write', 'M41.A05': 'write', 'M41.A06': 'write', 'M41.A07': 'write', 'M41.A08': 'write', 'M41.A09': 'external', 'M41.A10': 'write',
  'M42.A01': 'write', 'M42.A02': 'read', 'M42.A03': 'read', 'M42.A04': 'write', 'M42.A05': 'destructive', 'M42.A06': 'write', 'M42.A07': 'destructive', 'M42.A08': 'write', 'M42.A09': 'read', 'M42.A10': 'external',
  'M43.A01': 'write', 'M43.A02': 'read', 'M43.A03': 'write', 'M43.A04': 'write', 'M43.A05': 'write', 'M43.A06': 'destructive', 'M43.A07': 'write', 'M43.A08': 'write', 'M43.A09': 'write', 'M43.A10': 'destructive',
  'M44.A01': 'write', 'M44.A02': 'read', 'M44.A03': 'read', 'M44.A04': 'write', 'M44.A05': 'write', 'M44.A06': 'destructive', 'M44.A07': 'write', 'M44.A08': 'write', 'M44.A09': 'destructive', 'M44.A10': 'read',
  'M45.A01': 'write', 'M45.A02': 'external', 'M45.A03': 'write', 'M45.A04': 'read', 'M45.A05': 'write', 'M45.A06': 'read', 'M45.A07': 'read', 'M45.A08': 'write', 'M45.A09': 'external', 'M45.A10': 'read',
  'M46.A01': 'write', 'M46.A02': 'read', 'M46.A03': 'read', 'M46.A04': 'write', 'M46.A05': 'write', 'M46.A06': 'write', 'M46.A07': 'write', 'M46.A08': 'write', 'M46.A09': 'external', 'M46.A10': 'read',
}

describe('M40-M46 catalog contract', () => {
  const ids = Object.keys(EXPECTED)
  const todo = readTodoCatalog()

  it('registers all 70 actions once, with the names from TODO.md', () => {
    expect(ids).toHaveLength(70)
    for (const id of ids) {
      const entry = registry.get(id)
      expect(entry, id).toBeDefined()
      expect(entry!.summary.name).toBe(todo.byId.get(id)!.name)
    }
    expect(registry.list().filter((a) => /^M4[0-6]\./.test(a.id))).toHaveLength(70)
  })

  it('classifies effects as pinned, so destructive and external actions are mutating', () => {
    for (const id of ids) {
      const effects = registry.get(id)!.summary.effects
      expect(effects, id).toEqual([EXPECTED[id]])
      expect(isMutating(effects), id).toBe(EXPECTED[id] !== 'read')
    }
  })

  it('keeps descriptions short and unique, and input schemas small', () => {
    const seen = new Set<string>()
    for (const id of ids) {
      const e = registry.get(id)!
      expect(e.summary.description.length, id).toBeLessThanOrEqual(160)
      expect(seen.has(e.summary.description), `${id} duplicate description`).toBe(false)
      seen.add(e.summary.description)
      expect(e.fullSchemaBytes, id).toBeLessThanOrEqual(2500)
    }
  })
})
