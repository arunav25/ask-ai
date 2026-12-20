import { createContextRetriever } from '../../../src/agent/improved/contextRetriever.js'
import { createCatalogCache } from '../../../src/agent/improved/catalogCache.js'
import { DEFAULT_TUNING } from '../../../src/agent/improved/flags.js'
import { createLexicalRetriever } from '../../../src/agent/retrieval.js'
import { emptyContext } from '../../../src/agent/types.js'
import type { Registry } from '../../../src/registry/registry.js'
import fixture from './fixtures/nearNeighbor.v1.json' with { type: 'json' }

export interface NnCase {
  id: string
  query: string
  expected: string
  heldOut: boolean
  selected?: Record<string, string>
}
export const NN_CASES = fixture.cases as NnCase[]
export const TOP_K = 5

export interface NnResult {
  id: string
  heldOut: boolean
  top1: boolean
  topK: boolean
  ranked: string[]
}

/** Runs each case through one retriever and records top-1 and top-k hits. */
export function runNearNeighbor(registry: Registry, mode: 'baseline' | 'improved'): NnResult[] {
  const lexical = createLexicalRetriever(registry)
  const context = createContextRetriever(registry, DEFAULT_TUNING)
  const catalog = createCatalogCache().get(registry)
  return NN_CASES.map((c) => {
    const ctx = { ...emptyContext('c'), selected: c.selected ?? {} }
    const ranked = (mode === 'baseline' ? lexical.retrieve(c.query, { budget: 12 }) : context.retrieve(c.query, { budget: 12, ctx, catalog })).candidates.map((x) => x.actionId)
    return { id: c.id, heldOut: c.heldOut, top1: ranked[0] === c.expected, topK: ranked.slice(0, TOP_K).includes(c.expected), ranked }
  })
}
