import { describe, expect, it } from 'vitest'
import { loadRegistry } from '../../src/registry/index.js'
import { readTodoCatalog } from '../../src/registry/todoCatalog.js'
import { OVERRIDES } from './overrides.js'
import { MAX_ALLOWLIST, MIN_REASON_CHARS } from './placeholder.js'

describe('smoke overrides', () => {
  it('only name registered IDs', async () => {
    const registry = await loadRegistry()
    for (const id of Object.keys(OVERRIDES)) expect(registry.has(id), `${id} has an override but is not registered`).toBe(true)
    expect(registry.size().actions).toBe(readTodoCatalog().actions.length)
  })
  it('keep the reviewed exception list small and justified', () => {
    const allowed = Object.entries(OVERRIDES).filter(([, o]) => o.allowSameOutput !== undefined)
    expect(allowed.length).toBeLessThanOrEqual(MAX_ALLOWLIST)
    for (const [id, o] of allowed) expect(o.allowSameOutput!.length, `${id} needs a real reason`).toBeGreaterThanOrEqual(MIN_REASON_CHARS)
  })
})
