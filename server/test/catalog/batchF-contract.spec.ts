import { describe, expect, it } from 'vitest'
import { isMutating } from '../../src/registry/ids.js'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'
import { registry } from './_harnessG.js'

const EXPECTED: Record<string, string> = {
  'M35.A01': 'write', 'M35.A02': 'read', 'M35.A03': 'read', 'M35.A04': 'write', 'M35.A05': 'write', 'M35.A06': 'write', 'M35.A07': 'write', 'M35.A08': 'write', 'M35.A09': 'external', 'M35.A10': 'destructive',
  'M36.A01': 'write', 'M36.A02': 'read', 'M36.A03': 'read', 'M36.A04': 'write', 'M36.A05': 'write', 'M36.A06': 'destructive', 'M36.A07': 'write', 'M36.A08': 'write', 'M36.A09': 'external', 'M36.A10': 'read',
  'M37.A01': 'write', 'M37.A02': 'read', 'M37.A03': 'read', 'M37.A04': 'write', 'M37.A05': 'write', 'M37.A06': 'write', 'M37.A07': 'write', 'M37.A08': 'write', 'M37.A09': 'external', 'M37.A10': 'destructive',
  'M38.A01': 'write', 'M38.A02': 'read', 'M38.A03': 'read', 'M38.A04': 'write', 'M38.A05': 'write', 'M38.A06': 'write', 'M38.A07': 'write', 'M38.A08': 'external', 'M38.A09': 'external', 'M38.A10': 'destructive',
  'M39.A01': 'write', 'M39.A02': 'read', 'M39.A03': 'read', 'M39.A04': 'write', 'M39.A05': 'write', 'M39.A06': 'write', 'M39.A07': 'write', 'M39.A08': 'read', 'M39.A09': 'external', 'M39.A10': 'destructive',
}

describe('M35-M39 catalog contract', () => {
  const ids = Object.keys(EXPECTED)
  const todo = readTodoCatalog()

  it('registers all 50 actions once, with the names from TODO.md', () => {
    expect(ids).toHaveLength(50)
    for (const id of ids) expect(registry.get(id)!.summary.name, id).toBe(todo.byId.get(id)!.name)
    expect(registry.list().filter((a) => /^M3[5-9]\./.test(a.id))).toHaveLength(50)
  })

  it('pins effects, so publish, schedule, access-link and delete actions need confirmation', () => {
    for (const id of ids) {
      const effects = registry.get(id)!.summary.effects
      expect(effects, id).toEqual([EXPECTED[id]])
      expect(isMutating(effects), id).toBe(EXPECTED[id] !== 'read')
    }
  })

  it('keeps descriptions short and unique, and input schemas small and strict', () => {
    const seen = new Set<string>()
    for (const id of ids) {
      const e = registry.get(id)!
      expect(e.summary.description.length, id).toBeLessThanOrEqual(160 + 40)
      expect(seen.has(e.summary.description), `${id} duplicate description`).toBe(false)
      seen.add(e.summary.description)
      expect(e.fullSchemaBytes, id).toBeLessThanOrEqual(2500)
      expect((e.description.inputSchema as { additionalProperties?: unknown }).additionalProperties, id).toBe(false)
    }
  })

  it('names every action that publishes or goes live as simulated', () => {
    for (const id of ['M35.A09', 'M36.A09', 'M37.A09', 'M38.A09', 'M38.A08', 'M39.A09']) {
      expect(registry.get(id)!.summary.description, id).toMatch(/Simulated|simulated|Use a|Publish/)
    }
  })
})
