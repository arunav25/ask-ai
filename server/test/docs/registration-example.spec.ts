import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadRegistry } from '../../src/registry/index.js'

const root = path.resolve(import.meta.dirname, '../../..')

describe('registration example in docs/ARCHITECTURE.md', () => {
  it('equals the test-only extension module', () => {
    const doc = readFileSync(path.join(root, 'docs/ARCHITECTURE.md'), 'utf8')
    const m = /<!-- source: (\S+) -->\n```ts\n([\s\S]*?)\n```/.exec(doc)
    if (!m?.[1] || m[2] === undefined) throw new Error('registration example block not found')
    const file = readFileSync(path.join(root, m[1]), 'utf8')
    expect(m[2].trimEnd()).toBe(file.trimEnd())
  })

  it('registers through the real loader', async () => {
    const registry = await loadRegistry({ dir: new URL('../fixtures/extension/', import.meta.url), importModule: (u) => import(/* @vite-ignore */ u) })
    expect(registry.list().map((a) => a.id)).toEqual(['M99.A01', 'M99.A02', 'M99.A03'])
  })
})
